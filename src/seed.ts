import { User, hash } from './auth';
import * as B from './bom';
import { AppUser, Bom, FinishedRoll, GreigeRoll, Machine, Material, Party, Q, Quality, SalesOrder, Shade, audit, find, insert, one, set, wipe } from './db';
import { createRow } from './registers';
import { SCREENS } from './screens';

const E = process.env;
/** First start only: creates the administrator, and sample data when SEED_DEMO=true. */
export async function seed() {
  if (await one(AppUser, {})) return;
  const pw = E.ADMIN_PASSWORD; if (!pw || pw.length < 10) throw new Error('Set ADMIN_PASSWORD (10 characters or more) for the first start');
  const name = E.ADMIN_NAME || 'Plant Head', un = (E.ADMIN_USERNAME || 'admin').toLowerCase();
  // The sample data is loaded without one big transaction (it would be too long for Atlas). If it fails, everything is removed so the next start begins clean.
  try {
    const u = await insert<User>(AppUser, { username: un, name, role: 'Plant Head', password_hash: await hash(pw), must_change: E.ADMIN_MUST_CHANGE !== 'false' });
    await audit(undefined, u.id, 'System set up', un);
    if (E.SEED_DEMO === 'true') { await demo(undefined, u); console.log('Sample data loaded'); }
  } catch (e) { await wipe(); throw e; }
}
const CUST: [string, string, string, number][] = [['Coastline Apparel Pvt Ltd', 'Mumbai', 'India', 45], ['Nordhem Home Textiles AB', 'Stockholm', 'Sweden', 60], ['Kaveri Garments', 'Tiruppur', 'India', 30], ['Bluewave Denim Co', 'New York', 'USA', 45], ['Maison Lumière SARL', 'Paris', 'France', 60], ['Sunrise Knit Fashions', 'Tiruppur', 'India', 30], ['Heritage Linen Co', 'London', 'UK', 45], ['Velvet Route GmbH', 'Hamburg', 'Germany', 45]];
const VEND = ['Sri Lakshmi Spinning Mills', 'Kongu Yarn Traders', 'ColorTex Dyestuff', 'Deccan Chemicals', 'Shakti Sizing Agents', 'Raj Packaging'];
const MAT: [string, string, string, number, number][] = [['40s Combed Compact', 'Yarn', 'kg', 305, 2000], ['30s CH Cotton', 'Yarn', 'kg', 268, 2000], ['20s OE Cotton', 'Yarn', 'kg', 214, 1500], ['2/40s Combed', 'Yarn', 'kg', 342, 1000], ['60s Linen', 'Yarn', 'kg', 690, 500], ['Reactive Navy HF-GN', 'Dye', 'kg', 640, 50], ['Reactive Red ME4BL', 'Dye', 'kg', 580, 50], ['Reactive Yellow ME4GL', 'Dye', 'kg', 560, 50], ['Glauber Salt', 'Chemical', 'kg', 14, 1000], ['Soda Ash', 'Chemical', 'kg', 38, 500], ['Silicone Softener', 'Chemical', 'kg', 165, 200], ['PVA-Starch size mix', 'Sizing', 'kg', 92, 300], ['Roll tube and polywrap', 'Packing', 'pcs', 34, 500]];
const QUAL: [string, string, number | null, number | null, number, number, string][] = [['40s Poplin 133×72', 'Woven', 133, 72, 58, 122, 'Plain'], ['30s Twill 108×58', 'Woven', 108, 58, 58, 152, 'Twill'], ['Denim 10 oz 3/1 RHT', 'Woven', 72, 48, 60, 339, 'Twill'], ['Linen Blend 60×60', 'Woven', 60, 60, 58, 168, 'Plain'], ['Oxford 40×2/20', 'Woven', 96, 52, 58, 140, 'Oxford'], ['Pique 220 GSM', 'Knit', null, null, 68, 220, 'Pique'], ['Single Jersey 160 GSM', 'Knit', null, null, 68, 160, 'Jersey']];
const SHADES: [string, string, string][] = [['Navy N-114', '#1F2A44', 'Blues'], ['Optic White W-01', '#F2F2EE', 'Neutrals'], ['Olive OL-22', '#6B6B3A', 'Greens'], ['Coral CR-08', '#F2785C', 'Reds'], ['Charcoal CH-31', '#3B3B3B', 'Neutrals'], ['Sky Blue SB-17', '#8EC5E8', 'Blues'], ['Mustard MU-05', '#D9A520', 'Yellows'], ['Maroon MR-12', '#6E1E2A', 'Reds'], ['Sage SG-09', '#9BAE8E', 'Greens']];
const STAFF: [string, string, string][] = [['arjun.mehta', 'Arjun Mehta', 'Merchandiser'], ['kavya.iyer', 'Kavya Iyer', 'PPC Planner'], ['ravi.kumar', 'Ravi Kumar', 'Store Keeper'], ['murugan.k', 'Murugan K', 'Production Supervisor'], ['lakshmi.v', 'Lakshmi V', 'Dye House Master'], ['selvi.r', 'Selvi R', 'QC Inspector'], ['anitha.s', 'Anitha S', 'Accounts']];

/** Sample mill. Orders run through the same functions the screens use, so every number obeys the same rules. */
async function demo(c: Q, u: User) {
  let a = 7; const r = () => { a = (a * 16807) % 2147483647; return a / 2147483647; }, pick = <T>(x: T[]) => x[Math.floor(r() * x.length)];
  const day = (n: number) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10), rd = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
  const h = E.DEMO_PASSWORD ? await hash(E.DEMO_PASSWORD) : null, staff: Record<string, User> = {};
  for (const [n, name, role] of STAFF) staff[role] = await insert<User>(AppUser, { username: n, name, role, password_hash: h, must_change: !!h ? false : true, active: !!h }, c);
  const id: Record<string, number> = {}, add = async (n: string, m: any, d: Record<string, any>) => { id[n] = (await insert<any>(m, d, c)).id; };
  for (const [n, ct, co, t] of CUST) await add(n, Party, { kind: 'Customer', name: n, city: ct, country: co, terms_days: t, credit_limit: 3e7 });
  for (const n of VEND) await add(n, Party, { kind: 'Vendor', name: n, city: pick(['Coimbatore', 'Tiruppur', 'Erode', 'Ahmedabad']), terms_days: 30 });
  await add('Noyyal Processors', Party, { kind: 'Processor', name: 'Noyyal Processors', city: 'Tiruppur' });
  for (const [name, category, uom, std_rate, reorder_level] of MAT) await add(name, Material, { name, category, uom, std_rate, reorder_level });
  for (const [name, route, epi, ppi, width_in, gsm, weave] of QUAL) await add(name, Quality, { name, route, epi, ppi, width_in, gsm, weave });
  for (const [name, hex, family] of SHADES) await add(name, Shade, { name, hex, family });
  const mach = async (n: number, f: (i: number) => string, type: string, dep: string, cap: string) => { for (let i = 1; i <= n; i++) await insert(Machine, { code: f(i), type, department: dep, capacity: cap, state: dep === 'Weaving' && i === 17 ? 'Breakdown' : r() < 0.8 ? 'Running' : 'Idle', reason: dep === 'Weaving' && i === 17 ? 'Main motor trip' : null }, c); };
  await mach(24, (i) => 'L-' + String(i).padStart(3, '0'), 'Air-jet loom 190 cm', 'Weaving', '850 rpm'); await mach(6, (i) => 'KN-0' + i, 'Circular knitting 34 in', 'Knitting', '28 rpm'); await mach(6, (i) => 'JET-0' + i, 'Jet dyeing', 'Dyeing', '600 kg'); await mach(2, (i) => 'STN-0' + i, 'Stenter 8 chamber', 'Finishing', '60 m/min');

  // [customer, quality, yarn, shade, metres, rate, delivery in days, how far it has gone 0-11, order age in days]
  const O: [string, string, string, string, number, number, number, number, number][] = [
    ['Maison Lumière SARL', '30s Twill 108×58', '30s CH Cotton', 'Olive OL-22', 3000, 148, -3, 11, 40], ['Coastline Apparel Pvt Ltd', '40s Poplin 133×72', '40s Combed Compact', 'Navy N-114', 5000, 132, 12, 10, 34], ['Velvet Route GmbH', 'Oxford 40×2/20', '2/40s Combed', 'Maroon MR-12', 4000, 158, 9, 9, 30],
    ['Sunrise Knit Fashions', 'Pique 220 GSM', '2/40s Combed', 'Sky Blue SB-17', 3600, 176, 16, 7, 24], ['Bluewave Denim Co', 'Denim 10 oz 3/1 RHT', '20s OE Cotton', 'Charcoal CH-31', 6000, 205, 24, 6, 20], ['Nordhem Home Textiles AB', 'Linen Blend 60×60', '60s Linen', 'Sage SG-09', 2400, 268, 30, 4, 14],
    ['Kaveri Garments', 'Single Jersey 160 GSM', '30s CH Cotton', 'Coral CR-08', 14000, 118, 33, 3, 10], ['Coastline Apparel Pvt Ltd', '40s Poplin 133×72', '40s Combed Compact', 'Optic White W-01', 8000, 128, 45, 2, 6], ['Heritage Linen Co', '30s Twill 108×58', '30s CH Cotton', 'Mustard MU-05', 3500, 150, 50, 1, 3], ['Kaveri Garments', 'Single Jersey 160 GSM', '30s CH Cotton', 'Navy N-114', 2500, 116, 55, 0, 1]];
  const S = staff, boms: string[] = [];
  for (const [cu, q, yarn, sh, m, rate, due, lvl, age] of O) {
    const Q0 = QUAL.find((x) => x[0] === q)!, kgm = (Q0[5] * Q0[4] * 0.0254) / 1000, knit = Q0[1] === 'Knit', dye = pick(['Reactive Navy HF-GN', 'Reactive Red ME4BL', 'Reactive Yellow ME4GL']);
    const so = await B.createOrder(c, S.Merchandiser, { customerId: id[cu], qualityId: id[q], shadeId: id[sh], qtyM: m, rate, deliveryDate: day(due), buyerPo: 'BPO-' + Math.floor(1000 + r() * 9000), merchandiser: pick(['Arjun Mehta', 'Sneha Pillai', 'Rohit Nair']) });
    await set(SalesOrder, { so_no: so.so_no }, { order_date: day(-age), created_at: new Date(Date.now() - age * 864e5) }, c);
    if (lvl < 1) continue;
    const L = (n: string, stage: (typeof B.MAT_STAGES)[number], qtyPerM: number, wastagePct: number) => ({ materialId: id[n], stage, qtyPerM: rd(qtyPerM, 5), wastagePct });
    const lines = [L(yarn, 'Yarn prep', kgm, 6), ...(knit ? [] : [L('PVA-Starch size mix', 'Yarn prep', kgm * 0.055, 2)]), L(dye, 'Dyeing', kgm * 0.03, 3), L('Glauber Salt', 'Dyeing', kgm * 0.4, 2), L('Soda Ash', 'Dyeing', kgm * 0.12, 2), L('Silicone Softener', 'Finishing', kgm * 0.02, 2), L('Roll tube and polywrap', 'Packing', 1 / 90, 2)];
    const { bom_no: no } = await B.createBom(c, S['PPC Planner'], so.so_no, lines); boms.push(no);
    await B.submitBom(c, S['PPC Planner'], no); if (lvl < 2) continue;
    await B.decideBom(c, u, no, true, ''); if (lvl < 3) continue;
    const need = await B.materials(c, await B.getBom(c, no)), up = (n: number) => Math.ceil(n / 5) * 5;
    for (const x of need) {
      const cat = x.category, v = cat === 'Yarn' ? pick(VEND.slice(0, 2)) : cat === 'Sizing' ? VEND[4] : cat === 'Packing' ? VEND[5] : pick(VEND.slice(2, 4));
      const po = await B.createPo(c, S['Store Keeper'], { bomNo: no, materialId: x.material_id, vendorId: id[v], qty: up(x.required), rate: rd(x.std_rate * (0.96 + r() * 0.08), 2), deliveryDate: day(due - 30) });
      if (lvl > 3 && po.status === 'Pending') await B.decidePo(c, u, po.po_no, true);
      if (lvl > 3) await B.receive(c, S['Store Keeper'], po.po_no, { qty: up(x.required), rejected: 0, supplierLot: 'S' + Math.floor(10000 + r() * 89999), location: cat === 'Yarn' ? 'Yarn Store A' : 'Chemical Store' });
    }
    if (lvl < 5) continue;
    await B.issue(c, S['Store Keeper'], no, need.map((x) => ({ materialId: x.material_id, qty: x.required })));
    const part = lvl === 6 ? 0.5 : lvl === 7 ? 0.8 : 1, beams: string[] = [];
    if (!knit) for (const f of [0.52, 0.52]) beams.push((await B.addBeam(c, S['Production Supervisor'], no, { lengthM: rd(m * f), ends: Math.round((Q0[2]! * Q0[4]) / 10) * 10, sizeRecipe: 'PVA-Starch 9%' })).beam_no);
    const n = Math.round((m * part) / 500), len = (m * part * 1.02) / n, greige: string[] = [];
    for (let i = 0; i < n; i++) greige.push((await B.addGreige(c, S['Production Supervisor'], no, { beamNo: knit ? undefined : beams[(i + 0.5) * len < m * 0.52 ? 0 : 1], machine: knit ? 'KN-0' + (1 + (i % 6)) : 'L-' + String(1 + Math.floor(r() * 16)).padStart(3, '0'), operator: pick(['Karthik P', 'Prakash M', 'Divya N']), shift: pick(['A', 'B', 'C']), lengthM: rd(len), weightKg: rd(len * kgm) })).roll_no);
    if (lvl < 7) continue;
    for (let i = 0; i < greige.length; i += 4) { const b = await B.addBatch(c, S['Dye House Master'], no, { machine: 'JET-0' + (1 + ((i / 4) % 6)), recipe: 'RC v2', rolls: greige.slice(i, i + 4) }); await B.shadeCheck(c, S['Dye House Master'], b.batch_no, lvl === 7 && i + 4 >= greige.length ? 1.46 : rd(0.3 + r() * 0.7, 2)); }
    if (lvl < 9) continue;
    const { rolls: fin } = await B.finish(c, S['Dye House Master'], no, { machine: 'STN-01', rolls: greige.map((g) => ({ greigeNo: g, lengthM: rd(len * 0.98), widthIn: Q0[4] })) });
    for (const [i, f] of fin.entries()) { if (lvl === 9 && i > 4) break; await B.inspect(c, S['QC Inspector'], f, { hold: false, defects: Array.from({ length: 10 + Math.floor(r() * 30) }, () => ({ at: rd(r() * len * 0.97), defect: pick(['Slub', 'Thick place', 'Missing end', 'Stain', 'Knot']), points: 1 + Math.floor(r() * 3) })) }); }
    if (lvl < 10) continue;
    const bid = (await one<any>(Bom, { bom_no: no }, c))!.id, ok = async () => (await find<any>(FinishedRoll, { bom_id: bid, status: 'In Stock' }, { c, sort: { id: 1 } })).map((x) => x.roll_no as string), all = await ok();
    const pl = await B.pack(c, S['Store Keeper'], no, lvl === 11 ? all : all.slice(0, Math.ceil(all.length / 2))); await B.dispatch(c, S['Store Keeper'], pl.pl_no, { vehicle: 'TN 39 BX 4471', gstPct: 5 });
  }
  // spread sample production over the last two weeks so the charts have shape
  for (const g of await find<any>(GreigeRoll, {}, { c })) await set(GreigeRoll, { id: g.id }, { created_at: new Date(Date.now() - ((g.id * 7) % 13) * 864e5) }, c);
  // sample entries for the other registers
  for (const s of SCREENS.values()) {
    if (!s.prefix) continue;
    for (let i = 0; i < 6; i++) {
      const v: Record<string, unknown> = {};
      s.cols.forEach((k, j) => {
        const M0: Record<string, string[]> = { customer: CUST.map((x) => x[0]), vendor: VEND, material: MAT.map((x) => x[0]), quality: QUAL.map((x) => x[0]), shade: SHADES.map((x) => x[0]), machine: ['L-004', 'L-011', 'JET-02', 'STN-01'], loom: ['L-002', 'L-007', 'L-017', 'KN-03'], jet: ['JET-01', 'JET-04'] };
        const T: Record<string, string[]> = { Merchandiser: ['Arjun Mehta', 'Sneha Pillai'], Design: ['Coastal Check', 'Monsoon Stripe', 'Slate Twill', 'Ember Dobby'], Employee: ['Karthik P', 'Divya N', 'Prakash M', 'Meena D'], Problem: ['Main motor trip', 'Weft feeder fault', 'Pump seal leak'], Task: ['Lubrication', 'Belt inspection', 'Nozzle check'], Part: ['Heald frame', 'Weft sensor', 'Pump seal', 'Bearing 6205'], Issue: ['Shade variation roll to roll', 'Excess shrinkage', 'Oil stains'], From: ['Main store'], To: ['Yarn Store A', 'Unit 2 store'], Bank: ['Current account'], Period: ['Nov 2026', 'Oct 2026'], 'Size recipe': ['PVA-Starch 9%'], Version: ['v1', 'v2'], Condition: ['Value above ₹5 lakh', 'Always'], Approver: ['Plant Head'], Vehicle: ['TN 39 BX 4471'], 'Lot or roll': ['FR-26-00002', 'FR-26-00009'], 'Dye batch': ['DB-26-00001', 'DB-26-00003'], GRN: ['GRN-26-00001', 'GRN-26-00008'], PO: ['PO-26-00001', 'PO-26-00008'], Invoice: ['INV-26-00001'], 'Requested by': ['Kavya Iyer'], 'Issued by': ['Lakshmi V'], Owner: ['Selvi R'], Operator: ['Karthik P', 'Divya N'], Technician: ['Suresh B'], 'Logged by': ['Murugan K'], Spec: ['As per buyer'], Result: ['Within spec'], 'Debit account': ['Power and fuel', 'Freight'], 'Credit account': ['Bank'], Narration: ['Monthly bill'], Description: ['NEFT received', 'Electricity bill'], Quality: QUAL.map((x) => x[0]) };
        if (k.from) v[j] = pick(M0[k.from]); else if (k.opts) v[j] = pick(k.opts); else if (T[k.l]) v[j] = pick(T[k.l]); else if (k.f === 'd') v[j] = day(Math.round(r() * 20 - 8)); else if (k.f === 'm') v[j] = Math.round(20 + r() * 900) * 1000; else if (k.f === 'r') v[j] = rd(40 + r() * 150, 2); else if (k.f === 'p') v[j] = rd(2 + r() * 12); else if (k.f === 'b') v[j] = Math.round(70 + r() * 28); else if (k.f === 'n2') v[j] = rd(0.3 + r(), 2); else if (k.f === 'n1') v[j] = rd(1 + r() * 11); else if (k.f === 'n') v[j] = Math.round(2 + r() * 38) * (/\(m\)|Qty|Units|Metres|Cones/.test(k.l) ? 100 : 1);
      });
      await createRow(c, u, s, v, s.bom && r() < 0.8 ? pick(boms) : undefined, pick(s.statuses));
    }
  }
}
