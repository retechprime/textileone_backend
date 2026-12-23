// Full journey of one BOM number over HTTP against a real PostgreSQL database.
// Starts a throw-away in-memory MongoDB replica set. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
const PORT = 8099, B = `http://localhost:${PORT}/api`; let srv, mongo;
const login = async (u, p = 'textile-demo') => { let ck = ''; const f = async (m, path, b, h = { 'x-textileone': '1' }) => { const r = await fetch(B + path, { method: m, headers: { ...(b ? { 'content-type': 'application/json' } : {}), cookie: ck, ...h }, body: b ? JSON.stringify(b) : undefined }); const c = r.headers.get('set-cookie'); if (c) ck = c.split(';')[0]; const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j }; }; f.res = await f('POST', '/auth/login', { username: u, password: p }); return f; };
const ok = (r) => { assert.ok(r.s < 300, `${r.s} ${JSON.stringify(r.j)}`); return r.j; };
const no = (r, s, m) => { assert.equal(r.s, s, JSON.stringify(r.j)); if (m) assert.match(r.j.message, m); };
let head, mer, ppc, store, prod, dye, qc, acc;
before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  srv = spawn('node', ['dist/main.js'], { env: { ...process.env, MONGODB_URI: mongo.getUri(), MONGODB_DB: 'textileone_test', PORT, ADMIN_USERNAME: 'head', ADMIN_PASSWORD: 'textile-demo', ADMIN_MUST_CHANGE: 'false', SEED_DEMO: 'true', DEMO_PASSWORD: 'textile-demo' }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(B + '/health')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
  [head, mer, ppc, store, prod, dye, qc, acc] = await Promise.all(['head', 'arjun.mehta', 'kavya.iyer', 'ravi.kumar', 'murugan.k', 'lakshmi.v', 'selvi.r', 'anitha.s'].map((u) => login(u)));
});
after(async () => { srv.kill(); await mongo.stop(); });

test('sign-in is protected', async () => {
  no((await login('head', 'wrong')).res, 401); no(await (await login('nobody', 'x')).call(null, 'GET', '/overview'), 401);
  no(await head('POST', '/orders', {}, {}), 403, /header/);
  no(await store('GET', '/users'), 403); no(await store('GET', '/lists/finance-gl'), 403); ok(await acc('GET', '/lists/finance-gl'));
  no(await store('GET', '/analytics'), 403);
});
test('one BOM number from order to closed, with every gate enforced', async () => {
  const o = ok(await mer('GET', '/meta')).options, id = (k, n) => o[k].find((x) => x.name.startsWith(n)).id;
  const order = { customerId: id('customer', 'Coastline'), qualityId: id('quality', '30s Twill'), shadeId: id('shade', 'Navy'), qtyM: 1000, rate: 150, deliveryDate: '2027-03-01' };
  no(await store('POST', '/orders', order), 403); no(await mer('POST', '/orders', { ...order, qtyM: -5 }), 400); no(await mer('POST', '/orders', { ...order, qtyM: 9e6 }), 400, /Credit limit/);
  const so = ok(await mer('POST', '/orders', order)).so_no, bom = ok(await mer('POST', '/boms', { soNo: so })).bom_no; assert.match(bom, /^BOM-\d\d-\d{5}$/);
  no(await mer('POST', '/boms', { soNo: so }), 400, /already has/);
  const P = '/boms/' + bom, yarn = id('material', '30s CH'), dyeM = id('material', 'Reactive Navy');
  assert.ok(ok(await mer('GET', P)).draft.lines.length > 3, 'copies lines from the last BOM of the same quality');
  ok(await mer('PUT', P + '/lines', { lines: [{ materialId: yarn, stage: 'Yarn prep', qtyPerM: 0.25, wastagePct: 0 }, { materialId: dyeM, stage: 'Dyeing', qtyPerM: 0.01, wastagePct: 0 }] }));
  no(await ppc('POST', '/pos', { bomNo: bom, materialId: yarn, vendorId: id('vendor', 'Sri'), qty: 100, rate: 270, deliveryDate: '2027-01-10' }), 400, /no approved version/);
  ok(await mer('POST', P + '/submit', {})); no(await mer('POST', P + '/approve', {}), 403); ok(await head('POST', P + '/approve', {}));
  no(await mer('PUT', P + '/lines', { lines: [] }), 400, /Only a draft/);

  const big = ok(await ppc('POST', '/pos', { bomNo: bom, materialId: yarn, vendorId: id('vendor', 'Sri'), qty: 300, rate: 2000, deliveryDate: '2027-01-10' })); assert.equal(big.status, 'Pending');
  no(await store('POST', `/pos/${big.po_no}/receive`, { qty: 300 }), 400, /pending/); no(await ppc('POST', `/pos/${big.po_no}/decide`, { ok: true }), 403); ok(await head('POST', `/pos/${big.po_no}/decide`, { ok: true }));
  no(await store('POST', `/pos/${big.po_no}/receive`, { qty: 400 }), 400, /Over-receipt/);
  const grn = ok(await store('POST', `/pos/${big.po_no}/receive`, { qty: 300, rejected: 10, supplierLot: 'S-1' }));
  no(await ppc('POST', '/pos', { bomNo: bom, materialId: id('material', '60s Linen'), vendorId: id('vendor', 'Sri'), qty: 1, rate: 1, deliveryDate: '2027-01-10' }), 400, /not on/);
  const p2 = ok(await ppc('POST', '/pos', { bomNo: bom, materialId: dyeM, vendorId: id('vendor', 'Color'), qty: 12, rate: 640, deliveryDate: '2027-01-10' })); assert.equal(p2.status, 'Approved'); ok(await store('POST', `/pos/${p2.po_no}/receive`, { qty: 12 }));

  no(await prod('POST', P + '/beams', { lengthM: 1000 }), 400, /Issue yarn/); no(await store('POST', P + '/issue', { items: [{ materialId: yarn, qty: 290 }] }), 400, /Revise the BOM/);
  // two people issuing at once must not take more than allowed
  const both = await Promise.all([1, 2].map(() => store('POST', P + '/issue', { items: [{ materialId: yarn, qty: 200 }] }))); assert.deepEqual(both.map((r) => r.s).sort(), [201, 400]);
  ok(await store('POST', P + '/issue', { items: [{ materialId: yarn, qty: 50 }, { materialId: dyeM, qty: 10 }] }));
  const beam = ok(await prod('POST', P + '/beams', { lengthM: 1040 })).beam_no;
  no(await prod('POST', P + '/greige', { beamNo: 'WB-26-00001', machine: 'L-001', lengthM: 100, weightKg: 25 }), 400, /belongs to/);
  const g = []; for (const m of [520, 510]) g.push(ok(await prod('POST', P + '/greige', { beamNo: beam, machine: 'L-001', operator: 'Karthik P', lengthM: m, weightKg: m / 4 })).roll_no);
  no(await prod('POST', P + '/greige', { beamNo: beam, machine: 'L-001', lengthM: 100, weightKg: 25 }), 400, /left/);
  const batch = ok(await dye('POST', P + '/batches', { machine: 'JET-01', rolls: g })).batch_no; no(await dye('POST', P + '/batches', { machine: 'JET-01', rolls: g }), 400);
  const fin = { machine: 'STN-01', rolls: g.map((x) => ({ greigeNo: x, lengthM: 500, widthIn: 58 })) };
  no(await dye('POST', P + '/finish', fin), 400, /shade check/); assert.equal(ok(await dye('POST', `/batches/${batch}/shade`, { deltaE: 1.6 })).status, 'Re-process'); no(await dye('POST', P + '/finish', fin), 400);
  ok(await dye('POST', `/batches/${batch}/shade`, { deltaE: 0.5 })); const rolls = ok(await dye('POST', P + '/finish', fin)).rolls;
  no(await store('POST', P + '/packing', { rolls }), 400, /inspected/);
  const r1 = ok(await qc('POST', `/rolls/${rolls[0]}/inspect`, { defects: [{ at: 5, defect: 'Hole', points: 4 }, { at: 9, defect: 'Slub', points: 1 }] })); assert.equal(r1.grade, 'A'); assert.equal(r1.points100, Math.round((5 * 3600 / (58 * 500 * 1.0936133)) * 10) / 10);
  ok(await qc('POST', `/rolls/${rolls[1]}/inspect`, { defects: [] }));
  const pl = ok(await store('POST', P + '/packing', { rolls })).pl_no; no(await qc('POST', `/rolls/${rolls[0]}/inspect`, { defects: [] }), 400, /already packed/);
  const inv = ok(await store('POST', `/packing/${pl}/dispatch`, { vehicle: 'TN 39 AA 1', gstPct: 5 })).inv_no; no(await store('POST', `/packing/${pl}/dispatch`, { vehicle: 'TN 39 AA 1', gstPct: 5 }), 400, /already dispatched/);
  no(await acc('POST', `/invoices/${inv}/pay`, { amount: 157501 }), 400, /open/); ok(await acc('POST', `/invoices/${inv}/pay`, { amount: 157500 }));

  // register entries carry the number too, and a wrong number is refused
  const cols = ok(await qc('GET', '/meta')).screens['quality-lab'].cols, at = (l) => cols.findIndex((c) => c.l === l);
  no(await qc('POST', '/lists/quality-lab', { bomNo: 'BOM-26-99999', values: { [at('Lot or roll')]: rolls[0] } }), 400, /does not exist/);
  const lt = ok(await qc('POST', '/lists/quality-lab', { bomNo: bom, values: { [at('Lot or roll')]: rolls[0], [at('Test')]: 'GSM' } })).no;

  ok(await mer('POST', P + '/revise', { note: 'Buyer asked for softer hand' })); ok(await mer('POST', P + '/submit', {})); ok(await head('POST', P + '/approve', {}));
  const t = ok(await mer('GET', P)); assert.equal(t.bom.version, 2); assert.equal(t.versions.find((v) => v.version === 1).status, 'Superseded');
  assert.ok(t.stages.every((s) => s.state === 'done'), t.stages.map((s) => s.name + s.pct).join()); assert.equal(t.linked[0].doc_no, lt); assert.equal(t.invoices[0].taxable, 150000); assert.equal(t.cost.actual, 250 * 2000 + 10 * 640);
  // every kind of document leads back to the same BOM number
  for (const x of [so, big.po_no, grn.grn_no, grn.lot_no, beam, g[0], batch, rolls[0], pl, inv, lt]) assert.equal(ok(await mer('GET', '/trace?ref=' + x)).bom.bom_no, bom, x);
  const tr = ok(await mer('GET', '/trace?ref=' + rolls[0])); assert.deepEqual(tr.chain.map((c) => c.ref), [pl, '4-point', rolls[0], batch, g[0], beam]); assert.ok(tr.lots.some((l) => l.supplier_lot === 'S-1' && l.vendor.startsWith('Sri')));
  ok(await head('POST', P + '/close', {})); no(await prod('POST', P + '/beams', { lengthM: 10 }), 400, /closed/);
  assert.equal(ok(await mer('GET', '/trace?ref=' + grn.lot_no)).bom.bom_no, bom, 'traceable after closing');
});
test('new users must change their one-time password', async () => {
  const c = ok(await head('POST', '/users', { username: 'new.user', name: 'New User', role: 'QC Inspector' })), u = await login('new.user', c.password);
  no(await u('GET', '/overview'), 403, /Change your password/); ok(await u('POST', '/auth/password', { current: c.password, next: 'my-own-secret-1' })); ok(await u('GET', '/overview'));
  const me = ok(await head('GET', '/users')).find((x) => x.username === 'new.user'); ok(await head('PATCH', '/users/' + me.id, { active: false })); no(await u('GET', '/overview'), 401);
  const l = []; for (let i = 0; i < 6; i++) l.push((await login('selvi.r', 'bad')).res); assert.match(l[5].j.message, /locked/);
});
test('every screen lists, searches, sorts and exports', async () => {
  const s = ok(await head('GET', '/meta')).screens;
  for (const [k, v] of Object.entries(s)) for (const q of ['', '?q=a%25_', `?sort=${v.cols.length - 1}&dir=desc`, '/csv']) ok(await head('GET', `/lists/${k}${q}`));
});
