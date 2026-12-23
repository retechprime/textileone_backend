import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Me, User, can, need, parse } from './auth';
import { Bom, Machine, Material, Party, Q, Quality, RecordDoc, Shade, TABLES, audit, find, insert, nextNo, one, set, setMany, tx } from './db';
import { Col, SCREENS, Screen, isMaster } from './screens';
import { Row, VIEWS, masterRows } from './views';

const NUM = new Set(['n', 'n1', 'n2', 'm', 'r', 'p', 'b']);
export function screen(u: User, id: string): Screen {
  const s = SCREENS.get(id); if (!s) throw new NotFoundException('Screen not found');
  if (s.read) need(u, s.read); return s;
}
/** Register rows live in one collection; this exposes them as the same c0..cn columns the views use. */
async function recordRows(s: Screen): Promise<Row[]> {
  const last = s.cols.length - 1, recs = await find<any>(RecordDoc, { screen: s.id }), boms = new Map((await find<any>(Bom, { id: { $in: recs.map((r) => r.bom_id).filter((x) => x != null) } })).map((b) => [b.id, b.bom_no]));
  return recs.map((r) => {
    const o: Row = { id: r.id };
    s.cols.forEach((x, i) => {
      const v = i === 0 ? r.doc_no : i === last ? r.status : x.f === 'bom' ? boms.get(r.bom_id) : r.data?.[i];
      o['c' + i] = v == null || v === '' ? null : NUM.has(x.f) ? Number(v) : String(v);
    });
    return o;
  });
}
const rowsOf = (s: Screen): Promise<Row[]> => (isMaster(s) ? masterRows(s) : VIEWS[s.id] ? VIEWS[s.id]() : recordRows(s));
const ListQ = z.object({ q: z.string().max(100).default(''), status: z.string().max(40).default(''), sort: z.coerce.number().int().min(-1).default(-1), dir: z.enum(['asc', 'desc']).default('asc'), page: z.coerce.number().int().min(0).default(0), bom: z.string().max(30).default('') });
const cmp = (a: any, b: any) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b)));
export async function list(s: Screen, o: z.output<typeof ListQ>, size = 12) {
  const n = s.cols.length, si = s.cols.findIndex((c) => c.f === 's'), mi = s.cols.findIndex((c) => c.f === 'm'), bi = s.cols.findIndex((c) => c.f === 'bom');
  let all = await rowsOf(s);
  const q = o.q.toLowerCase();
  if (q) all = all.filter((r) => s.cols.map((_, i) => r['c' + i]).filter((v) => v != null).join(' ').toLowerCase().includes(q));
  if (o.bom && bi >= 0) all = all.filter((r) => r['c' + bi] === o.bom);
  const counts: Record<string, number> = {}; if (si >= 0) for (const r of all) counts[r['c' + si]] = (counts[r['c' + si]] || 0) + 1;
  const sel = o.status && si >= 0 ? all.filter((r) => r['c' + si] === o.status) : all;
  const col = o.sort >= 0 && o.sort < n ? 'c' + o.sort : '', dir = o.dir === 'asc' ? 1 : -1;
  const sorted = [...sel].sort((a, b) => {
    if (col) { const x = a[col], y = b[col]; if ((x == null) !== (y == null)) return x == null ? 1 : -1; if (x != null) { const c = cmp(x, y) * dir; if (c) return c; } }
    return b.id - a.id;
  });
  return { total: sel.length, sum: mi >= 0 ? { label: s.cols[mi].l, value: sel.reduce((t, r) => t + (r['c' + mi] || 0), 0) } : null, counts, size, rows: sorted.slice(o.page * size, o.page * size + size).map((r) => ({ id: r.id, v: s.cols.map((_, i) => r['c' + i] ?? null) })) };
}
const blank = (v: unknown) => v === undefined || v === null || v === '';
function clean(c: Col, v: unknown) {
  if (blank(v)) return null;
  if (NUM.has(c.f)) { const n = Number(v); if (!Number.isFinite(n)) throw new BadRequestException(`${c.l}: enter a number`); if (n < 0) throw new BadRequestException(`${c.l}: cannot be negative`); return n; }
  const t = String(v).trim().slice(0, 200);
  if (c.f === 'd' && (!/^\d{4}-\d\d-\d\d$/.test(t) || isNaN(Date.parse(t)))) throw new BadRequestException(`${c.l}: enter a date`);
  if (c.opts && !c.opts.includes(t)) throw new BadRequestException(`${c.l}: choose from the list`);
  return t;
}
const Values = z.object({ values: z.record(z.string(), z.any()), bomNo: z.string().trim().max(30).optional() });
async function bomId(c: Q, no?: string) {
  if (!no) return null;
  const b = await one<any>(Bom, { bom_no: no.toUpperCase() }, c);
  if (!b) throw new BadRequestException(`BOM number ${no} does not exist`);
  return b.id as number;
}
/** v is keyed by column position, matching the form. */
export async function createRow(c: Q, u: User, s: Screen, v: Record<string, unknown>, bomNo?: string, status = s.statuses[0]) {
  const last = s.cols.length - 1;
  if (isMaster(s)) {
    const val = s.keys.map((_, i) => clean(s.cols[i + 1], v[i + 1])); if (!val[0]) throw new BadRequestException(`${s.cols[1].l} is required`);
    const doc: Record<string, unknown> = {}; s.keys.forEach((k, i) => { if (val[i] !== null) doc[k] = val[i]; });
    if (s.id === 'sales-customers') doc.kind = 'Customer'; else if (s.table === 'party' && !doc.kind) doc.kind = 'Vendor';
    const r = await insert<any>(TABLES[s.table], doc, c);
    await audit(c, u.id, `${s.t}: added`, r.code, String(val[0])); return { id: r.id, no: r.code };
  }
  if (!s.prefix) throw new BadRequestException('Records on this screen are created from the BOM tracker');
  const data: Record<string, unknown> = {};
  s.cols.forEach((col, i) => { if (i > 0 && i < last && col.f !== 'bom') { const x = clean(col, v[i]); if (x !== null) data[i] = x; } });
  if (!Object.keys(data).length) throw new BadRequestException('Fill in at least one field');
  const r = await insert<any>(RecordDoc, { screen: s.id, doc_no: await nextNo(s.prefix, 5, c), bom_id: s.bom ? await bomId(c, bomNo) : null, status, data, created_by: u.id }, c);
  await audit(c, u.id, `${s.t}: created`, r.doc_no, bomNo || ''); return { id: r.id, no: r.doc_no };
}
@Controller('api')
export class RegistersController {
  @Get('lists/:id') async get(@Me() u: User, @Param('id') id: string, @Query() q: unknown) { return list(screen(u, id), parse(ListQ, q)); }
  @Get('lists/:id/csv') async csv(@Me() u: User, @Param('id') id: string, @Query() q: unknown, @Res() res: Response) {
    const s = screen(u, id), d = await list(s, { ...parse(ListQ, q), page: 0 }, 20000);
    // A leading =,+,-,@ would run as a formula in Excel, so text cells get a quote mark first.
    const cell = (x: unknown) => { let t = String(x ?? ''); if (typeof x === 'string' && /^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
    res.type('text/csv').attachment(`TextileOne ${s.t.replace(/[^\w ]/g, '')}.csv`).send('\ufeff' + [s.cols.map((c) => c.l), ...d.rows.map((r) => r.v)].map((r) => r.map(cell).join(',')).join('\r\n'));
  }
  @Post('lists/:id') create(@Me() u: User, @Param('id') id: string, @Body() b: unknown) { const s = screen(u, id); need(u, s.perm); const d = parse(Values, b); return tx((c) => createRow(c, u, s, d.values, d.bomNo)); }
  @Patch('lists/:id/:row') async update(@Me() u: User, @Param('id') id: string, @Param('row') row: string, @Body() b: unknown) {
    const s = screen(u, id); need(u, s.perm); const rid = parse(z.coerce.number().int(), row), d = parse(Values, b), last = s.cols.length - 1;
    return tx(async (c) => {
      if (isMaster(s)) {
        const val = s.keys.map((_, i) => clean(s.cols[i + 1], d.values[i + 1])); if (!val[0]) throw new BadRequestException(`${s.cols[1].l} is required`);
        const upd: Record<string, unknown> = {}; s.keys.forEach((k, i) => { if (val[i] !== null) upd[k] = val[i]; });
        const r = await one<any>(TABLES[s.table], { id: rid }, c);
        if (!r) throw new NotFoundException('Record not found');
        await set(TABLES[s.table], { id: rid }, upd, c); await audit(c, u.id, `${s.t}: edited`, r.code, String(val[0])); return { no: r.code };
      }
      if (!s.prefix) throw new BadRequestException('This record cannot be edited');
      const data: Record<string, unknown> = {}; s.cols.forEach((col, i) => { if (i > 0 && i < last && col.f !== 'bom') { const x = clean(col, d.values[i]); if (x !== null) data[i] = x; } });
      const bid = s.bom ? await bomId(c, d.bomNo) : null, r = await one<any>(RecordDoc, { id: rid, screen: s.id }, c);
      if (!r) throw new NotFoundException('Record not found');
      await set(RecordDoc, { id: rid }, { data, bom_id: bid, updated_at: new Date() }, c); await audit(c, u.id, `${s.t}: edited`, r.doc_no); return { no: r.doc_no };
    });
  }
  @Post('lists/:id/status') async status(@Me() u: User, @Param('id') id: string, @Body() b: unknown) {
    const s = screen(u, id); need(u, s.perm); const d = parse(z.object({ ids: z.array(z.number().int()).min(1).max(500), to: z.string() }), b);
    if (!s.acts.some((a) => a.to === d.to)) throw new BadRequestException('That status is not allowed here');
    return tx(async (c) => {
      const m = isMaster(s) ? TABLES[s.table] : RecordDoc, f = isMaster(s) ? { id: { $in: d.ids } } : { id: { $in: d.ids }, screen: s.id };
      const r = (await find<any>(m, f, { c })).map((x) => ({ no: x.code ?? x.doc_no }));
      await setMany(m, f, isMaster(s) ? { status: d.to } : { status: d.to, updated_at: new Date() }, c);
      for (const x of r) await audit(c, u.id, `${s.t}: ${d.to}`, x.no); return { updated: r.length };
    });
  }
  /** Screen catalogue and form choices for the web app. */
  @Get('meta') async meta(@Me() u: User) {
    const pick = (a: any[], ...k: string[]) => a.map((x) => Object.fromEntries(k.map((f) => [f, x[f] ?? null]))), by = (a: any[], f: string, desc = false) => a.sort((x, y) => (desc ? -1 : 1) * String(x[f]).localeCompare(String(y[f])));
    const [parties, mats, quals, shades, machs] = await Promise.all([find<any>(Party, { status: 'Active' }), find<any>(Material, { status: 'Active' }), find<any>(Quality, { status: 'Active' }), find<any>(Shade, { status: 'Active' }), find<any>(Machine, {})]);
    const customer = pick(by(parties.filter((p) => p.kind === 'Customer'), 'name'), 'id', 'name', 'terms_days'), vendor = pick(by(parties.filter((p) => p.kind !== 'Customer'), 'name'), 'id', 'name');
    const material = pick(mats.sort((x, y) => y.category.localeCompare(x.category) || x.name.localeCompare(y.name)), 'id', 'name', 'category', 'uom', 'std_rate'), quality = pick(by(quals, 'name'), 'id', 'name', 'route', 'gsm', 'width_in', 'epi', 'ppi'), shade = pick(by(shades, 'name'), 'id', 'name', 'hex');
    const machine = by(machs, 'code').map((m) => ({ id: m.id, code: m.code, name: m.code, type: m.type, department: m.department }));
    return { options: { customer, vendor, material, quality, shade, machine, loom: machine.filter((m) => ['Weaving', 'Knitting'].includes(m.department)), jet: machine.filter((m) => m.department === 'Dyeing') },
      screens: Object.fromEntries([...SCREENS.values()].filter((s) => !s.read || can(u, s.read)).map((s) => [s.id, { id: s.id, t: s.t, d: s.d, nw: s.nw, perm: s.perm, acts: s.acts, statuses: s.statuses, cols: s.cols, bom: s.bom, link: s.link, master: isMaster(s) }])) };
  }
}
