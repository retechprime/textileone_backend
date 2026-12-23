import { AppUser, AuditLog, Beam, Bom, BomLine, BomVersion, DyeBatch, FinishedRoll, Grn, GreigeRoll, Invoice, Lot, Material, MaterialIssue, PackingList, Party, PurchaseOrder, Quality, SalesOrder, Shade, TABLES, byIds, find, group, istDay, sum, today } from './db';
import { Master } from './screens';

/** One list row: the row id, then values c0, c1, c2 ... in column order, like the SQL views of the SQL version. */
export type Row = { id: number } & Record<string, any>;
const row = (id: number, ...v: any[]): Row => { const r: Row = { id }; v.forEach((x, i) => { r['c' + i] = x ?? null; }); return r; };
const round = Math.round;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);

/** Every BOM with its order, customer, quality and shade, so each view can add columns by joining in memory. */
async function ctx() {
  const boms = await find<any>(Bom, {}), sos = await find<any>(SalesOrder, {});
  const [party, quality, shade] = await Promise.all([byIds<any>(Party, sos.map((s) => s.customer_id)), byIds<any>(Quality, sos.map((s) => s.quality_id)), byIds<any>(Shade, sos.map((s) => s.shade_id))]);
  const soById = new Map(sos.map((s) => [s.id, s])), bomById = new Map<number, any>();
  for (const b of boms) { const s = soById.get(b.so_id); bomById.set(b.id, { b, s, p: party.get(s.customer_id), q: quality.get(s.quality_id), h: shade.get(s.shade_id) }); }
  return { boms, sos, party, quality, shade, bomById, soById };
}
const bn = (m: Map<number, any>, id: number | null) => (id != null ? m.get(id)?.b.bom_no ?? null : null);

export const VIEWS: Record<string, () => Promise<Row[]>> = {
  'bom-list': async () => {
    const x = await ctx(), vers = group(await find<any>(BomVersion, {}), (v) => v.bom_id), fin = group(await find<any>(FinishedRoll, { status: 'Dispatched' }), (f) => f.bom_id);
    return x.boms.map(({ id }) => { const { b, s, p, q, h } = x.bomById.get(id)!; return row(b.id, b.bom_no, s.so_no, p.name, q.name, h.name, s.qty_m, s.delivery_date, Math.max(1, ...(vers.get(b.id) || []).map((v) => v.version)), round((100 * sum(fin.get(b.id) || [], (f) => f.length_m)) / s.qty_m), b.status); });
  },
  'sales-orders': async () => {
    const x = await ctx(), bomOf = new Map(x.boms.map((b) => [b.so_id, b]));
    return x.sos.map((s) => row(s.id, s.so_no, bomOf.get(s.id)?.bom_no, x.party.get(s.customer_id).name, x.quality.get(s.quality_id).name, x.shade.get(s.shade_id).name, s.qty_m, round(s.qty_m * s.rate), s.delivery_date, s.status));
  },
  'procurement-pos': async () => {
    const x = await ctx(), pos = await find<any>(PurchaseOrder, {}), [v, m] = await Promise.all([byIds<any>(Party, pos.map((o) => o.vendor_id)), byIds<any>(Material, pos.map((o) => o.material_id))]);
    return pos.map((o) => row(o.id, o.po_no, bn(x.bomById, o.bom_id), v.get(o.vendor_id).name, m.get(o.material_id).name, o.qty, m.get(o.material_id).uom, round(o.qty * o.rate), o.delivery_date, Math.round((100 * o.received / o.qty) * 1e4) / 1e4, o.status));
  },
  'inventory-stock': async () => {
    const x = await ctx(), lots = await find<any>(Lot, {}), m = await byIds<any>(Material, lots.map((l) => l.material_id));
    return lots.map((l) => row(l.id, l.lot_no, bn(x.bomById, l.bom_id), m.get(l.material_id).name, m.get(l.material_id).category, l.supplier_lot, l.qty_in, l.on_hand, m.get(l.material_id).uom, round(l.on_hand * l.rate), l.location, l.on_hand === 0 ? 'Used' : l.bom_id != null ? 'Reserved' : 'Available'));
  },
  'inventory-grn': async () => {
    const x = await ctx(), gs = await find<any>(Grn, {}), po = await byIds<any>(PurchaseOrder, gs.map((g) => g.po_id)), [v, m, l] = await Promise.all([byIds<any>(Party, [...po.values()].map((o) => o.vendor_id)), byIds<any>(Material, [...po.values()].map((o) => o.material_id)), byIds<any>(Lot, gs.map((g) => g.lot_id))]);
    return gs.map((g) => { const o = po.get(g.po_id); return row(g.id, g.grn_no, bn(x.bomById, g.bom_id), o.po_no, v.get(o.vendor_id).name, m.get(o.material_id).name, g.qty, g.rejected, m.get(o.material_id).uom, l.get(g.lot_id)?.lot_no, istDay(g.created_at), g.rejected === 0 ? 'Accepted' : g.rejected === g.qty ? 'Rejected' : 'Conditional'); });
  },
  'inventory-rolls': async () => {
    const x = await ctx(), fs = await find<any>(FinishedRoll, {}), pl = await byIds<any>(PackingList, fs.map((f) => f.packing_id));
    return fs.map((f) => { const { b, q, h } = x.bomById.get(f.bom_id)!; return row(f.id, f.roll_no, b.bom_no, q.name, h.name, f.length_m, f.width_in, f.points_100, f.grade, pl.get(f.packing_id)?.pl_no, f.status); });
  },
  'ppc-mrp': async () => {
    const x = await ctx(), open = x.boms.filter((b) => b.status !== 'Closed'), vers = await find<any>(BomVersion, { bom_id: { $in: open.map((b) => b.id) }, status: 'Approved' });
    const lines = await find<any>(BomLine, { version_id: { $in: vers.map((v) => v.id) } }, { sort: { line_no: 1 } }), m = await byIds<any>(Material, lines.map((l) => l.material_id));
    const issues = group(await find<any>(MaterialIssue, { bom_id: { $in: open.map((b) => b.id) } }), (i) => i.bom_id), lots = await find<any>(Lot, {}), lotById = new Map(lots.map((l) => [l.id, l]));
    const orders = await find<any>(PurchaseOrder, { bom_id: { $in: open.map((b) => b.id) }, status: { $in: ['Pending', 'Approved', 'Partial'] } });
    const out: Row[] = [];
    for (const v of vers) for (const l of lines.filter((y) => y.version_id === v.id)) {
      const { b, s } = x.bomById.get(v.bom_id)!, mat = m.get(l.material_id);
      const req = Math.round(l.qty_per_m * (1 + l.wastage_pct / 100) * s.qty_m * 10) / 10;
      const iss = sum(issues.get(b.id) || [], (i) => (lotById.get(i.lot_id)?.material_id === mat.id ? i.qty : 0));
      const onh = sum(lots.filter((t) => t.material_id === mat.id && t.bom_id === b.id), (t) => t.on_hand);
      const ord = sum(orders.filter((o) => o.material_id === mat.id && o.bom_id === b.id), (o) => Math.max(0, o.qty - o.received));
      out.push(row(l.id, mat.name, b.bom_no, req, iss, onh, ord, Math.max(0, req - iss - onh - ord), mat.uom, s.delivery_date, req - iss - onh - ord > 0.01 ? 'Shortage' : 'Covered'));
    }
    return out;
  },
  'weaving-beams': async () => {
    const x = await ctx(), beams = await find<any>(Beam, {}), used = group(await find<any>(GreigeRoll, {}), (g) => g.beam_id);
    return beams.map((w) => { const u = sum(used.get(w.id) || [], (g) => g.length_m), { b, q } = x.bomById.get(w.bom_id)!;
      return row(w.id, w.beam_no, b.bom_no, q.name, w.ends, w.length_m, Math.max(0, w.length_m - u), w.size_recipe, istDay(w.created_at), u === 0 ? 'Ready' : u >= w.length_m * 0.97 ? 'Exhausted' : 'On Loom'); });
  },
  'weaving-greige': async () => {
    const x = await ctx(), gs = await find<any>(GreigeRoll, {}), beams = await byIds<any>(Beam, gs.map((g) => g.beam_id)), fin = new Set((await find<any>(FinishedRoll, {})).map((f) => f.greige_roll_id));
    return gs.map((g) => row(g.id, g.roll_no, bn(x.bomById, g.bom_id), g.machine, beams.get(g.beam_id)?.beam_no, x.bomById.get(g.bom_id)!.q.name, g.length_m, g.weight_kg, istDay(g.created_at), fin.has(g.id) ? 'Finished' : g.dye_batch_id != null ? 'Dyeing' : 'Available'));
  },
  'dyeing-batches': async () => {
    const x = await ctx();
    return (await find<any>(DyeBatch, {})).map((d) => { const { b, q, h } = x.bomById.get(d.bom_id)!; return row(d.id, d.batch_no, b.bom_no, d.machine, h.name, q.name, d.load_kg, d.delta_e, d.reprocess_count, istDay(d.created_at), d.status); });
  },
  'dispatch-packing': async () => {
    const x = await ctx(), fin = group(await find<any>(FinishedRoll, { packing_id: { $ne: null } }), (f) => f.packing_id);
    return (await find<any>(PackingList, {})).map((l) => { const fs = fin.get(l.id) || [], { b, p } = x.bomById.get(l.bom_id)!;
      return row(l.id, l.pl_no, b.bom_no, p.name, fs.length, fs.length ? sum(fs, (f) => f.length_m) : null, l.vehicle, l.eway_bill, istDay(l.created_at), l.status); });
  },
  'dispatch-invoices': async () => {
    const x = await ctx();
    return (await find<any>(Invoice, {})).map((i) => { const { b, p } = x.bomById.get(i.bom_id)!; return row(i.id, i.inv_no, b.bom_no, p.name, i.metres, i.taxable, i.gst, i.irn, istDay(i.created_at), i.status); });
  },
  'finance-ar': async () => {
    const x = await ctx(), t = today();
    return (await find<any>(Invoice, {})).map((i) => { const { b, p } = x.bomById.get(i.bom_id)!, unpaid = i.status !== 'Paid';
      return row(i.id, i.inv_no, b.bom_no, p.name, i.due_date, round(i.taxable + i.gst), round(i.taxable + i.gst - i.paid), unpaid ? Math.max(0, dayDiff(t, i.due_date)) : 0, unpaid && i.due_date < t ? 'Overdue' : i.status); });
  },
  'admin-audit': async () => {
    const logs = await find<any>(AuditLog, {}), users = await byIds<any>(AppUser, logs.map((l) => l.user_id)), M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return logs.map((a) => { const d = new Date(new Date(a.at).getTime() + 5.5 * 36e5), p = (n: number) => String(n).padStart(2, '0');
      return row(a.id, `${p(d.getUTCDate())} ${M[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`, users.get(a.user_id)?.name, a.action, a.ref, a.detail); });
  },
};

/** Master tables: code, the editable fields, then status. */
export async function masterRows(s: Master): Promise<Row[]> {
  return (await find<any>(TABLES[s.table], s.filter)).map((r) => row(r.id, r.code, ...s.keys.map((k) => r[k]), r.status));
}
