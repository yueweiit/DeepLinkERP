const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function workflow() {
 const host = { DeepLinkERPPurchasePayments: { formatQuantity: value => String(Number(value)), formatMoney: String } };
 vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../deeplinkerp_branding/public/js/purchase_workflow.js'), 'utf8'), { globalThis: host, URL, URLSearchParams });
 return host.DeepLinkERPPurchaseWorkflow;
}

const materials = {
 state: 'ok', batch: { name: 'B1', batch_no: 'BN<1>', waybill_no: 'WB1' },
 lines: [
  { material_code: 'A', item_name: '<b>Alpha</b>', shipped_qty: 500, unit: '个', unmatched_qty: 0, candidate_orders: 2, unit_mismatch: false,
    allocations: [{ order: 'PO-1', line: 'L1', qty: 300, uom: 'Nos' }, { order: 'PO-2', line: 'L2', qty: 200, uom: 'Nos' }] },
  { material_code: 'B', item_name: 'Beta', shipped_qty: 8, unit: '套', unmatched_qty: 8, candidate_orders: 0, unit_mismatch: true, allocations: [] },
 ],
};

test('only selected orders carry suggested receipt quantities into the drawer', () => {
 const api = workflow();
 assert.deepEqual({ ...api.plannedQuantities(materials, new Map([['PO-2', {}]])) }, { L2: 200 });
 assert.deepEqual({ ...api.plannedQuantities(materials, new Map([['PO-1', {}], ['PO-2', {}]])) }, { L1: 300, L2: 200 });
 assert.equal(api.plannedQuantities(materials, new Map()), null);
 assert.equal(api.plannedQuantities({ state: 'restricted' }, new Map([['PO-1', {}]])), null);
});

test('material list escapes sheet text and reports what is left unmatched by the selection', () => {
 const api = workflow();
 const html = api.materialsHTML(materials, new Map([['PO-1', {}]]));
 assert.match(html, /&lt;b&gt;Alpha&lt;\/b&gt;/);
 assert.match(html, /BN&lt;1&gt;/);
 assert.match(html, /未匹配 200/);
 assert.match(html, /多张订单可匹配/);
 assert.match(html, /无待入库订单/);
 assert.match(html, /单位不同，请核对/);
 assert.match(api.materialsHTML(materials, new Map([['PO-1', {}], ['PO-2', {}]])), /已匹配/);
 assert.match(api.materialsHTML({ state: 'restricted' }, new Map()), /海外成本核算的读取权限/);
 assert.equal(api.materialsHTML({ state: 'unavailable' }, new Map()), '');
});
