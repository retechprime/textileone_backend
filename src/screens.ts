/** Screen catalogue: one line per register. Add a line here and the list, form, search, export and BOM link all work. */
export type Fmt = 't' | 'n' | 'n1' | 'n2' | 'm' | 'r' | 'p' | 'd' | 's' | 'b' | 'sw' | 'id' | 'bom';
export interface Col { l: string; f: Fmt; opts?: string[]; from?: string }
export interface Screen { id: string; t: string; d: string; prefix?: string; nw?: string; perm: string; read?: string; acts: { label: string; to: string }[]; statuses: string[]; cols: Col[]; bom: boolean; sql?: string; link?: string; order?: string }

const L: Record<string, string> = {
  MACH: 'Autoconer 1,Autoconer 2,Autoconer 3', SHIFT: 'A,B,C', DEPT: 'Weaving,Dyeing,Yarn,Finishing,Inspection,Maintenance,Packing', DOC: 'Purchase order,Price quote,Dispatch,Credit override,Re-process,BOM',
  CHEM: 'Reactive Navy HF-GN,Reactive Red ME4BL,Reactive Yellow ME4GL,Glauber Salt,Soda Ash,Sequestering Agent,Wetting Agent,Levelling Agent,Acetic Acid,Soaping Agent,Silicone Softener,Fixing Agent',
  TEST: 'GSM,Shrinkage (warp),Shrinkage (weft),Wash fastness,Rubbing fastness (wet),Tensile (warp),Tear,Pilling',
};
/** "Label:format" free entry · "Label=LIST" fixed choices · "Label@master" choices from a master */
const cols = (s: string): Col[] => s.split(';').map((x) => {
  const t = x.trim(); let m = /^(.*)@(\w+)$/.exec(t); if (m) return { l: m[1], f: m[2] === 'shade' ? 'sw' : 't', from: m[2] } as Col;
  m = /^(.*?)=(.*)$/.exec(t); if (m) return { l: m[1], f: 't', opts: (L[m[2]] || m[2]).split(',') } as Col;
  m = /^(.*):(\w+)$/.exec(t); return (m ? { l: m[1], f: m[2] } : { l: t, f: 't' }) as Col;
});
const acts = (s: string) => (s ? s.split(',').map((a) => { const [label, to] = a.split('>'); return { label, to }; }) : []);
const R = (id: string, t: string, d: string, prefix: string, nw: string, perm: string, a: string, statuses: string, c: string, bom = true, read?: string): Screen =>
  ({ id, t, d, prefix, nw, perm, read, acts: acts(a), statuses: statuses.split(','), cols: [{ l: `${prefix} #`, f: 'id' }, ...(bom ? [{ l: 'BOM #', f: 'bom' } as Col] : []), ...cols(c), { l: 'Status', f: 's' }], bom });

const registers: Screen[] = [
  R('sales-inquiries', 'Inquiries', 'Buyer enquiries before quotation', 'INQ', 'New inquiry', 'so.write', 'Mark quoted>Quoted,Convert>Converted,Lost>Lost', 'Open,Quoted,Converted,Lost', 'Customer@customer;Quality@quality;Qty (m):n;Target ₹/m:r;Received:d;Merchandiser', false),
  R('sales-quotations', 'Quotations', 'Price quotes with margin and validity', 'QT', 'New quotation', 'so.write', 'Send>Sent,Accept>Accepted,Expire>Expired', 'Draft,Sent,Accepted,Expired', 'Customer@customer;Quality@quality;Qty (m):n;Rate ₹/m:r;Value:m;Valid till:d;Margin:p', false),
  R('costing-sheets', 'Cost sheets', 'Fabric cost per metre by quality', 'CS', 'New cost sheet', 'costing', 'Approve>Approved,Revise>Revised', 'Draft,Approved,Revised', 'Quality;Customer@customer;Yarn ₹/m:r;Conversion ₹/m:r;Total ₹/m:r;Price ₹/m:r;Margin:p'),
  R('sampling-library', 'Design library', 'Woven designs and colourways ready to offer', 'DL', 'New design', 'sampling', 'Approve>Approved,Retire>Closed', 'Lab Trial,Approved,Closed', 'Design;Weave=Plain,Twill,Check,Stripe,Dobby;Base quality@quality;Shade@shade;Minimum order (m):n', false),
  R('sampling-labdips', 'Lab dips', 'Shade submissions and buyer approvals', 'LD', 'New lab dip', 'sampling', 'Approve>Approved,Reject>Rejected', 'Submitted,Approved,Rejected', 'Customer@customer;Shade@shade;Option=A,B,C;ΔE CMC:n2;Submitted:d'),
  R('sampling-strikeoffs', 'Strike-offs', 'Print strike-offs by design and colourway', 'SK', 'New strike-off', 'sampling', 'Send>Sent,Approve>Approved,Reject>Rejected', 'In Progress,Sent,Approved,Rejected', 'Customer@customer;Design;Colourways:n;Base quality@quality;Sent:d'),
  R('sampling-requests', 'Sample requests', 'Proto, salesman and PP sample requests', 'SR', 'New request', 'sampling', 'Start>In Progress,Dispatch>Dispatched', 'Open,In Progress,Dispatched', 'Customer@customer;Type=Hand loom,Proto 5 m,Salesman sample,PP sample;Quality@quality;Qty (m):n;Due:d'),
  R('procurement-indents', 'Indents', 'Material requests from departments', 'IND', 'New indent', 'po.write', 'Approve>Approved,PO raised>PO Raised,Reject>Rejected', 'Pending,Approved,PO Raised,Rejected', 'Item@material;Department=DEPT;Qty:n;Required by:d;Requested by'),
  R('procurement-rfq', 'RFQ comparison', 'Vendor quotes side by side', 'RFQ', 'New RFQ', 'po.write', 'Review>Under Review,Award>Awarded', 'Open,Under Review,Awarded', 'Item@material;Vendors quoted:n;Lowest rate:r;Lowest vendor@vendor;Closes:d'),
  R('inventory-transfers', 'Transfers', 'Inter-store and inter-plant movements', 'TR', 'New transfer', 'store', 'Dispatch>In Transit,Receive>Received', 'Draft,In Transit,Received', 'From;To;Item@material;Qty:n;Date:d'),
  R('jobwork-orders', 'Job work orders', 'Material sent to outside processors', 'JWO', 'New job work order', 'store', 'Part received>Partial,Receive>Returned', 'Sent,Partial,Returned', 'Processor@vendor;Process=Printing,Mercerising,Calendering,Peach finish,Yarn dyeing;Sent (m):n;Due back:d;Returned:b'),
  R('jobwork-challans', 'GST challans', 'Delivery challans for job work', 'DC', 'New challan', 'store', 'Issue>Issued', 'Draft,Issued', 'Job work order;Processor@vendor;Direction=Out,In;Qty (m):n;Date:d'),
  R('jobwork-wastage', 'Wastage reconciliation', 'Sent against received, compared with allowed loss', 'WR', 'New reconciliation', 'store', 'Accept>Within limit,Flag excess>Excess', 'Open,Within limit,Excess', 'Processor@vendor;Sent (m):n;Received (m):n;Wastage:p;Allowed:p'),
  R('dispatch-ewaybill', 'E-way bills', 'Movement documents for goods in transit', 'EWB', 'Record e-way bill', 'dispatch', 'Cancel>Cancelled,Expire>Expired', 'Active,Expired,Cancelled', 'Portal number;Invoice;Vehicle;Distance (km):n;Valid till:d'),
  R('dispatch-export', 'Export documents', 'Shipping bills, LC and bill of lading', 'EXP', 'New shipment', 'dispatch', 'Ship>Shipped,Clear>Cleared', 'Docs Pending,Shipped,Cleared', 'Customer@customer;Port=Chennai,Tuticorin,Nhava Sheva,Mundra;Container=20 ft,40 ft,40 ft HC,LCL;LC / BL;ETD:d'),
  R('ppc-dyeplan', 'Dye batch plan', 'Batches sequenced by machine and shade', 'DP', 'Plan a batch', 'production', 'Release>Released,Complete>Completed', 'Planned,Released,Completed', 'Machine@jet;Shade@shade;Load (kg):n;Planned start:d'),
  R('yarn-winding', 'Winding', 'Cone winding output by shift', 'WD', 'New entry', 'production', 'Post>Posted', 'Draft,Posted', 'Count@material;Machine=MACH;Shift=SHIFT;Cones:n;Output (kg):n1;Efficiency:b'),
  R('yarn-sizing', 'Sizing', 'Sizing sets and size pick-up', 'SZ', 'New sizing set', 'production', 'Pass>Completed,Hold>QC Hold', 'Running,Completed,QC Hold', "Weaver's beams:n;Size recipe;Pick-up:p;Moisture:p;Date:d"),
  R('yarn-dyeing', 'Yarn dyeing', 'Package dyeing for yarn-dyed qualities', 'YD', 'New yarn lot', 'dye', 'Complete>Completed,Re-process>Re-process', 'Dyeing,Completed,Re-process', 'Count@material;Shade@shade;Weight (kg):n;Package=Cheese,Hank;Machine'),
  R('weaving-production', 'Production entry', 'Shift-wise machine production', 'PE', 'New production entry', 'production', 'Post>Posted', 'Draft,Posted', 'Date:d;Shift=SHIFT;Machine@loom;Operator;Picks (k):n;Metres:n;Efficiency:b'),
  R('weaving-downtime', 'Downtime log', 'Stops by reason and duration', 'DT', 'Log downtime', 'production', 'Resolve>Resolved', 'Open,Resolved', 'Machine@loom;Reason=Warp break,Weft break,Beam change,Electrical,Mechanical,No weaver,Style change;Start:d;Duration (min):n;Logged by'),
  R('dyeing-recipes', 'Recipes', 'Dye recipes by shade and substrate', 'RC', 'New recipe', 'dye', 'Approve>Approved', 'Lab Trial,Approved', 'Shade@shade;Substrate=100% Cotton,Cotton/Spandex,Poly/Cotton 65/35,Modal;Dye class=Reactive,Disperse,Vat;Total dye:p;Version', false),
  R('dyeing-chemicals', 'Chemical additions', 'Extra dyes and chemicals added to running batches', 'CA', 'New addition', 'dye', 'Issue>Issued', 'Pending,Issued', 'Dye batch;Chemical=CHEM;Qty (kg):n1;Issued by;Date:d'),
  R('quality-lab', 'Lab tests', 'Physical and fastness tests against spec', 'LT', 'New test', 'qc', 'Pass>Passed,Fail>Failed', 'Pending,Passed,Failed', 'Lot or roll;Test=TEST;Spec;Result;Date:d'),
  R('quality-incoming', 'Incoming QC', 'Yarn and chemical inspection at receipt', 'IQ', 'New inspection', 'qc', 'Accept>Accepted,Conditional>Conditional,Reject>Rejected', 'Pending,Accepted,Conditional,Rejected', 'GRN;Vendor@vendor;Item@material;Sample size:n;Defects:n'),
  R('quality-aql', 'AQL audits', 'Final random inspection before dispatch', 'AQ', 'New audit', 'qc', 'Pass>Passed,Fail>Failed', 'Pending,Passed,Failed', 'Lot size (m):n;AQL=1.5,2.5,4.0;Major defects:n;Minor defects:n;Date:d'),
  R('quality-capa', 'CAPA', 'Corrective and preventive actions', 'CP', 'New CAPA', 'qc', 'Start>In Progress,Close>Closed', 'Open,In Progress,Closed', 'Source=Customer complaint,Internal audit,4-point inspection,Lab test;Issue;Owner;Due:d'),
  R('maint-pm', 'Preventive maintenance', 'Scheduled maintenance by machine', 'PM', 'New PM task', 'maint', 'Complete>Done', 'Scheduled,Done', 'Machine@machine;Task;Frequency=Weekly,Monthly,Quarterly;Due:d;Technician', false),
  R('maint-breakdowns', 'Breakdowns', 'Breakdown tickets and repair time', 'BD', 'Raise ticket', 'maint', 'Start>In Progress,Close>Closed', 'Open,In Progress,Closed', 'Machine@machine;Problem;Reported:d;Downtime (h):n1;Technician'),
  R('maint-spares', 'Spares', 'Critical spares and reorder levels', 'SP', 'New spare', 'maint', 'Low>Below Min,OK>OK', 'OK,Below Min', 'Part;Machine type=Air-jet loom,Rapier loom,Jet dyeing,Stenter;On hand:n;Minimum:n;Value:m', false),
  R('finance-ap', 'Payables', 'Supplier bills and payment status', 'BL', 'New bill', 'finance', 'Approve>Approved,Pay>Paid,Hold>On Hold', 'Pending,Approved,Paid,On Hold', 'Vendor@vendor;PO;Bill date:d;Due date:d;Amount:m;TDS:m', true, 'finance'),
  R('finance-gl', 'Journal vouchers', 'Manual journal entries', 'JV', 'New voucher', 'finance', 'Post>Posted', 'Draft,Posted', 'Date:d;Debit account;Credit account;Narration;Amount:m', false, 'finance'),
  R('finance-gst', 'GST returns', 'GSTR-1 and GSTR-3B filing status', 'GST', 'New return', 'finance', 'File>Filed', 'Due,Filed', 'Period;Return=GSTR-1,GSTR-3B;Taxable value:m;Tax:m;Due date:d', false, 'finance'),
  R('finance-bank', 'Bank reconciliation', 'Statement lines matched to vouchers', 'BK', 'New bank line', 'finance', 'Reconcile>Reconciled', 'Unmatched,Reconciled', 'Date:d;Bank;Description;Amount:m;Matched voucher', false, 'finance'),
  R('hr-attendance', 'Attendance', 'Daily attendance by department', 'AT', 'New entry', 'people', 'Present>Present,Absent>Absent,Leave>On Leave', 'Present,Late,Absent,On Leave', 'Employee;Department=DEPT;Shift=SHIFT;Date:d;Hours:n1', false, 'people'),
  R('hr-wages', 'Piece-rate wages', 'Earnings from posted production', 'WG', 'New wage line', 'people', 'Approve>Approved,Pay>Paid', 'Pending,Approved,Paid', 'Employee;Basis=Per metre,Per roll,Per 1000 picks;Units:n;Rate:r;Earnings:m', true, 'people'),
  R('admin-rules', 'Approval notes', 'Documented approval responsibilities', 'AR', 'New rule', 'admin', 'Activate>Active,Pause>Paused', 'Draft,Active,Paused', 'Document=DOC;Condition;Approver', false),
];

const V = (id: string, t: string, d: string, c: string, statuses: string, o: Partial<Screen> = {}): Screen =>
  ({ id, t, d, perm: o.perm || 'none', acts: [], cols: c.split(';').map((x) => { const [l, f] = x.split(':'); return { l, f: (f || 't') as Fmt }; }), statuses: statuses ? statuses.split(',') : [], bom: false, ...o });
/** Read-only lists over the process tables. The rows for each id are built in views.ts. */
const views: Screen[] = [
  V('bom-list', 'BOM numbers', 'Every bill of materials and where it stands', 'BOM #:bom;Sales order;Customer;Quality;Shade:sw;Qty (m):n;Delivery:d;Version:n;Dispatched:b;Status:s', 'Draft,Pending approval,Approved,In production,Closed', { link: 'bom', nw: 'New BOM', perm: 'bom.write' }),
  V('sales-orders', 'Sales orders', 'Confirmed orders from contract to dispatch', 'SO #:id;BOM #:bom;Customer;Quality;Shade:sw;Qty (m):n;Value:m;Delivery:d;Status:s', 'Open,Planned,In production,Part dispatched,Dispatched,Closed,Cancelled', { link: 'order', nw: 'New sales order', perm: 'so.write' }),
  V('procurement-pos', 'Purchase orders', 'Orders to suppliers with receipt status', 'PO #:id;BOM #:bom;Vendor;Item;Qty:n;Unit;Value:m;Delivery:d;Received:b;Status:s', 'Pending,Approved,Partial,Received,Rejected', { link: 'po', nw: 'New purchase order', perm: 'po.write' }),
  V('inventory-stock', 'Material lots', 'Yarn, dyes, chemicals and packing on hand by lot', 'Lot #:id;Reserved for BOM:bom;Material;Category;Supplier lot;Received:n1;On hand:n1;Unit;Value:m;Location;Status:s', 'Available,Reserved,Used', { link: 'trace' }),
  V('inventory-grn', 'Goods receipt (GRN)', 'Material received against purchase orders', 'GRN #:id;BOM #:bom;PO #;Vendor;Item;Qty:n1;Rejected:n1;Unit;Lot;Received:d;Status:s', 'Accepted,Conditional,Rejected', { link: 'trace' }),
  V('inventory-rolls', 'Roll register', 'Every finished roll with its BOM number', 'Roll #:id;BOM #:bom;Quality;Shade:sw;Length (m):n1;Width (in):n1;Points / 100 sq yd:n1;Grade;Packing list;Status:s', 'Pending QC,In Stock,On Hold,Rejected,Packed,Dispatched', { link: 'trace' }),
  V('ppc-mrp', 'MRP', 'Material requirement for every open BOM', 'Item;BOM #:bom;Required:n1;Issued:n1;Reserved stock:n1;On order:n1;Shortage:n1;Unit;Need by:d;Status:s', 'Shortage,Covered', { link: 'bom' }),
  V('weaving-beams', 'Beam tracking', 'Warp beams and the length still on them', 'Beam #:id;BOM #:bom;Quality;Ends:n;Length (m):n;Remaining (m):n;Size recipe;Warped:d;Status:s', 'Ready,On Loom,Exhausted', { link: 'trace' }),
  V('weaving-greige', 'Greige rolls', 'Rolls doffed from looms and knitting machines', 'Greige roll #:id;BOM #:bom;Machine;Beam;Quality;Length (m):n1;Weight (kg):n1;Doffed:d;Status:s', 'Available,Dyeing,Finished', { link: 'trace' }),
  V('dyeing-batches', 'Batch cards', 'Dye batches with machine, shade and result', 'Batch #:id;BOM #:bom;Machine;Shade:sw;Quality;Load (kg):n1;ΔE CMC:n2;Re-process:n;Started:d;Status:s', 'Dyeing,Re-process,Passed', { link: 'trace' }),
  V('dispatch-packing', 'Packing lists', 'Roll-wise packing against each BOM', 'PL #:id;BOM #:bom;Customer;Rolls:n;Metres:n1;Vehicle;E-way bill;Packed:d;Status:s', 'Packed,Dispatched', { link: 'trace' }),
  V('dispatch-invoices', 'Invoices', 'Sales invoices created at dispatch', 'Invoice #:id;BOM #:bom;Customer;Metres:n1;Taxable value:m;GST:m;IRN;Date:d;Status:s', 'Due,Partial,Paid', { link: 'trace' }),
  V('finance-ar', 'Receivables', 'Customer invoices and what is still open', 'Invoice #:id;BOM #:bom;Customer;Due date:d;Amount:m;Open:m;Days overdue:n;Status:s', 'Due,Partial,Overdue,Paid', { link: 'invoice', read: 'finance' }),
  V('admin-audit', 'Audit trail', 'Every change, who made it and when', 'When;User;Action;Document;Detail', '', { read: 'admin' }),
];
/** Master tables: the same list and form, writing to real fields. `filter` limits which rows the screen shows. */
export interface Master extends Screen { table: string; keys: string[]; filter: Record<string, unknown> }
const M = (id: string, t: string, d: string, nw: string, table: string, keys: string, c: string, filter: Record<string, unknown> = {}): Master => {
  const ks = keys.split(','), cs = cols(c);
  return { id, t, d, nw, perm: 'masters', table, keys: ks, filter, acts: acts('Activate>Active,Hold>On Hold'), statuses: ['Active', 'On Hold'], bom: false, cols: [{ l: 'Code', f: 'id' }, ...cs, { l: 'Status', f: 's' }] };
};
export const masters: Master[] = [
  M('sales-customers', 'Customers', 'Buyer accounts, terms and credit', 'New customer', 'party', 'name,city,country,gstin,terms_days,credit_limit', 'Customer;City;Country;GSTIN;Terms (days):n;Credit limit:m', { kind: 'Customer' }),
  M('procurement-vendors', 'Vendors and processors', 'Approved supplier and job worker list', 'New vendor', 'party', 'name,kind,city,country,gstin,terms_days', 'Vendor;Type=Vendor,Processor;City;Country;GSTIN;Terms (days):n', { kind: { $ne: 'Customer' } }),
  M('masters-materials', 'Materials', 'Yarn, dyes, chemicals, sizing and packing used on BOMs', 'New material', 'material', 'name,category,uom,std_rate,reorder_level', 'Material;Category=Yarn,Dye,Chemical,Sizing,Packing;Unit=kg,pcs,m,L;Standard rate:r;Reorder level:n'),
  M('masters-quality', 'Fabric qualities', 'Construction master: EPI, PPI, width, GSM', 'New quality', 'quality', 'name,route,epi,ppi,width_in,gsm,weave', 'Quality;Route=Woven,Knit;EPI:n;PPI:n;Width (in):n1;GSM:n;Weave=Plain,Twill,Satin,Oxford,Canvas,Jersey,Pique,Interlock'),
  M('masters-shades', 'Shades', 'Shade library', 'New shade', 'shade', 'name,hex,family', 'Shade;Colour (hex);Family=Blues,Neutrals,Greens,Reds,Yellows'),
];
export const SCREENS = new Map<string, Screen>([...registers, ...views, ...masters].map((s) => [s.id, s]));
export const isMaster = (s: Screen): s is Master => 'table' in s;
