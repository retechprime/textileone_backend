import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Me, User, need, parse } from './auth';
import { AppUser, Beam, Bom, BomEvent, BomLine, BomVersion, DyeBatch, FinishedRoll, Grn, GreigeRoll, Invoice, Lot, Material, MaterialIssue, PackingList, Party, PurchaseOrder, Q, Quality, RecordDoc, RollDefect, SalesOrder, Shade, addDays, audit, byIds, find, group, insert, one, set, setMany, sum, today, tx } from './db';

/** Business limits. Change them with environment variables; no code change needed. */
export const RULES = {
  poApproval: +(process.env.PO_APPROVAL_LIMIT || 500000), deltaE: +(process.env.DELTA_E_LIMIT || 1.2),
  gradeA: +(process.env.GRADE_A_POINTS || 20), gradeB: +(process.env.GRADE_B_POINTS || 40), over: 1.1, ship: 1.05,
};
export const MAT_STAGES = ['Yarn prep', 'Weaving', 'Dyeing', 'Finishing', 'Packing'] as const;
const bad = (m: string): never => { throw new BadRequestException(m); };
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const pos = z.coerce.number().positive().finite(), txt = z.string().trim().max(200), day = z.string().regex(/^\d{4}-\d\d-\d\d$/, 'enter a date');
const nm = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 1 });
export const OPEN_PO = ['Pending', 'Approved', 'Partial'];

/** A BOM with its sales order, customer, quality, shade and approved version, in one flat row. */
export async function getBom(c: Q, no: string) {
  const b = await one<any>(Bom, { bom_no: no }, c);
  if (!b) throw new NotFoundException(`BOM number ${no} was not found`);
  const s = (await one<any>(SalesOrder, { id: b.so_id }, c))!;
  const [p, q, h, v] = await Promise.all([one<any>(Party, { id: s.customer_id }, c), one<any>(Quality, { id: s.quality_id }, c), one<any>(Shade, { id: s.shade_id }, c), one<any>(BomVersion, { bom_id: b.id, status: 'Approved' }, c)]);
  return { ...b, so_no: s.so_no, qty_m: s.qty_m, rate: s.rate, delivery_date: s.delivery_date, order_date: s.order_date, buyer_po: s.buyer_po ?? null, merchandiser: s.merchandiser ?? null, so_status: s.status, customer: p.name, terms_days: p.terms_days,
    quality: q.name, gsm: q.gsm, width_in: q.width_in, route: q.route, shade: h.name, hex: h.hex, ver_id: v?.id ?? null, version: v?.version ?? null } as any;
}
/** Every shop-floor action starts here: the BOM number must exist, be approved and not be closed. */
async function live(c: Q, no: string) {
  const b = await getBom(c, no);
  if (b.status === 'Closed') bad(`${no} is closed`);
  if (!b.ver_id) bad(`${no} has no approved version yet. Approve the BOM before purchasing or production.`);
  return b;
}
const byId = async (c: Q, id: number) => (await one<any>(Bom, { id }, c))!;
const event = async (c: Q, b: any, u: User, stage: string, ev: string, ref: string, qty: number | null, uom: string | null, detail = '') => {
  await insert(BomEvent, { bom_id: b.id, stage, event: ev, ref_no: ref, qty, uom, detail, user_id: u.id }, c);
  await audit(c, u.id, ev, ref, b.bom_no + (detail ? ' · ' + detail : ''));
};
const started = async (c: Q, b: any) => { await set(Bom, { id: b.id, status: 'Approved' }, { status: 'In production' }, c); await setMany(SalesOrder, { id: b.so_id, status: { $in: ['Open', 'Planned'] } }, { status: 'In production' }, c); };

/** The lines of one BOM version with required, issued, stock and on-order quantities. */
export async function materials(c: Q, b: any, verId = b.ver_id) {
  const lines = await find<any>(BomLine, { version_id: verId }, { c, sort: { line_no: 1 } });
  const mids = lines.map((l) => l.material_id), mats = await byIds<any>(Material, mids, c);
  const issues = await find<any>(MaterialIssue, { bom_id: b.id }, { c }), lots = await byIds<any>(Lot, issues.map((i) => i.lot_id), c);
  const stock = await find<any>(Lot, { material_id: { $in: mids }, $or: [{ bom_id: b.id }, { bom_id: null }] }, { c });
  const orders = await find<any>(PurchaseOrder, { bom_id: b.id, material_id: { $in: mids }, status: { $in: OPEN_PO } }, { c });
  return lines.map((l) => {
    const m = mats.get(l.material_id), mine = issues.filter((i) => lots.get(i.lot_id)?.material_id === l.material_id);
    return { id: l.id, line_no: l.line_no, stage: l.stage, material_id: l.material_id, material: m.name, category: m.category, uom: m.uom, qty_per_m: l.qty_per_m, wastage_pct: l.wastage_pct, std_rate: l.std_rate,
      required: r3(l.qty_per_m * (1 + l.wastage_pct / 100) * b.qty_m), issued: sum(mine, (i) => i.qty), actual_cost: sum(mine, (i) => i.qty * lots.get(i.lot_id).rate),
      on_hand: sum(stock.filter((t) => t.material_id === l.material_id), (t) => t.on_hand), on_order: sum(orders.filter((o) => o.material_id === l.material_id), (o) => Math.max(0, o.qty - o.received)) };
  });
}

/* ---------- order and BOM ---------- */
export const OrderIn = z.object({ customerId: z.coerce.number().int(), qualityId: z.coerce.number().int(), shadeId: z.coerce.number().int(), qtyM: pos.max(1e7), rate: pos.max(1e5), deliveryDate: day, buyerPo: txt.optional(), merchandiser: txt.optional() });
export async function createOrder(c: Q, u: User, d: z.output<typeof OrderIn>) {
  const cu = await one<any>(Party, { id: d.customerId, kind: 'Customer' }, c);
  if (!cu) bad('Choose a customer');
  if (cu.status !== 'Active') bad(`${cu.name} is on hold`);
  if (!(await one(Quality, { id: d.qualityId }, c)) || !(await one(Shade, { id: d.shadeId }, c))) bad('A linked record was not found or is still in use.');
  const orders = await find<any>(SalesOrder, { customer_id: cu.id }, { c }), boms = await find<any>(Bom, { so_id: { $in: orders.map((o) => o.id) } }, { c });
  const due = sum(await find<any>(Invoice, { bom_id: { $in: boms.map((b) => b.id) } }, { c }), (i) => i.taxable + i.gst - i.paid), v = d.qtyM * d.rate;
  if (cu.credit_limit > 0 && due + v > cu.credit_limit) bad(`Credit limit exceeded: this order of ₹${nm(v)} plus ₹${nm(due)} outstanding is above the limit of ₹${nm(cu.credit_limit)}`);
  const s = await insert<any>(SalesOrder, { customer_id: d.customerId, quality_id: d.qualityId, shade_id: d.shadeId, qty_m: d.qtyM, rate: d.rate, delivery_date: d.deliveryDate, buyer_po: d.buyerPo || null, merchandiser: d.merchandiser || u.name, created_by: u.id }, c);
  await audit(c, u.id, 'Sales order created', s.so_no, `${nm(d.qtyM)} m for ${cu.name}`);
  return s as { so_no: string };
}
export const LinesIn = z.object({ lines: z.array(z.object({ materialId: z.coerce.number().int(), stage: z.enum(MAT_STAGES), qtyPerM: pos.max(1000), wastagePct: z.coerce.number().min(0).max(100) })).max(60) });
type Lines = z.output<typeof LinesIn>['lines'];
async function putLines(c: Q, ver: number, lines: Lines) {
  if (new Set(lines.map((l) => l.materialId)).size !== lines.length) bad('Each material can appear only once on a BOM');
  await BomLine.deleteMany({ version_id: ver }, { session: c });
  for (const [i, l] of lines.entries()) {
    const m = await one<any>(Material, { id: l.materialId }, c);
    if (!m) bad('A material on this BOM no longer exists');
    await insert(BomLine, { version_id: ver, line_no: i + 1, material_id: l.materialId, stage: l.stage, qty_per_m: l.qtyPerM, wastage_pct: l.wastagePct, std_rate: m.std_rate }, c);
  }
}
/** Copies the lines of one version into another. keepRate false takes today's standard rate. */
async function copyLines(c: Q, from: number, to: number, keepRate: boolean) {
  const lines = await find<any>(BomLine, { version_id: from }, { c, sort: { line_no: 1 } }), mats = await byIds<any>(Material, lines.map((l) => l.material_id), c);
  for (const l of lines) await insert(BomLine, { version_id: to, line_no: l.line_no, material_id: l.material_id, stage: l.stage, qty_per_m: l.qty_per_m, wastage_pct: l.wastage_pct, std_rate: keepRate ? l.std_rate : mats.get(l.material_id).std_rate }, c);
}
/** Creates the BOM number. One sales order has one BOM number for life; changes become new versions. */
export async function createBom(c: Q, u: User, soNo: string, lines?: Lines) {
  const s = await one<any>(SalesOrder, { so_no: soNo }, c);
  if (!s) bad('Sales order not found');
  if (s.status === 'Cancelled') bad(`${soNo} is cancelled`);
  const ex = await one<any>(Bom, { so_id: s.id }, c);
  if (ex) bad(`${soNo} already has ${ex.bom_no}`);
  const b = await insert<any>(Bom, { so_id: s.id, created_by: u.id }, c);
  const v = await insert<any>(BomVersion, { bom_id: b.id, version: 1, created_by: u.id }, c);
  let from = '';
  if (!lines) { // start from the last approved BOM for the same fabric quality
    const sos = await find<any>(SalesOrder, { quality_id: s.quality_id }, { c }), boms = await find<any>(Bom, { so_id: { $in: sos.map((x) => x.id) } }, { c });
    const src = (await find<any>(BomVersion, { status: 'Approved', bom_id: { $in: boms.map((x) => x.id) } }, { c, sort: { approved_at: -1 }, limit: 1 }))[0];
    if (src) { from = 'Lines copied from ' + boms.find((x) => x.id === src.bom_id).bom_no; await copyLines(c, src.id, v.id, false); }
  } else await putLines(c, v.id, lines);
  await event(c, b, u, 'BOM', 'BOM number created', b.bom_no, s.qty_m, 'm', from || `For ${soNo}`);
  return b as { bom_no: string };
}
const openVer = (c: Q, id: number) => one<any>(BomVersion, { bom_id: id, status: { $in: ['Draft', 'Pending approval'] } }, c);
export async function saveLines(c: Q, no: string, lines: Lines) {
  const b = await getBom(c, no), v = await openVer(c, b.id);
  if (!v || v.status !== 'Draft') bad('Only a draft can be edited. Create a new version first.');
  await putLines(c, v.id, lines);
}
export async function submitBom(c: Q, u: User, no: string) {
  const b = await getBom(c, no), v = await openVer(c, b.id);
  if (v?.status !== 'Draft') bad('There is no draft to submit');
  const ls = await find<any>(BomLine, { version_id: v.id }, { c }), cats = [...(await byIds<any>(Material, ls.map((l) => l.material_id), c)).values()].map((m) => m.category);
  if (!cats.includes('Yarn')) bad('Add at least one yarn before submitting');
  await set(BomVersion, { id: v.id }, { status: 'Pending approval' }, c);
  if (!b.ver_id) await set(Bom, { id: b.id }, { status: 'Pending approval' }, c);
  await event(c, b, u, 'BOM', `Version ${v.version} submitted`, no, null, null);
}
export async function decideBom(c: Q, u: User, no: string, ok: boolean, note: string) {
  const b = await getBom(c, no), v = await openVer(c, b.id);
  if (v?.status !== 'Pending approval') bad('Nothing is waiting for approval');
  if (!ok) {
    if (!note) bad('Give a reason for sending it back');
    await set(BomVersion, { id: v.id }, { status: 'Draft' }, c);
    if (!b.ver_id) await set(Bom, { id: b.id }, { status: 'Draft' }, c);
    return event(c, b, u, 'BOM', `Version ${v.version} sent back`, no, null, null, note);
  }
  if (b.ver_id) await set(BomVersion, { id: b.ver_id }, { status: 'Superseded' }, c);
  await set(BomVersion, { id: v.id }, { status: 'Approved', approved_by: u.id, approved_at: new Date() }, c);
  await setMany(Bom, { id: b.id, status: { $in: ['Draft', 'Pending approval'] } }, { status: 'Approved' }, c);
  await setMany(SalesOrder, { id: b.so_id, status: 'Open' }, { status: 'Planned' }, c);
  await event(c, b, u, 'BOM', `Version ${v.version} approved`, no, null, null, note);
}
export async function reviseBom(c: Q, u: User, no: string, reason: string) {
  const b = await live(c, no); if (await openVer(c, b.id)) bad('A new version is already open');
  const last = (await find<any>(BomVersion, { bom_id: b.id }, { c, sort: { version: -1 }, limit: 1 }))[0];
  const v = await insert<any>(BomVersion, { bom_id: b.id, version: last.version + 1, reason, created_by: u.id }, c);
  await copyLines(c, b.ver_id, v.id, true);
  await event(c, b, u, 'BOM', `Version ${v.version} started`, no, null, null, reason);
}
export async function closeBom(c: Q, u: User, no: string) {
  const b = await live(c, no);
  const m = sum(await find<any>(FinishedRoll, { bom_id: b.id, status: 'Dispatched' }, { c }), (f) => f.length_m);
  if (m <= 0) bad('Nothing has been dispatched on this BOM yet');
  await setMany(Lot, { bom_id: b.id, on_hand: { $gt: 0 } }, { bom_id: null }, c);
  await set(Bom, { id: b.id }, { status: 'Closed', closed_at: new Date() }, c);
  await set(SalesOrder, { id: b.so_id }, { status: 'Closed' }, c);
  await event(c, b, u, 'Dispatch', 'BOM closed', no, m, 'm', 'Unused reserved lots returned to free stock');
}

/* ---------- purchase, receipt, issue ---------- */
export const PoIn = z.object({ bomNo: z.string().optional(), materialId: z.coerce.number().int(), vendorId: z.coerce.number().int(), qty: pos.max(1e8), rate: pos.max(1e6), deliveryDate: day });
export async function createPo(c: Q, u: User, d: z.output<typeof PoIn>) {
  const b = d.bomNo ? await live(c, d.bomNo) : null;
  if (b && !(await one(BomLine, { version_id: b.ver_id, material_id: d.materialId }, c))) bad(`This material is not on ${b.bom_no}`);
  const v = await one<any>(Party, { id: d.vendorId, kind: { $ne: 'Customer' }, status: 'Active' }, c); if (!v) bad('Choose an active vendor');
  const m = await one<any>(Material, { id: d.materialId }, c); if (!m) bad('Choose a material');
  const val = d.qty * d.rate, auto = val <= RULES.poApproval;
  const p = await insert<any>(PurchaseOrder, { bom_id: b?.id ?? null, vendor_id: d.vendorId, material_id: d.materialId, qty: d.qty, rate: d.rate, delivery_date: d.deliveryDate, status: auto ? 'Approved' : 'Pending', created_by: u.id }, c);
  const det = `${m.name} from ${v.name} · ₹${nm(val)}${auto ? '' : ' · needs approval'}`;
  if (b) await event(c, b, u, 'Purchase', 'Purchase order raised', p.po_no, d.qty, m.uom, det); else await audit(c, u.id, 'Purchase order raised', p.po_no, det);
  return { po_no: p.po_no as string, status: p.status as string };
}
export async function decidePo(c: Q, u: User, no: string, ok: boolean) {
  const p = await one<any>(PurchaseOrder, { po_no: no, status: 'Pending' }, c);
  if (!p) bad('This purchase order is not waiting for approval');
  await set(PurchaseOrder, { id: p.id }, { status: ok ? 'Approved' : 'Rejected', approved_by: u.id }, c);
  if (p.bom_id) await event(c, await byId(c, p.bom_id), u, 'Purchase', ok ? 'Purchase order approved' : 'Purchase order rejected', no, null, null); else await audit(c, u.id, ok ? 'PO approved' : 'PO rejected', no);
}
export const GrnIn = z.object({ qty: pos, rejected: z.coerce.number().min(0).default(0), supplierLot: txt.optional(), location: txt.optional(), note: txt.optional() });
export async function receive(c: Q, u: User, no: string, d: z.output<typeof GrnIn>) {
  const p = await one<any>(PurchaseOrder, { po_no: no }, c);
  if (!p) bad('Purchase order not found');
  const mat = (await one<any>(Material, { id: p.material_id }, c))!;
  if (!['Approved', 'Partial'].includes(p.status)) bad(`${no} is ${p.status.toLowerCase()} and cannot be received`);
  if (d.rejected > d.qty) bad('Rejected quantity is more than the received quantity');
  const reserve = p.bom_id && (await byId(c, p.bom_id)).status !== 'Closed' ? p.bom_id : null; // a closed BOM cannot hold stock
  const acc = r3(d.qty - d.rejected), tot = r3(p.received + acc);
  if (tot > p.qty * 1.05) bad(`Over-receipt: ${nm(p.qty - p.received)} ${mat.uom} is open on ${no} (5% tolerance)`);
  const lot = acc > 0 ? await insert<any>(Lot, { material_id: p.material_id, bom_id: reserve, supplier_lot: d.supplierLot || null, qty_in: acc, on_hand: acc, rate: p.rate, location: d.location || 'Main store' }, c) : null;
  const g = await insert<any>(Grn, { po_id: p.id, bom_id: p.bom_id ?? null, lot_id: lot?.id ?? null, qty: d.qty, rejected: d.rejected, note: d.note || null, created_by: u.id }, c);
  await set(PurchaseOrder, { id: p.id }, { received: tot, status: tot >= p.qty * 0.98 ? 'Received' : tot > 0 ? 'Partial' : p.status }, c);
  const det = `${mat.name} · ${lot ? lot.lot_no : 'no lot created'}${d.rejected ? ` · ${nm(d.rejected)} ${mat.uom} rejected` : ''} · against ${no}`;
  if (p.bom_id) await event(c, await byId(c, p.bom_id), u, 'Goods receipt', 'Material received', g.grn_no, acc, mat.uom, det); else await audit(c, u.id, 'Material received', g.grn_no, det);
  return { grn_no: g.grn_no as string, lot_no: lot?.lot_no as string | undefined };
}
export const IssueIn = z.object({ items: z.array(z.object({ materialId: z.coerce.number().int(), qty: pos })).min(1).max(60) });
export async function issue(c: Q, u: User, no: string, items: z.output<typeof IssueIn>['items']) {
  const b = await live(c, no), need_ = await materials(c, b);
  if (new Set(items.map((i) => i.materialId)).size !== items.length) bad('List each material once');
  for (const it of [...items].sort((a, z) => a.materialId - z.materialId)) {
    const l = need_.find((x) => x.material_id === it.materialId);
    if (!l) { bad(`That material is not on ${no} v${b.version}`); continue; }
    if (l.issued + it.qty > l.required * RULES.over + 0.001) bad(`${l.material}: issuing ${nm(it.qty)} ${l.uom} would go over the BOM quantity of ${nm(l.required)} ${l.uom} by more than 10%. Revise the BOM first.`);
    // lots reserved for this BOM first, then free stock, oldest first
    const lots = (await find<any>(Lot, { material_id: it.materialId, on_hand: { $gt: 0 }, $or: [{ bom_id: b.id }, { bom_id: null }] }, { c, sort: { created_at: 1, id: 1 } })).sort((x, y) => Number(x.bom_id == null) - Number(y.bom_id == null));
    let left = r3(it.qty); const used: string[] = []; let ref = '';
    const have = sum(lots, (x) => x.on_hand);
    if (r3(have) < left) bad(`Not enough ${l.material} in stock: ${nm(have)} ${l.uom} available`);
    for (const t of lots) {
      if (left <= 0) break;
      const q = r3(Math.min(left, t.on_hand)); left = r3(left - q); used.push(t.lot_no);
      await set(Lot, { id: t.id }, { on_hand: r3(t.on_hand - q) }, c);
      ref = (await insert<any>(MaterialIssue, { bom_id: b.id, lot_id: t.id, qty: q, created_by: u.id }, c)).issue_no;
    }
    await event(c, b, u, 'Material issue', 'Material issued', ref, it.qty, l.uom, `${l.material} from ${used.join(', ')}`);
  }
  await started(c, b);
}

/* ---------- production ---------- */
const yarnIssued = async (c: Q, id: number) => {
  const is = await find<any>(MaterialIssue, { bom_id: id }, { c }), lots = await byIds<any>(Lot, is.map((i) => i.lot_id), c), mats = await byIds<any>(Material, [...lots.values()].map((l) => l.material_id), c);
  return sum(is, (i) => (mats.get(lots.get(i.lot_id).material_id)?.category === 'Yarn' ? i.qty : 0));
};
export const BeamIn = z.object({ lengthM: pos, ends: z.coerce.number().int().positive().optional(), sizeRecipe: txt.optional() });
export async function addBeam(c: Q, u: User, no: string, d: z.output<typeof BeamIn>) {
  const b = await live(c, no); if (b.route !== 'Woven') bad('Knitted fabric does not need a warp beam. Record knitted rolls directly.');
  if (!(await yarnIssued(c, b.id))) bad('Issue yarn against this BOM before warping');
  const t = sum(await find<any>(Beam, { bom_id: b.id }, { c }), (x) => x.length_m);
  if (t + d.lengthM > b.qty_m * 1.2) bad(`Warp length would be ${nm(t + d.lengthM)} m, more than 20% over the order of ${nm(b.qty_m)} m`);
  const x = await insert<any>(Beam, { bom_id: b.id, ends: d.ends ?? null, length_m: d.lengthM, size_recipe: d.sizeRecipe || null, created_by: u.id }, c);
  await event(c, b, u, 'Yarn prep', 'Beam warped and sized', x.beam_no, d.lengthM, 'm', d.sizeRecipe || ''); return { beam_no: x.beam_no as string };
}
export const GreigeIn = z.object({ beamNo: z.string().optional(), machine: txt.min(1), operator: txt.optional(), shift: z.enum(['A', 'B', 'C']).optional(), lengthM: pos.max(5000), weightKg: pos.max(5000) });
export async function addGreige(c: Q, u: User, no: string, d: z.output<typeof GreigeIn>) {
  const b = await live(c, no); let beam: any = null;
  if (b.route === 'Woven') {
    beam = await one<any>(Beam, { beam_no: d.beamNo || '', bom_id: b.id }, c);
    if (!beam) bad(`Choose a beam that belongs to ${no}`);
    const used = sum(await find<any>(GreigeRoll, { beam_id: beam.id }, { c }), (g) => g.length_m);
    if (used + d.lengthM > beam.length_m * 1.02) bad(`Beam ${beam.beam_no} has only ${nm(beam.length_m - used)} m left`);
  } else if (!(await yarnIssued(c, b.id))) bad('Issue yarn against this BOM before knitting');
  const x = await insert<any>(GreigeRoll, { bom_id: b.id, beam_id: beam?.id ?? null, machine: d.machine, operator: d.operator || null, shift: d.shift ?? null, length_m: d.lengthM, weight_kg: d.weightKg, created_by: u.id }, c);
  await event(c, b, u, 'Weaving', 'Greige roll doffed', x.roll_no, d.lengthM, 'm', `${d.machine}${beam ? ' · ' + beam.beam_no : ''}`); return { roll_no: x.roll_no as string };
}
export const BatchIn = z.object({ machine: txt.min(1), recipe: txt.optional(), rolls: z.array(z.string()).min(1, 'choose at least one greige roll').max(200) });
export async function addBatch(c: Q, u: User, no: string, d: z.output<typeof BatchIn>) {
  const b = await live(c, no), ids = [...new Set(d.rolls)];
  const g = await find<any>(GreigeRoll, { roll_no: { $in: ids }, bom_id: b.id, dye_batch_id: null }, { c });
  if (g.length !== ids.length) bad(`Every roll must belong to ${no} and not be in another batch`);
  const kg = sum(g, (x) => x.weight_kg), m = sum(g, (x) => x.length_m);
  const x = await insert<any>(DyeBatch, { bom_id: b.id, machine: d.machine, recipe: d.recipe || null, load_kg: kg, created_by: u.id }, c);
  await setMany(GreigeRoll, { id: { $in: g.map((r) => r.id) } }, { dye_batch_id: x.id }, c);
  await event(c, b, u, 'Dyeing', 'Dye batch started', x.batch_no, m, 'm', `${d.machine} · ${g.length} rolls · ${nm(kg)} kg`); return { batch_no: x.batch_no as string };
}
export async function shadeCheck(c: Q, u: User, batchNo: string, de: number) {
  const h = await one<any>(DyeBatch, { batch_no: batchNo }, c); if (!h) return bad('Dye batch not found');
  const b = await live(c, (await byId(c, h.bom_id)).bom_no), ok = de <= RULES.deltaE;
  if (h.status === 'Passed') bad(`${batchNo} has already passed`);
  await set(DyeBatch, { id: h.id }, { delta_e: de, status: ok ? 'Passed' : 'Re-process', passed_at: ok ? new Date() : null, reprocess_count: h.reprocess_count + (ok ? 0 : 1) }, c);
  await event(c, b, u, 'Dyeing', ok ? 'Shade approved' : 'Shade failed, sent for re-process', batchNo, null, null, `ΔE ${de} against limit ${RULES.deltaE}`); return { status: ok ? 'Passed' : 'Re-process' };
}
export const FinishIn = z.object({ machine: txt.min(1), rolls: z.array(z.object({ greigeNo: z.string(), lengthM: pos, widthIn: pos.max(200) })).min(1).max(200) });
export async function finish(c: Q, u: User, no: string, d: z.output<typeof FinishIn>) {
  const b = await live(c, no), out: string[] = []; let tot = 0;
  for (const r of d.rolls) {
    const g = await one<any>(GreigeRoll, { roll_no: r.greigeNo, bom_id: b.id }, c);
    if (!g) return bad(`${r.greigeNo} does not belong to ${no}`);
    const batch = g.dye_batch_id != null ? await one<any>(DyeBatch, { id: g.dye_batch_id }, c) : undefined;
    if (await one(FinishedRoll, { greige_roll_id: g.id }, c)) bad(`${r.greigeNo} is already finished`);
    if (batch?.status !== 'Passed') bad(`${r.greigeNo} cannot be finished: its dye batch has not passed the shade check`);
    if (r.lengthM > g.length_m * 1.05) bad(`${r.greigeNo}: finished length is more than 5% over its greige length of ${nm(g.length_m)} m`);
    out.push((await insert<any>(FinishedRoll, { bom_id: b.id, greige_roll_id: g.id, machine: d.machine, length_m: r.lengthM, width_in: r.widthIn, created_by: u.id }, c)).roll_no); tot += r.lengthM;
  }
  await event(c, b, u, 'Finishing', 'Rolls finished', out.length > 1 ? `${out[0]} to ${out[out.length - 1]}` : out[0], r3(tot), 'm', `${d.machine} · ${out.length} rolls`); return { rolls: out };
}
const Defect = z.object({ at: z.coerce.number().min(0), defect: txt.min(1), points: z.coerce.number().int().min(1).max(4) });
export const InspectIn = z.object({ inspector: txt.optional(), hold: z.boolean().default(false), widthIn: pos.max(200).optional(), lengthM: pos.max(5000).optional(), defects: z.array(Defect).max(500) });
export async function inspect(c: Q, u: User, roll: string, d: z.output<typeof InspectIn>) {
  const f = await one<any>(FinishedRoll, { roll_no: roll }, c); if (!f) return bad('Finished roll not found');
  const b = await live(c, (await byId(c, f.bom_id)).bom_no), greigeM = (await one<any>(GreigeRoll, { id: f.greige_roll_id }, c))!.length_m;
  if (['Packed', 'Dispatched'].includes(f.status)) bad(`${roll} is already ${f.status.toLowerCase()}`);
  const L = d.lengthM ?? f.length_m, W = d.widthIn ?? f.width_in;
  if (L > greigeM * 1.05) bad('Inspected length is more than 5% over the greige length');
  if (d.defects.some((x) => x.at > L)) bad(`A defect is logged beyond the roll length of ${L} m`);
  const pts = d.defects.reduce((a, x) => a + x.points, 0), p100 = Math.round((pts * 3600 / (W * L * 1.0936133)) * 10) / 10;
  const grade = p100 <= RULES.gradeA ? 'A' : p100 <= RULES.gradeB ? 'B' : 'Reject', st = grade === 'Reject' ? 'Rejected' : d.hold ? 'On Hold' : 'In Stock';
  await RollDefect.deleteMany({ roll_id: f.id }, { session: c });
  for (const x of d.defects) await insert(RollDefect, { roll_id: f.id, at_m: x.at, defect: x.defect, points: x.points }, c);
  await set(FinishedRoll, { id: f.id }, { length_m: L, width_in: W, points: pts, points_100: p100, grade, status: st, inspector: d.inspector || u.name, inspected_at: new Date() }, c);
  await event(c, b, u, 'Inspection', grade === 'Reject' ? 'Roll rejected' : d.hold ? 'Roll put on hold' : `Roll graded ${grade}`, roll, L, 'm', `${p100} points per 100 sq yd`);
  return { points: pts, points100: p100, grade, status: st };
}
/* ---------- packing, dispatch, billing ---------- */
export async function pack(c: Q, u: User, no: string, rolls: string[]) {
  const b = await live(c, no), ids = [...new Set(rolls)];
  const f = await find<any>(FinishedRoll, { roll_no: { $in: ids }, bom_id: b.id, status: 'In Stock' }, { c });
  if (!ids.length || f.length !== ids.length) bad(`Choose inspected rolls of ${no} that are in stock`);
  const m = sum(f, (x) => x.length_m), done = sum(await find<any>(FinishedRoll, { bom_id: b.id, status: { $in: ['Packed', 'Dispatched'] } }, { c }), (x) => x.length_m);
  if (done + m > b.qty_m * RULES.ship) bad(`Packing ${nm(done + m)} m would be more than 5% over the order of ${nm(b.qty_m)} m`);
  const x = await insert<any>(PackingList, { bom_id: b.id, created_by: u.id }, c);
  await setMany(FinishedRoll, { id: { $in: f.map((r) => r.id) } }, { status: 'Packed', packing_id: x.id }, c);
  await event(c, b, u, 'Packing', 'Packing list created', x.pl_no, r3(m), 'm', `${f.length} rolls`); return { pl_no: x.pl_no as string };
}
export const ShipIn = z.object({ vehicle: txt.min(3, 'enter the vehicle number'), ewayBill: txt.optional(), gstPct: z.coerce.number().min(0).max(28), irn: txt.optional() });
export async function dispatch(c: Q, u: User, pl: string, d: z.output<typeof ShipIn>) {
  const h = await one<any>(PackingList, { pl_no: pl }, c); if (!h) return bad('Packing list not found');
  const b = await live(c, (await byId(c, h.bom_id)).bom_no);
  if (h.status !== 'Packed') bad(`${pl} is already dispatched`);
  await set(PackingList, { id: h.id }, { status: 'Dispatched', vehicle: d.vehicle, eway_bill: d.ewayBill || null, dispatched_at: new Date() }, c);
  await setMany(FinishedRoll, { packing_id: h.id }, { status: 'Dispatched' }, c);
  const m = sum(await find<any>(FinishedRoll, { packing_id: h.id }, { c }), (x) => x.length_m), tax = Math.round(m * b.rate * 100) / 100, gst = Math.round(tax * d.gstPct) / 100;
  const i = await insert<any>(Invoice, { bom_id: b.id, packing_id: h.id, metres: m, taxable: tax, gst_pct: d.gstPct, gst, irn: d.irn || null, due_date: addDays(today(), b.terms_days) }, c);
  const all = sum(await find<any>(FinishedRoll, { bom_id: b.id, status: 'Dispatched' }, { c }), (x) => x.length_m);
  await set(SalesOrder, { id: b.so_id }, { status: all >= b.qty_m * 0.95 ? 'Dispatched' : 'Part dispatched' }, c);
  await event(c, b, u, 'Dispatch', 'Goods dispatched', pl, m, 'm', `Vehicle ${d.vehicle}`);
  await event(c, b, u, 'Dispatch', 'Invoice created', i.inv_no, null, null, `₹${nm(tax + gst)} including GST`); return { inv_no: i.inv_no as string };
}
export async function pay(c: Q, u: User, no: string, amt: number) {
  const i = await one<any>(Invoice, { inv_no: no }, c); if (!i) return bad('Invoice not found');
  const open = r2(i.taxable + i.gst - i.paid); if (amt > open) bad(`Only ₹${nm(open)} is open on ${no}`);
  await set(Invoice, { id: i.id }, { paid: r2(i.paid + amt), status: amt >= open ? 'Paid' : 'Partial' }, c);
  await event(c, await byId(c, i.bom_id), u, 'Dispatch', 'Payment received', no, null, null, `₹${nm(amt)}`);
}

/* ---------- the tracker ---------- */
export async function track(no: string) {
  const c: Q = undefined, b = await getBom(c, no), id = b.id;
  const vers = await find<any>(BomVersion, { bom_id: id }, { sort: { version: -1 } }), vusers = await byIds<any>(AppUser, vers.flatMap((v) => [v.approved_by, v.created_by]));
  const versions = vers.map((v) => ({ ...v, approved_name: vusers.get(v.approved_by)?.name ?? null, created_name: vusers.get(v.created_by)?.name ?? null }));
  const open = vers.find((v) => ['Draft', 'Pending approval'].includes(v.status));
  const [mat, draft, poRows, grnRows, issueRows, beamRows, greigeRows, batchRows, finRows, packRows, invs, evRows, recs] = await Promise.all([
    b.ver_id ? materials(c, b) : [], open ? materials(c, b, open.id) : [],
    find<any>(PurchaseOrder, { bom_id: id }, { sort: { id: 1 } }), find<any>(Grn, { bom_id: id }, { sort: { id: 1 } }), find<any>(MaterialIssue, { bom_id: id }, { sort: { id: 1 } }),
    find<any>(Beam, { bom_id: id }, { sort: { id: 1 } }), find<any>(GreigeRoll, { bom_id: id }, { sort: { id: 1 } }), find<any>(DyeBatch, { bom_id: id }, { sort: { id: 1 } }),
    find<any>(FinishedRoll, { bom_id: id }, { sort: { id: 1 } }), find<any>(PackingList, { bom_id: id }, { sort: { id: 1 } }), find<any>(Invoice, { bom_id: id }, { sort: { id: 1 } }),
    find<any>(BomEvent, { bom_id: id }, { sort: { id: -1 }, limit: 300 }), find<any>(RecordDoc, { bom_id: id }, { sort: { id: -1 } }),
  ]);
  const [mats, parties, lots, evUsers] = await Promise.all([byIds<any>(Material, poRows.map((o) => o.material_id)), byIds<any>(Party, poRows.map((o) => o.vendor_id)), byIds<any>(Lot, [...grnRows.map((g) => g.lot_id), ...issueRows.map((i) => i.lot_id)]), byIds<any>(AppUser, evRows.map((e) => e.user_id))]);
  const poById = new Map(poRows.map((o) => [o.id, o])), lotMat = await byIds<any>(Material, [...lots.values()].map((l) => l.material_id));
  const pos_ = poRows.map((o) => ({ po_no: o.po_no, qty: o.qty, received: o.received, rate: o.rate, status: o.status, delivery_date: o.delivery_date, material: mats.get(o.material_id).name, uom: mats.get(o.material_id).uom, vendor: parties.get(o.vendor_id).name }));
  const grns = grnRows.map((g) => { const o = poById.get(g.po_id), l = lots.get(g.lot_id), m = mats.get(o.material_id);
    return { grn_no: g.grn_no, qty: g.qty, rejected: g.rejected, created_at: g.created_at, po_no: o.po_no, lot_no: l?.lot_no ?? null, on_hand: l?.on_hand ?? null, supplier_lot: l?.supplier_lot ?? null, material: m.name, uom: m.uom }; });
  const issues = issueRows.map((i) => { const l = lots.get(i.lot_id), m = lotMat.get(l.material_id); return { issue_no: i.issue_no, qty: i.qty, created_at: i.created_at, lot_no: l.lot_no, material: m.name, uom: m.uom }; });
  const usedBy = group(greigeRows, (g) => g.beam_id), beamNo = new Map(beamRows.map((w) => [w.id, w.beam_no])), batchById = new Map(batchRows.map((d) => [d.id, d])), finByGreige = new Map(finRows.map((f) => [f.greige_roll_id, f]));
  const beams = beamRows.map((w) => ({ ...w, used: sum(usedBy.get(w.id) || [], (g) => g.length_m) }));
  const greige = greigeRows.map((g) => ({ ...g, beam_no: beamNo.get(g.beam_id) ?? null, batch_no: batchById.get(g.dye_batch_id)?.batch_no ?? null, batch_status: batchById.get(g.dye_batch_id)?.status ?? null, finished_no: finByGreige.get(g.id)?.roll_no ?? null }));
  const batches = batchRows.map((d) => ({ ...d, metres: sum(greigeRows.filter((g) => g.dye_batch_id === d.id), (g) => g.length_m) }));
  const greigeNo = new Map(greigeRows.map((g) => [g.id, g.roll_no])), plNo = new Map(packRows.map((p) => [p.id, p.pl_no]));
  const fin = finRows.map((f) => ({ ...f, greige_no: greigeNo.get(f.greige_roll_id), pl_no: plNo.get(f.packing_id) ?? null }));
  const packs = packRows.map((p) => { const fs = finRows.filter((f) => f.packing_id === p.id); return { ...p, rolls: fs.length, metres: sum(fs, (f) => f.length_m) }; });
  const events = evRows.map((e) => ({ ...e, by_name: evUsers.get(e.user_id)?.name ?? null }));
  const linked = recs.map((r) => ({ screen: r.screen, doc_no: r.doc_no, status: r.status, created_at: r.created_at }));
  const S = (a: any[], f: (x: any) => number) => r3(a.reduce((t, x) => t + f(x), 0)), avg = (f: (x: any) => number) => (mat.length ? mat.reduce((t, x) => t + Math.min(1, f(x) / x.required), 0) / mat.length : 0);
  const q = b.qty_m, L = (x: any) => x.length_m, on = (e: string) => events.filter((x) => x.stage === e).map((x) => x.at)[0] ?? null;
  const graded = fin.filter((f) => f.grade && f.status !== 'Rejected'), packed = fin.filter((f) => ['Packed', 'Dispatched'].includes(f.status)), out = fin.filter((f) => f.status === 'Dispatched');
  const st = (key: string, name: string, pct: number, note: string, ev = name) => ({ key, name, pct: Math.min(100, Math.round(pct * 100)), note, last: on(ev), state: pct >= 0.95 ? 'done' : pct > 0 ? 'active' : 'todo' });
  const m = (n: number) => `${nm(n)} of ${nm(q)} m`;
  const stages = [
    { ...st('order', 'Sales order', 1, b.so_no), last: b.created_at },
    st('bom', 'BOM', b.ver_id ? 1 : 0.5, b.ver_id ? `v${b.version} approved` : open?.status || '', 'BOM'),
    st('purchase', 'Purchase', avg((x) => x.issued + x.on_hand + x.on_order), `${pos_.length} purchase orders`),
    st('receipt', 'Goods receipt', avg((x) => x.issued + x.on_hand), `${grns.length} receipts`),
    st('issue', 'Material issue', avg((x) => x.issued), `${mat.filter((x) => x.issued >= x.required * 0.95).length} of ${mat.length} materials`),
    ...(b.route === 'Woven' ? [st('beam', 'Yarn prep', S(beams, L) / q, m(S(beams, L)))] : []),
    st('weaving', b.route === 'Woven' ? 'Weaving' : 'Knitting', S(greige, L) / q, m(S(greige, L)), 'Weaving'),
    st('dyeing', 'Dyeing', S(batches.filter((x) => x.status === 'Passed'), (x) => x.metres) / q, m(S(batches.filter((x) => x.status === 'Passed'), (x) => x.metres))),
    st('finishing', 'Finishing', S(fin, L) / q, m(S(fin, L))),
    st('inspection', 'Inspection', S(graded, L) / q, m(S(graded, L))),
    st('packing', 'Packing', S(packed, L) / q, m(S(packed, L))),
    st('dispatch', 'Dispatch', S(out, L) / q, m(S(out, L))),
  ];
  const std = S(mat, (x) => x.required * x.std_rate), { ver_id, ...bom } = b;
  return { bom, stages, versions, draft: open ? { ...open, lines: draft } : null, materials: mat, pos: pos_, grns, issues, beams, greige, batches, finished: fin, packing: packs, invoices: invs, events, linked,
    cost: { standard: std, actual: S(mat, (x) => x.actual_cost), standardForIssued: S(mat, (x) => x.issued * x.std_rate), value: q * b.rate }, rules: RULES };
}

/** Finds the BOM number behind any document number, and the full chain when it is a roll. */
const FIND: [string, any, string][] = [['Purchase order', PurchaseOrder, 'po_no'], ['Goods receipt', Grn, 'grn_no'], ['Material lot', Lot, 'lot_no'], ['Material issue', MaterialIssue, 'issue_no'], ['Beam', Beam, 'beam_no'], ['Greige roll', GreigeRoll, 'roll_no'], ['Dye batch', DyeBatch, 'batch_no'], ['Finished roll', FinishedRoll, 'roll_no'], ['Packing list', PackingList, 'pl_no'], ['Invoice', Invoice, 'inv_no'], ['Register entry', RecordDoc, 'doc_no']];
export async function trace(ref: string) {
  const no = ref.trim().toUpperCase(); let kind = '', bomNo = '';
  const bm = await one<any>(Bom, { bom_no: no });
  if (bm) { kind = 'BOM'; bomNo = bm.bom_no; }
  if (!kind) { const so = await one<any>(SalesOrder, { so_no: no }), b = so && (await one<any>(Bom, { so_id: so.id })); if (b) { kind = 'Sales order'; bomNo = b.bom_no; } }
  if (!kind) for (const [k, M, f] of FIND) { const x = await one<any>(M, { [f]: no }); const b = x?.bom_id != null ? await one<any>(Bom, { id: x.bom_id }) : null; if (b) { kind = k; bomNo = b.bom_no; break; } }
  const lotRow = no.startsWith('LOT') ? await one<any>(Lot, { lot_no: no }) : undefined;
  const usedIn = lotRow ? [...(await byIds<any>(Bom, (await find<any>(MaterialIssue, { lot_id: lotRow.id })).map((i) => i.bom_id))).values()].map((b) => ({ bom_no: b.bom_no as string })).sort((a, z) => a.bom_no.localeCompare(z.bom_no)) : [];
  if (!bomNo && lotRow) { kind = 'Material lot'; bomNo = usedIn[0]?.bom_no || ''; }
  if (!kind) throw new NotFoundException(`No document or BOM number matches ${no}`);
  if (!bomNo) return { kind, ref: no, bom: null, usedIn, chain: [], lots: [] };
  const b = await getBom(undefined, bomNo); const chain: any[] = [];
  if (kind === 'Finished roll' || kind === 'Greige roll') {
    const fr = kind === 'Finished roll' ? await one<any>(FinishedRoll, { roll_no: no }) : undefined, g = (await one<any>(GreigeRoll, fr ? { id: fr.greige_roll_id } : { roll_no: no }))!;
    const f = fr ?? (await one<any>(FinishedRoll, { greige_roll_id: g.id })), w = g.beam_id != null ? await one<any>(Beam, { id: g.beam_id }) : undefined, d = g.dye_batch_id != null ? await one<any>(DyeBatch, { id: g.dye_batch_id }) : undefined;
    const p = f?.packing_id != null ? await one<any>(PackingList, { id: f.packing_id }) : undefined, i = p ? await one<any>(Invoice, { packing_id: p.id }) : undefined;
    if (p) chain.push(['dispatch', 'Packing and dispatch', p.pl_no, p.dispatched_at ? `Dispatched on ${p.vehicle} · ${i?.inv_no}` : 'Packed, not yet dispatched', p.dispatched_at ?? null]);
    if (f?.grade) chain.push(['quality', 'Final inspection', '4-point', `Grade ${f.grade} · ${f.points_100} points per 100 sq yd · ${f.inspector}`, f.inspected_at]);
    if (f) chain.push(['roll', 'Finished roll', f.roll_no, `${f.length_m} m · ${f.width_in} in · ${f.machine} · ${f.status}`, f.created_at]);
    if (d) chain.push(['dyeing', 'Dye batch', d.batch_no, `${d.machine} · ${d.delta_e == null ? 'shade not checked' : 'ΔE ' + d.delta_e} · ${d.status}`, d.created_at]);
    chain.push(['weaving', 'Greige roll', g.roll_no, `${g.machine} · ${g.length_m} m · ${g.weight_kg} kg${g.operator ? ' · ' + g.operator : ''}`, g.created_at]);
    if (w) chain.push(['yarn', "Weaver's beam", w.beam_no, `${w.length_m} m${w.size_recipe ? ' · ' + w.size_recipe : ''}`, w.created_at]);
  }
  const is = await find<any>(MaterialIssue, { bom_id: b.id }), lm = await byIds<any>(Lot, is.map((i) => i.lot_id)), mm = await byIds<any>(Material, [...lm.values()].map((l) => l.material_id));
  const gs = await find<any>(Grn, { lot_id: { $in: [...lm.keys()] } }), po = await byIds<any>(PurchaseOrder, gs.map((g) => g.po_id)), pv = await byIds<any>(Party, [...po.values()].map((o) => o.vendor_id));
  const lots = [...group(is, (i) => i.lot_id).entries()].map(([lid, rows]) => {
    const l = lm.get(lid), m = mm.get(l.material_id), mine = gs.filter((x) => x.lot_id === lid).sort((a, z) => a.id - z.id), g = mine[0], o = g && po.get(g.po_id);
    return { lot_no: l.lot_no as string, supplier_lot: l.supplier_lot ?? null, material: m.name, category: m.category as string, uom: m.uom, qty: sum(rows, (i) => i.qty), grn_no: g?.grn_no ?? null, po_no: o?.po_no ?? null, vendor: o ? pv.get(o.vendor_id)?.name ?? null : null, received: g?.created_at ?? null };
  }).sort((a, z) => z.category.localeCompare(a.category) || a.lot_no.localeCompare(z.lot_no));
  return { kind, ref: no, usedIn, bom: { bom_no: b.bom_no, version: b.version, status: b.status, so_no: b.so_no, customer: b.customer, quality: b.quality, shade: b.shade, hex: b.hex }, chain: chain.map(([icon, title, ref, text, at]) => ({ icon, title, ref, text, at })), lots };
}

const Note = z.object({ note: txt.default('') });
@Controller('api')
export class BomController {
  @Post('orders') order(@Me() u: User, @Body() b: unknown) { need(u, 'so.write'); const d = parse(OrderIn, b); return tx((c) => createOrder(c, u, d)); }
  @Post('boms') create(@Me() u: User, @Body() b: unknown) { need(u, 'bom.write'); const d = parse(z.object({ soNo: z.string() }), b); return tx((c) => createBom(c, u, d.soNo)); }
  @Get('boms/:no') get(@Param('no') no: string) { return track(no.toUpperCase()); }
  @Get('trace') trace(@Query('ref') r: string) { return trace(parse(z.string().min(3).max(40), r)); }
  @Put('boms/:no/lines') lines(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'bom.write'); const d = parse(LinesIn, b); return tx((c) => saveLines(c, no, d.lines)); }
  @Post('boms/:no/submit') submit(@Me() u: User, @Param('no') no: string) { need(u, 'bom.write'); return tx((c) => submitBom(c, u, no)); }
  @Post('boms/:no/approve') approve(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'bom.approve'); const d = parse(Note, b); return tx((c) => decideBom(c, u, no, true, d.note)); }
  @Post('boms/:no/reject') reject(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'bom.approve'); const d = parse(Note, b); return tx((c) => decideBom(c, u, no, false, d.note)); }
  @Post('boms/:no/revise') revise(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'bom.write'); const d = parse(z.object({ note: txt.min(3, 'give a reason for the change') }), b); return tx((c) => reviseBom(c, u, no, d.note)); }
  @Post('boms/:no/close') close(@Me() u: User, @Param('no') no: string) { need(u, 'bom.approve'); return tx((c) => closeBom(c, u, no)); }
  @Post('pos') po(@Me() u: User, @Body() b: unknown) { need(u, 'po.write'); const d = parse(PoIn, b); return tx((c) => createPo(c, u, d)); }
  @Post('pos/:no/decide') decide(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'po.approve'); const d = parse(z.object({ ok: z.boolean() }), b); return tx((c) => decidePo(c, u, no, d.ok)); }
  @Post('pos/:no/receive') receive(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'store'); const d = parse(GrnIn, b); return tx((c) => receive(c, u, no, d)); }
  @Post('boms/:no/issue') issue(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'store'); const d = parse(IssueIn, b); return tx((c) => issue(c, u, no, d.items)); }
  @Post('boms/:no/beams') beam(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'production'); const d = parse(BeamIn, b); return tx((c) => addBeam(c, u, no, d)); }
  @Post('boms/:no/greige') greige(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'production'); const d = parse(GreigeIn, b); return tx((c) => addGreige(c, u, no, d)); }
  @Post('boms/:no/batches') batch(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'dye'); const d = parse(BatchIn, b); return tx((c) => addBatch(c, u, no, d)); }
  @Post('batches/:no/shade') shade(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'dye'); const d = parse(z.object({ deltaE: z.coerce.number().min(0).max(50) }), b); return tx((c) => shadeCheck(c, u, no, d.deltaE)); }
  @Post('boms/:no/finish') finish(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'dye'); const d = parse(FinishIn, b); return tx((c) => finish(c, u, no, d)); }
  @Get('rolls/:no') async roll(@Param('no') no: string) {
    const f = await one<any>(FinishedRoll, { roll_no: no.toUpperCase() });
    if (!f) throw new NotFoundException('Finished roll not found');
    const b = await getBom(undefined, (await byId(undefined, f.bom_id)).bom_no);
    return { ...f, bom_no: b.bom_no, quality: b.quality, shade: b.shade, hex: b.hex, rules: RULES, defects: (await find<any>(RollDefect, { roll_id: f.id }, { sort: { at_m: 1 } })).map((x) => ({ at: x.at_m, defect: x.defect, points: x.points })) };
  }
  @Post('rolls/:no/inspect') inspect(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'qc'); const d = parse(InspectIn, b); return tx((c) => inspect(c, u, no, d)); }
  @Post('boms/:no/packing') pack(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'dispatch'); const d = parse(z.object({ rolls: z.array(z.string()).max(1000) }), b); return tx((c) => pack(c, u, no, d.rolls)); }
  @Post('packing/:no/dispatch') ship(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'dispatch'); const d = parse(ShipIn, b); return tx((c) => dispatch(c, u, no, d)); }
  @Post('invoices/:no/pay') pay(@Me() u: User, @Param('no') no: string, @Body() b: unknown) { need(u, 'finance'); const d = parse(z.object({ amount: pos }), b); return tx((c) => pay(c, u, no, d.amount)); }
}

