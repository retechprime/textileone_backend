import { BadRequestException, Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Me, Public, User, can, need, parse } from './auth';
import { AppUser, Beam, Bom, BomLine, BomVersion, DyeBatch, FinishedRoll, Grn, GreigeRoll, Invoice, Lot, Machine, Material, MaterialIssue, PackingList, Party, PurchaseOrder, Quality, SalesOrder, Shade, audit, byIds, find, group, insert, istDay, one, ping, set, sum, today, tx } from './db';

const rnd = (n: number, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
const LAKH = (n: number) => rnd(n).toLocaleString('en-IN');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dm = (d: string) => `${d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;
const maxDate = (a: any[], f: (x: any) => any) => a.map(f).filter((x) => x).sort((x, y) => +new Date(y) - +new Date(x))[0];

/** Every BOM with its order, customer and quality. */
async function boms(filter: any = {}) {
  const bs = await find<any>(Bom, filter), sos = await byIds<any>(SalesOrder, bs.map((b) => b.so_id));
  const [p, q] = await Promise.all([byIds<any>(Party, [...sos.values()].map((s) => s.customer_id)), byIds<any>(Quality, [...sos.values()].map((s) => s.quality_id))]);
  return bs.map((b) => { const s = sos.get(b.so_id); return { b, s, p: p.get(s.customer_id), q: q.get(s.quality_id) }; });
}
const OPEN_SO = { $nin: ['Dispatched', 'Closed', 'Cancelled'] };

@Controller('api')
export class InsightController {
  @Public() @Get('health') async health() { await ping(); return { ok: true }; }

  @Get('overview') async overview(@Me() u: User) {
    const t = today(), [sos, bs, greige, fin, mach] = await Promise.all([find<any>(SalesOrder, { status: OPEN_SO }), find<any>(Bom, { status: { $in: ['Approved', 'In production'] } }), find<any>(GreigeRoll, { created_at: { $gte: new Date(Date.now() - 16 * 864e5) } }), find<any>(FinishedRoll, { status: 'In Stock' }), find<any>(Machine, { department: { $in: ['Weaving', 'Knitting'] } })]);
    const byDay = group(greige, (g) => istDay(g.created_at));
    const k = { book: sum(sos, (s) => s.qty_m * s.rate), orders: sos.length, boms: bs.length, woven: sum(byDay.get(t) || [], (g) => g.length_m), ready: sum(fin, (f) => f.length_m), ready_rolls: fin.length, running: mach.filter((m) => m.state === 'Running').length, looms: mach.length };
    const prod = Array.from({ length: 14 }, (_, i) => { const day = istDay(Date.now(), i - 13); return { day, m: sum(byDay.get(day) || [], (g) => g.length_m) }; });
    const open = (await boms({ status: { $ne: 'Closed' } })).sort((a, z) => Number(z.b.status === 'In production') - Number(a.b.status === 'In production') || a.s.delivery_date.localeCompare(z.s.delivery_date)).slice(0, 12);
    const flow = open.map(({ b, s, p, q }) => ({ bom_no: b.bom_no, so_no: s.so_no, customer: p.name, quality: q.name, qty_m: s.qty_m, delivery_date: s.delivery_date, status: s.status }));
    // things that need a person, most urgent first
    const att: { o: number; kind: string; ref: string; title: string; text: string; bom_no: string | null }[] = [];
    const all = await boms(), byBom = new Map(all.map((x) => [x.b.id, x]));
    for (const v of await find<any>(BomVersion, { status: 'Pending approval' })) { const x = byBom.get(v.bom_id); if (x) att.push({ o: 1, kind: 'bom', ref: x.b.bom_no, title: 'BOM waiting for approval', text: `${x.p.name} · version ${v.version}`, bom_no: x.b.bom_no }); }
    const pos = await find<any>(PurchaseOrder, { status: 'Pending' }), pm = await byIds<any>(Material, pos.map((o) => o.material_id));
    for (const o of pos) att.push({ o: 2, kind: 'po', ref: o.po_no, title: 'Purchase order waiting for approval', text: `${pm.get(o.material_id).name} · ₹${LAKH(o.qty * o.rate)}`, bom_no: o.bom_id != null ? byBom.get(o.bom_id)?.b.bom_no ?? null : null });
    for (const x of all) if (x.s.delivery_date < t && !['Dispatched', 'Closed', 'Cancelled'].includes(x.s.status)) att.push({ o: 3, kind: 'late', ref: x.s.so_no, title: 'Delivery date has passed', text: `${x.p.name} · due ${dm(x.s.delivery_date)}`, bom_no: x.b.bom_no });
    for (const d of await find<any>(DyeBatch, { status: 'Re-process' })) att.push({ o: 4, kind: 'dye', ref: d.batch_no, title: 'Dye batch needs re-process', text: `ΔE ${d.delta_e} on ${d.machine}`, bom_no: byBom.get(d.bom_id)?.b.bom_no ?? null });
    for (const m of await find<any>(Machine, { state: 'Breakdown' })) att.push({ o: 5, kind: 'machine', ref: m.code, title: 'Machine down: ' + m.code, text: m.reason || 'No reason entered', bom_no: null });
    const withBom = new Set(all.map((x) => x.s.id)), openOrders = await find<any>(SalesOrder, { status: 'Open' }), cu = await byIds<any>(Party, openOrders.map((s) => s.customer_id));
    for (const s of openOrders) if (!withBom.has(s.id)) att.push({ o: 6, kind: 'order', ref: s.so_no, title: 'Sales order has no BOM number', text: cu.get(s.customer_id).name, bom_no: null });
    return { k, prod, flow, attention: att.sort((a, z) => a.o - z.o).slice(0, 12), canApprove: can(u, 'bom.approve') };
  }
  @Get('search') async search(@Query('q') q: string) {
    const t = parse(z.string().trim().min(2).max(60), q), re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const out: { o: number; kind: string; ref: string; text: string }[] = [];
    const sos = await find<any>(SalesOrder, {}), p = await byIds<any>(Party, sos.map((s) => s.customer_id)), qs = await byIds<any>(Quality, sos.map((s) => s.quality_id)), bs = await find<any>(Bom, {}), soBom = new Map(bs.map((b) => [b.so_id, b]));
    for (const s of sos) { const b = soBom.get(s.id); if (b && (re.test(b.bom_no) || re.test(s.so_no) || re.test(p.get(s.customer_id).name) || re.test(s.buyer_po || ''))) out.push({ o: 1, kind: 'BOM', ref: b.bom_no, text: `${p.get(s.customer_id).name} · ${qs.get(s.quality_id).name}` }); }
    const bomNo = new Map(bs.map((b) => [b.id, b.bom_no]));
    const docs: [string, any, string][] = [['Purchase order', PurchaseOrder, 'po_no'], ['Finished roll', FinishedRoll, 'roll_no'], ['Greige roll', GreigeRoll, 'roll_no'], ['Dye batch', DyeBatch, 'batch_no'], ['Beam', Beam, 'beam_no'], ['Packing list', PackingList, 'pl_no'], ['Invoice', Invoice, 'inv_no'], ['Goods receipt', Grn, 'grn_no']];
    for (const [i, [n, M, k]] of docs.entries()) for (const x of await find<any>(M, { [k]: re })) out.push({ o: i + 2, kind: n, ref: x[k], text: bomNo.get(x.bom_id) ?? null as any });
    const lots = await find<any>(Lot, { $or: [{ lot_no: re }, { supplier_lot: re }] }), lm = await byIds<any>(Material, lots.map((l) => l.material_id));
    for (const l of lots) out.push({ o: 11, kind: 'Material lot', ref: l.lot_no, text: lm.get(l.material_id).name });
    return out.sort((a, z) => a.o - z.o || z.ref.localeCompare(a.ref)).slice(0, 12);
  }
  /** One row per order and material: actual cost where issued, standard cost for the rest. */
  @Get('analytics') async analytics(@Me() u: User) {
    need(u, 'costing');
    const all = await boms(), vers = await find<any>(BomVersion, { status: 'Approved' }), lines = group(await find<any>(BomLine, { version_id: { $in: vers.map((v) => v.id) } }), (l) => l.version_id);
    const mats = new Map((await find<any>(Material, {})).map((m) => [m.id, m])), lots = new Map((await find<any>(Lot, {})).map((l) => [l.id, l])), issues = group(await find<any>(MaterialIssue, {}), (i) => i.bom_id), verOf = new Map(vers.map((v) => [v.bom_id, v]));
    const out: any[] = [];
    for (const { b, s, p, q } of all) {
      const v = verOf.get(b.id); if (!v) continue;
      const rows = (lines.get(v.id) || []).map((l) => {
        const m = mats.get(l.material_id), mine = (issues.get(b.id) || []).filter((i) => lots.get(i.lot_id)?.material_id === m.id), req = l.qty_per_m * (1 + l.wastage_pct / 100) * s.qty_m, iss = sum(mine, (i) => i.qty), act = sum(mine, (i) => i.qty * lots.get(i.lot_id).rate);
        return { l, m, std: req * l.std_rate, cost: act + Math.max(0, req - iss) * l.std_rate };
      }), tot = sum(rows, (r) => r.std);
      for (const r of rows) out.push({ so_no: s.so_no, bom_no: b.bom_no, customer: p.name, country: p.country ?? null, merchandiser: s.merchandiser ?? null, quality: q.name, route: q.route, material: r.m.name, category: r.m.category, month: s.order_date.slice(0, 7), qty: s.qty_m, order_value: s.qty_m * s.rate, std: r.std, cost: r.cost, revenue: tot ? (r.std / tot) * s.qty_m * s.rate : null });
    }
    return out;
  }
  /** Time and action calendar: planned dates worked back from delivery, actual dates from BOM events. */
  @Get('tna') async tna() {
    const open = (await boms({ status: { $ne: 'Closed' } })).sort((a, z) => a.s.delivery_date.localeCompare(z.s.delivery_date)).slice(0, 60), ids = open.map((x) => x.b.id), inb = { bom_id: { $in: ids } };
    const [vers, grn, greige, batches, fin, packs, pos] = await Promise.all([find<any>(BomVersion, inb), find<any>(Grn, inb), find<any>(GreigeRoll, inb), find<any>(DyeBatch, inb), find<any>(FinishedRoll, inb), find<any>(PackingList, inb), find<any>(PurchaseOrder, inb)]);
    const G = (a: any[]) => group(a, (x) => x.bom_id), gv = G(vers), gg = G(grn), gw = G(greige), gd = G(batches), gf = G(fin), gp = G(packs), go = G(pos), passed = new Set(batches.filter((d) => d.status === 'Passed').map((d) => d.id));
    const iso = (d: any) => (d ? new Date(d).toISOString() : null);
    const r = open.map(({ b, s, p, q }) => {
      const w = gw.get(b.id) || [], f = gf.get(b.id) || [], insp = f.filter((x) => x.grade);
      return { id: b.id, bom_no: b.bom_no, so_no: s.so_no, customer: p.name, order_date: s.order_date, delivery_date: s.delivery_date, qty_m: s.qty_m, route: q.route,
        bom_at: iso((gv.get(b.id) || []).map((v) => v.approved_at).filter((x) => x).sort((x, y) => +new Date(x) - +new Date(y))[0]), received: iso(maxDate(gg.get(b.id) || [], (x) => x.created_at)), woven: iso(maxDate(w, (x) => x.created_at)),
        dyed: iso(maxDate((gd.get(b.id) || []).filter((d) => d.status === 'Passed'), (x) => x.passed_at)), inspected: iso(maxDate(insp, (x) => x.inspected_at)), shipped: iso(maxDate((gp.get(b.id) || []).filter((x) => x.status === 'Dispatched'), (x) => x.dispatched_at)),
        woven_m: sum(w, (x) => x.length_m), insp_m: sum(insp, (x) => x.length_m), ship_m: sum(f.filter((x) => x.status === 'Dispatched'), (x) => x.length_m), dyed_m: sum(w.filter((g) => passed.has(g.dye_batch_id)), (x) => x.length_m),
        in_house: !(go.get(b.id) || []).some((o) => ['Pending', 'Approved', 'Partial'].includes(o.status)) && (gg.get(b.id) || []).length > 0 } as any;
    });
    const STEPS: [string, number, string, (x: any) => boolean][] = [['BOM approved', 0.1, 'bom_at', (x) => !!x.bom_at], ['Yarn in-house', 0.35, 'received', (x) => x.in_house], ['Weaving', 0.6, 'woven', (x) => x.woven_m >= x.qty_m * 0.95], ['Dyeing', 0.78, 'dyed', (x) => x.dyed_m >= x.qty_m * 0.95], ['Inspection', 0.9, 'inspected', (x) => x.insp_m >= x.qty_m * 0.95], ['Ex-factory', 1, 'shipped', (x) => x.ship_m >= x.qty_m * 0.95]];
    const D = (s: string) => Date.parse(s.slice(0, 10)), day = (n: number) => new Date(n).toISOString().slice(0, 10), now = Date.now();
    return r.map((x) => { const a = D(x.order_date), z = D(x.delivery_date); let from = a;
      const steps = STEPS.map(([name, f, k, ok]) => { const due = a + (z - a) * f, done = ok(x), s = { name: name === 'Weaving' && x.route === 'Knit' ? 'Knitting' : name, start: day(from), due: day(due), done: done ? x[k]?.slice(0, 10) ?? null : null, state: done ? 'done' : now > due + 864e5 ? 'late' : now >= from ? 'act' : 'plan' }; from = due; return s; });
      return { bom_no: x.bom_no, so_no: x.so_no, customer: x.customer, delivery: x.delivery_date, steps, late: steps.some((s) => s.state === 'late') }; });
  }
  @Get('machines') async machines() {
    const ms = await find<any>(Machine, {}), rolls = await find<any>(GreigeRoll, {}, { sort: { id: -1 } }), t = today(), bs = await byIds<any>(Bom, rolls.map((r) => r.bom_id));
    const last = new Map<string, any>(); for (const r of rolls) if (!last.has(r.machine)) last.set(r.machine, r);
    return ms.sort((a, z) => z.department.localeCompare(a.department) || a.code.localeCompare(z.code)).map((m) => { const g = last.get(m.code);
      return { ...m, roll_no: g?.roll_no ?? null, bom_no: g ? bs.get(g.bom_id)?.bom_no ?? null : null, at: g?.created_at ?? null, today: sum(rolls.filter((r) => r.machine === m.code && istDay(r.created_at) === t), (r) => r.length_m) }; });
  }
  @Post('machines') async addMachine(@Me() u: User, @Body() b: unknown) {
    need(u, 'maint'); const d = parse(z.object({ code: z.string().trim().min(2).max(20), type: z.string().trim().min(2).max(60), department: z.enum(['Weaving', 'Knitting', 'Dyeing', 'Finishing', 'Prep']), capacity: z.string().max(40).optional() }), b);
    return tx(async (c) => { const m = await insert<any>(Machine, { code: d.code, type: d.type, department: d.department, capacity: d.capacity || null }, c); await audit(c, u.id, 'Machine added', d.code); return { code: m.code }; });
  }
  @Post('machines/:code') async state(@Me() u: User, @Param('code') code: string, @Body() b: unknown) {
    if (!can(u, 'production')) need(u, 'maint'); const d = parse(z.object({ state: z.enum(['Running', 'Idle', 'Beam change', 'Breakdown', 'Maintenance']), reason: z.string().trim().max(200).default('') }), b);
    if (d.state === 'Breakdown' && !d.reason) throw new BadRequestException('Enter the breakdown reason');
    return tx(async (c) => { const n = await set(Machine, { code }, { state: d.state, reason: d.reason || null, state_at: new Date() }, c); if (!n) throw new BadRequestException('Machine not found'); await audit(c, u.id, `Machine ${d.state}`, code, d.reason); return { code }; });
  }
  /** ATP: graded free stock. CTP: yarn cover from the last approved BOM of the same quality, then lead times. */
  @Get('atp') async atp(@Query() qy: unknown) {
    const d = parse(z.object({ qualityId: z.coerce.number().int(), shadeId: z.coerce.number().int(), qtyM: z.coerce.number().positive().max(1e7) }), qy);
    const sos = await find<any>(SalesOrder, { quality_id: d.qualityId }), bs = await find<any>(Bom, { so_id: { $in: sos.map((s) => s.id) } }), closed = bs.filter((b) => b.status === 'Closed' && sos.find((s) => s.id === b.so_id)!.shade_id === d.shadeId);
    const stockRolls = await find<any>(FinishedRoll, { status: 'In Stock', bom_id: { $in: closed.map((b) => b.id) } });
    const lots = closed.map((b) => { const f = stockRolls.filter((r) => r.bom_id === b.id); return { bom_no: b.bom_no as string, rolls: f.length, m: sum(f, (x) => x.length_m) }; }).filter((x) => x.rolls > 0);
    const stock = sum(lots, (x) => x.m), use = Math.min(stock, d.qtyM), make = d.qtyM - use;
    const src = (await find<any>(BomVersion, { status: 'Approved', bom_id: { $in: bs.map((b) => b.id) } }, { sort: { approved_at: -1 }, limit: 1 }))[0];
    const free = await find<any>(Lot, { bom_id: null }), lines = src ? await find<any>(BomLine, { version_id: src.id }, { sort: { line_no: 1 } }) : [], mm = await byIds<any>(Material, lines.map((l) => l.material_id));
    const mat = lines.map((l) => { const m = mm.get(l.material_id); return { name: m.name, category: m.category, uom: m.uom, required: rnd(l.qty_per_m * (1 + l.wastage_pct / 100) * make, 1), free: sum(free.filter((t) => t.material_id === m.id), (t) => t.on_hand) }; });
    const looms = (await find<any>(Machine, { department: { $in: ['Weaving', 'Knitting'] }, state: 'Idle' })).length, perDay = Math.max(1, looms) * +(process.env.LOOM_M_PER_DAY || 350);
    const short = mat.some((m) => m.required > m.free) || !src;
    const seg = make > 0 ? ([['Material purchase', short ? 7 : 0], ['Yarn preparation', 2], ['Weaving or knitting', Math.ceil(make / perDay)], ['Dyeing', 2 + Math.ceil(make / 12000)], ['Finishing and inspection', 2], ['Pack and transit', 3]] as [string, number][]).filter((x) => x[1] > 0) : ([['Pack and transit', 3]] as [string, number][]);
    const days = seg.reduce((a, x) => a + x[1], 0);
    return { lots, use, make, bom: src ? bs.find((b) => b.id === src.bom_id).bom_no : null, materials: mat, looms, perDay, seg, days, promise: new Date(Date.now() + 5.5 * 36e5 + days * 864e5).toISOString().slice(0, 10) };
  }
}
