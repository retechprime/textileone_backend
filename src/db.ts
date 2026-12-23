import * as dns from 'dns';
import mongoose, { ClientSession, Model, Schema } from 'mongoose';

/** Every function that touches the database takes `c`: the open transaction, or undefined when none is used. */
export type Q = ClientSession | undefined;
const E = process.env;

/* ---------- dates: all calendar dates are IST text such as 2026-12-23, as in the SQL version ---------- */
const IST_MS = 5.5 * 36e5;
export const istDay = (d: Date | string | number = Date.now(), plusDays = 0) => new Date(new Date(d).getTime() + IST_MS + plusDays * 864e5).toISOString().slice(0, 10);
export const today = () => istDay();
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);

/* ---------- schemas ---------- */
const N = (o: any = {}) => ({ type: Number, ...o }), T = (o: any = {}) => ({ type: String, ...o }), B = (o: any = {}) => ({ type: Boolean, ...o }), D = (o: any = {}) => ({ type: Date, ...o });
const pos = { validate: { validator: (v: number) => v > 0, message: 'must be above zero' } };
const ID = { type: Number, required: true, unique: true };
const now = { type: Date, default: Date.now };
const ref = (o: any = {}) => ({ type: Number, ...o });
const MODELS: Record<string, Model<any>> = {};
/** Auto numbers, like the DEFAULT next_no() columns of the SQL version: model -> [field, prefix, width]. */
const AUTO: Record<string, [string, string, number]> = {};
function def(name: string, fields: Record<string, any>, auto?: [string, string, number], indexes: [any, any?][] = []) {
  const s = new Schema({ id: ID, ...fields }, { versionKey: false, collection: name, minimize: false, id: false });
  for (const [k, o] of indexes) s.index(k, o);
  if (auto) AUTO[name] = auto;
  return (MODELS[name] = mongoose.model(name, s));
}
const status = (list: string[], dflt: string) => T({ enum: list, default: dflt, required: true });

export const AppUser = def('app_user', { username: T({ required: true, unique: true }), name: T({ required: true }), role: T({ required: true }), password_hash: T(), active: B({ default: true }), must_change: B({ default: true }), failed: N({ default: 0 }), locked_until: D(), last_login: D(), created_at: now });
export const Session = def('session', { token_hash: T({ required: true, unique: true }), user_id: ref({ required: true }), expires_at: D({ required: true }) }, undefined, [[{ expires_at: 1 }, { expireAfterSeconds: 0 }]]);
export const Counter = mongoose.model('doc_counter', new Schema({ key: { type: String, unique: true }, last: Number }, { versionKey: false, collection: 'doc_counter', id: false }));

// masters
export const Party = def('party', { code: T({ required: true, unique: true }), kind: T({ enum: ['Customer', 'Vendor', 'Processor'], required: true }), name: T({ required: true, unique: true }), city: T(), country: T({ default: 'India' }), gstin: T(), terms_days: N({ min: 0, default: 30, required: true }), credit_limit: N({ min: 0, default: 0, required: true }), status: T({ default: 'Active' }) }, ['code', 'P', 4]);
export const Material = def('material', { code: T({ required: true, unique: true }), name: T({ required: true, unique: true }), category: T({ required: true }), uom: T({ default: 'kg', required: true }), std_rate: N({ min: 0, default: 0, required: true }), reorder_level: N({ default: 0 }), status: T({ default: 'Active' }) }, ['code', 'M', 4]);
export const Quality = def('quality', { code: T({ required: true, unique: true }), name: T({ required: true, unique: true }), route: T({ enum: ['Woven', 'Knit'], default: 'Woven', required: true }), epi: N(), ppi: N(), width_in: N({ default: 58, required: true, ...pos }), gsm: N({ required: true, ...pos }), weave: T(), status: T({ default: 'Active' }) }, ['code', 'Q', 4]);
export const Shade = def('shade', { code: T({ required: true, unique: true }), name: T({ required: true, unique: true }), hex: T({ required: true, match: /^#[0-9A-Fa-f]{6}$/ }), family: T(), status: T({ default: 'Active' }) }, ['code', 'SH', 4]);
export const Machine = def('machine', { code: T({ required: true, unique: true }), type: { type: String, required: true }, department: T({ required: true }), capacity: T(), state: T({ default: 'Idle', required: true }), reason: T(), state_at: now });

// commercial
export const SalesOrder = def('sales_order', { so_no: T({ required: true, unique: true }), customer_id: ref({ required: true }), buyer_po: T(), quality_id: ref({ required: true }), shade_id: ref({ required: true }), qty_m: N({ required: true, ...pos }), rate: N({ required: true, ...pos }), order_date: T({ default: today }), delivery_date: T({ required: true }), merchandiser: T(), status: T({ default: 'Open', required: true }), created_by: ref(), created_at: now }, ['so_no', 'SO', 5]);

// bill of materials: one number per sales order, many versions
export const Bom = def('bom', { bom_no: T({ required: true, unique: true }), so_id: ref({ required: true, unique: true }), status: status(['Draft', 'Pending approval', 'Approved', 'In production', 'Closed'], 'Draft'), created_by: ref(), created_at: now, closed_at: D() }, ['bom_no', 'BOM', 5]);
export const BomVersion = def('bom_version', { bom_id: ref({ required: true }), version: N({ required: true }), status: status(['Draft', 'Pending approval', 'Approved', 'Superseded'], 'Draft'), reason: T(), created_by: ref(), created_at: now, approved_by: ref(), approved_at: D() }, undefined, [
  [{ bom_id: 1, version: 1 }, { unique: true }],
  [{ bom_id: 1 }, { unique: true, partialFilterExpression: { status: 'Approved' }, name: 'one_approved_version' }],
  [{ bom_id: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['Draft', 'Pending approval'] } }, name: 'one_open_version' }]]);
export const BomLine = def('bom_line', { version_id: ref({ required: true }), line_no: N({ required: true }), material_id: ref({ required: true }), stage: T({ required: true }), qty_per_m: N({ required: true, ...pos }), wastage_pct: N({ default: 0, min: 0, max: 100, required: true }), std_rate: N({ required: true }) }, undefined, [[{ version_id: 1, material_id: 1 }, { unique: true }]]);
export const BomEvent = def('bom_event', { bom_id: ref({ required: true }), at: now, stage: T({ required: true }), event: T({ required: true }), ref_no: T(), qty: N(), uom: T(), detail: T(), user_id: ref() }, undefined, [[{ bom_id: 1, at: 1 }]]);

// supply chain
export const PurchaseOrder = def('purchase_order', { po_no: T({ required: true, unique: true }), bom_id: ref(), vendor_id: ref({ required: true }), material_id: ref({ required: true }), qty: N({ required: true, ...pos }), rate: N({ required: true, ...pos }), received: N({ default: 0 }), delivery_date: T({ required: true }), status: status(['Pending', 'Approved', 'Partial', 'Received', 'Rejected'], 'Pending'), created_by: ref(), approved_by: ref(), created_at: now }, ['po_no', 'PO', 5], [[{ bom_id: 1 }]]);
export const Lot = def('lot', { lot_no: T({ required: true, unique: true }), material_id: ref({ required: true }), bom_id: ref(), supplier_lot: T(), qty_in: N({ required: true, ...pos }), on_hand: N({ required: true, min: 0 }), rate: N({ required: true }), location: T({ default: 'Main store' }), created_at: now }, ['lot_no', 'LOT', 5], [[{ material_id: 1 }]]);
export const Grn = def('grn', { grn_no: T({ required: true, unique: true }), po_id: ref({ required: true }), bom_id: ref(), lot_id: ref(), qty: N({ required: true, ...pos }), rejected: N({ default: 0, min: 0 }), note: T(), created_by: ref(), created_at: now }, ['grn_no', 'GRN', 5]);
export const MaterialIssue = def('material_issue', { issue_no: T({ required: true, unique: true }), bom_id: ref({ required: true }), lot_id: ref({ required: true }), qty: N({ required: true, ...pos }), created_by: ref(), created_at: now }, ['issue_no', 'MI', 5], [[{ bom_id: 1 }]]);

// production
export const Beam = def('beam', { beam_no: T({ required: true, unique: true }), bom_id: ref({ required: true }), ends: N(), length_m: N({ required: true, ...pos }), size_recipe: T(), created_by: ref(), created_at: now }, ['beam_no', 'WB', 5]);
export const DyeBatch = def('dye_batch', { batch_no: T({ required: true, unique: true }), bom_id: ref({ required: true }), machine: T({ required: true }), recipe: T(), load_kg: N({ required: true }), delta_e: N(), reprocess_count: N({ default: 0 }), status: status(['Dyeing', 'Re-process', 'Passed'], 'Dyeing'), created_by: ref(), created_at: now, passed_at: D() }, ['batch_no', 'DB', 5]);
export const GreigeRoll = def('greige_roll', { roll_no: T({ required: true, unique: true }), bom_id: ref({ required: true }), beam_id: ref(), machine: T({ required: true }), operator: T(), shift: T(), length_m: N({ required: true, ...pos }), weight_kg: N({ required: true, ...pos }), dye_batch_id: ref(), created_by: ref(), created_at: now }, ['roll_no', 'GR', 5], [[{ bom_id: 1 }]]);
export const PackingList = def('packing_list', { pl_no: T({ required: true, unique: true }), bom_id: ref({ required: true }), status: status(['Packed', 'Dispatched'], 'Packed'), vehicle: T(), eway_bill: T(), dispatched_at: D(), created_by: ref(), created_at: now }, ['pl_no', 'PL', 5]);
export const FinishedRoll = def('finished_roll', { roll_no: T({ required: true, unique: true }), bom_id: ref({ required: true }), greige_roll_id: ref({ required: true, unique: true }), machine: T(), length_m: N({ required: true, ...pos }), width_in: N({ required: true, ...pos }), points: N(), points_100: N(), grade: T({ enum: ['A', 'B', 'Reject'] }), status: status(['Pending QC', 'In Stock', 'On Hold', 'Rejected', 'Packed', 'Dispatched'], 'Pending QC'), packing_id: ref(), inspector: T(), inspected_at: D(), created_by: ref(), created_at: now }, ['roll_no', 'FR', 5], [[{ bom_id: 1 }]]);
export const RollDefect = def('roll_defect', { roll_id: ref({ required: true }), at_m: N({ required: true }), defect: T({ required: true }), points: N({ required: true, min: 1, max: 4 }) });
export const Invoice = def('invoice', { inv_no: T({ required: true, unique: true }), bom_id: ref({ required: true }), packing_id: ref({ required: true, unique: true }), metres: N({ required: true }), taxable: N({ required: true }), gst_pct: N({ required: true }), gst: N({ required: true }), irn: T(), due_date: T({ required: true }), paid: N({ default: 0 }), status: status(['Due', 'Partial', 'Paid'], 'Due'), created_at: now }, ['inv_no', 'INV', 5]);

// configurable registers (all other modules); each row can carry a BOM number too
export const RecordDoc = def('record', { screen: T({ required: true }), doc_no: T({ required: true, unique: true }), bom_id: ref(), status: T({ required: true }), data: { type: Schema.Types.Mixed, required: true }, created_by: ref(), created_at: now, updated_at: now }, undefined, [[{ screen: 1, id: -1 }], [{ bom_id: 1 }]]);
export const AuditLog = def('audit_log', { at: now, user_id: ref(), action: T({ required: true }), ref: T(), detail: T() });

export const MODEL_LIST = Object.values(MODELS);
export const TABLES: Record<string, Model<any>> = { party: Party, material: Material, quality: Quality, shade: Shade };

/* ---------- connection and transactions ---------- */
let useTx = false;
export async function connect() {
  // Some networks refuse the SRV lookup behind mongodb+srv://. DNS_SERVERS=8.8.8.8,1.1.1.1 makes Node ask those servers instead.
  if (E.DNS_SERVERS) dns.setServers(E.DNS_SERVERS.split(',').map((x) => x.trim()));
  const uri = E.MONGODB_URI || `mongodb://${E.DB_HOST || 'localhost'}:${E.DB_PORT || 27017}/${E.DB_NAME || 'textileone'}`;
  await mongoose.connect(uri, { dbName: E.MONGODB_DB || undefined, serverSelectionTimeoutMS: 15000 });
  const h: any = await mongoose.connection.db!.admin().command({ hello: 1 });
  useTx = E.MONGO_TRANSACTIONS === 'false' ? false : !!(h.setName || h.msg === 'isdbgrid');
  if (!useTx) console.warn('MongoDB is not a replica set, so transactions are off. Use Atlas or a replica set for real mill data.');
  for (const m of MODEL_LIST) { await m.createCollection().catch(() => {}); }
  await Counter.createCollection().catch(() => {});
  for (const m of [...MODEL_LIST, Counter]) await m.init();
}
export const disconnect = () => mongoose.disconnect();
export const ping = async () => { await mongoose.connection.db!.admin().ping(); };
export async function wipe() { for (const m of [...MODEL_LIST, Counter]) await m.deleteMany({}); }

let queue: Promise<unknown> = Promise.resolve();
/** Runs fn as one all-or-nothing unit. Writes are taken one at a time, which replaces the row locks of the SQL version. */
export function tx<T>(fn: (c: Q) => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    if (!useTx) return fn(undefined);
    const s = await mongoose.startSession();
    try { let r!: T; await s.withTransaction(async () => { r = await fn(s); }); return r; } finally { await s.endSession(); }
  };
  const p = queue.then(run); queue = p.catch(() => {}); return p;
}

/* ---------- small query helpers ---------- */
const O = (c: Q, o: any = {}) => ({ session: c, ...o });
export const find = async <T = any>(m: Model<any>, filter: any = {}, o: { c?: Q; sort?: any; limit?: number } = {}): Promise<T[]> =>
  (await m.find(filter, { _id: 0 }, O(o.c, { sort: o.sort, limit: o.limit })).lean()) as T[];
export const one = async <T = any>(m: Model<any>, filter: any, c?: Q): Promise<T | undefined> => ((await m.findOne(filter, { _id: 0 }, O(c)).lean()) as T) ?? undefined;
export const byIds = async <T extends { id: number }>(m: Model<any>, ids: (number | null | undefined)[], c?: Q) => {
  const u = [...new Set(ids.filter((x): x is number => x != null))];
  return new Map((u.length ? await find<T>(m, { id: { $in: u } }, { c }) : []).map((x) => [x.id, x]));
};
export const group = <T>(a: T[], k: (x: T) => any) => { const g = new Map<any, T[]>(); for (const x of a) { const key = k(x); (g.get(key) || g.set(key, []).get(key)!).push(x); } return g; };
export const sum = (a: any[], f: (x: any) => number) => a.reduce((t, x) => t + (f(x) || 0), 0);
export const set = async (m: Model<any>, filter: any, $set: any, c?: Q) => (await m.updateOne(filter, { $set }, O(c, { runValidators: true }))).matchedCount;
export const setMany = async (m: Model<any>, filter: any, $set: any, c?: Q) => (await m.updateMany(filter, { $set }, O(c, { runValidators: true }))).matchedCount;

async function nextSeq(key: string, c?: Q) {
  const r = await Counter.findOneAndUpdate({ key }, { $inc: { last: 1 } }, O(c, { upsert: true, new: true, setDefaultsOnInsert: true })).lean();
  return (r as any).last as number;
}
/** BOM-26-00001 style numbers, restarting each year (IST), like next_no() in SQL. */
export async function nextNo(prefix: string, width = 5, c?: Q) {
  const y = istDay().slice(2, 4), n = await nextSeq(`no:${prefix}:${y}`, c);
  return `${prefix}-${y}-${String(n).padStart(Math.max(width, String(n).length), '0')}`;
}
/** Adds a row: gives it the next id and, for numbered documents, the next number. Returns the stored row. */
export async function insert<T = any>(m: Model<any>, data: Record<string, any>, c?: Q): Promise<T> {
  const doc: Record<string, any> = { ...data };
  for (const k of Object.keys(doc)) if (doc[k] === undefined) delete doc[k];
  const a = AUTO[m.collection.name];
  if (a && doc[a[0]] == null) doc[a[0]] = await nextNo(a[1], a[2], c);
  doc.id = await nextSeq('id:' + m.collection.name, c);
  const [r] = await m.create([doc], O(c));
  const o: any = r.toObject(); delete o._id; return o as T;
}
export const audit = (c: Q, uid: number | null, action: string, ref = '', detail = '') => insert(AuditLog, { user_id: uid, action, ref, detail }, c);
