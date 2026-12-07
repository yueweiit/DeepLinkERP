const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../deeplinkerp_branding/public/js/compact_list.js');
const materials = require('../deeplinkerp_branding/public/js/purchase_material_list.js');

const METHOD = 'deeplinkerp_branding.services.purchase_material_lines.get_material_lines';
// frappe.call resolves through a jQuery deferred, which has then() but no finally().
const deferred = value => ({ then: (ok, fail) => Promise.resolve(value).then(ok, fail) });

test('all three procurement lists share material columns and keep their own progress beside the quantity', () => {
 const line = { item_code: 'A', item_name: 'Alpha', qty: 1, uom: 'Nos', rate: 2, amount: 2 };
 const keys = (kind, extra) => materials.columns(kind, [{ ...line, ...extra }]).map(([key]) => key);
 assert.deepEqual(keys('order', { received_qty: 0, pending_qty: 1, warehouse: 'W' }), ['item_code', 'item_name', 'qty', 'uom', 'received_qty', 'pending_qty', 'rate', 'amount', 'warehouse']);
 assert.deepEqual(keys('receipt', { purchase_order: 'PO', order_qty: 2, order_received: 1, order_pending: 1, payable_pending: 0, warehouse: 'W' }), ['item_code', 'item_name', 'qty', 'uom', 'order_pending', 'payable_pending', 'rate', 'amount', 'purchase_order', 'order_qty', 'order_received', 'warehouse']);
 assert.deepEqual(keys('invoice', { purchase_order: 'PO', purchase_receipt: 'PR', receipt_qty: 1, qty_gap: 0 }), ['item_code', 'item_name', 'qty', 'uom', 'receipt_qty', 'qty_gap', 'rate', 'amount', 'purchase_order', 'purchase_receipt']);
 assert.deepEqual(['order', 'receipt', 'invoice'].map(kind => materials.columns(kind, [line])[2][1]), ['订购数量', '本次入库', '应付数量']);
 assert.match(materials.table('invoice', [{ item_code: 'A', qty: 1 }], engine), /与入库差异[\s\S]*未关联入库/);
});

test('fields the server withheld never get a column', () => {
 const cols = materials.columns('receipt', [{ item_code: 'A', qty: 2 }]);
 assert.deepEqual(cols.map(([key]) => key), ['item_code', 'qty']);
 const html = materials.table('receipt', [{ item_code: 'A', qty: 2 }], engine);
 assert.doesNotMatch(html, /单价|金额/);
});

test('order lines compute pending only for submitted orders', () => {
 const progress = { item_fields: ['name', 'qty', 'received_qty'], items: [{ name: 'L1', qty: 5, received_qty: 2 }, { name: 'L2', qty: 3, received_qty: 4 }, { qty: 9 }] };
 assert.deepEqual(materials.orderLines(progress, true).map(line => line.pending_qty), [3, 0]);
 assert.ok(materials.orderLines(progress, false).every(line => !('pending_qty' in line)));
});

test('status chips answer each list question', () => {
 assert.match(materials.status('order', [{ pending_qty: 1 }, { pending_qty: 0 }]), /待入库 1 项/);
 assert.match(materials.status('order', [{ pending_qty: 0 }]), /已入齐/);
 assert.match(materials.status('receipt', [{ order_pending: 3 }]), /订单还差 1 项/);
 assert.match(materials.status('invoice', [{ qty_gap: -2 }, { qty_gap: 0 }]), /dlp-tone-danger[^>]*>与入库不符 1 项/);
 assert.match(materials.status('invoice', [{ qty_gap: 0 }, {}]), /部分关联入库/);
 assert.match(materials.status('invoice', [{}]), /未关联入库/);
 assert.match(materials.table('invoice', [{ item_code: 'A', qty: 3, qty_gap: 1 }], engine), /\+1/);
});

test('summary escapes item names and shows loading, restricted and toggle states', () => {
 assert.match(materials.summary('receipt', undefined, { key: 'PR' }), /读取中/);
 assert.match(materials.summary('receipt', { restricted: true, lines: [] }, { key: 'PR' }), /—/);
 const html = materials.summary('receipt', { lines: [{ item_name: '<b>x</b>' }, { item_name: 'B' }, { item_name: 'C' }] }, { key: 'P"R', expanded: true });
 assert.match(html, /&lt;b&gt;x&lt;\/b&gt; · B 等 3 项/);
 assert.match(html, /data-name="P&quot;R" aria-expanded="true"/);
 assert.doesNotMatch(materials.summary('order', { lines: [] }, { key: 'PO', expandable: false }), /dlp-purchase-expand/);
});

test('store batches one read per page, reuses fresh rows and refetches modified ones', async () => {
 const calls = [];
 const frappe = { call: request => { calls.push(request); const names = JSON.parse(request.args.names); return deferred({ message: { documents: Object.fromEntries(names.map(name => [name, [{ item_code: name, qty: 1 }]])) } }); } };
 const lines = materials.store('Purchase Invoice');
 const rows = [{ name: 'PI1', modified: 'a' }, { name: 'PI2', modified: 'a' }];
 assert.equal(await lines.prefetch(frappe, rows), true);
 assert.equal(calls.length, 1);
 assert.equal(calls[0].method, METHOD);
 assert.equal(calls[0].args.doctype, 'Purchase Invoice');
 assert.deepEqual(JSON.parse(calls[0].args.names), ['PI1', 'PI2']);
 assert.equal(await lines.prefetch(frappe, rows), false);
 assert.equal(lines.get(rows[0]).lines[0].item_code, 'PI1');
 assert.equal(lines.get({ name: 'PI1', modified: 'b' }), undefined);
 await lines.prefetch(frappe, [{ name: 'PI1', modified: 'b' }, rows[1]]);
 assert.deepEqual(JSON.parse(calls[1].args.names), ['PI1']);
});

test('store records failures so load reports them instead of hanging', async () => {
 const lines = materials.store('Purchase Receipt');
 const frappe = { call: () => ({ then: (_ok, fail) => Promise.reject(new Error('boom')).then(null, fail) }) };
 await assert.rejects(lines.load(frappe, { name: 'PR', modified: 'x' }), /物料明细读取失败/);
 const missing = materials.store('Purchase Receipt');
 await assert.rejects(missing.load({ call: () => deferred({ message: { documents: {} } }) }, { name: 'PR' }), /物料明细读取失败/);
 const restricted = materials.store('Purchase Receipt');
 assert.deepEqual((await restricted.load({ call: () => deferred({ message: { restricted: true } }) }, { name: 'PR' })).lines, []);
});
