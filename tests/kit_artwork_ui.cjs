// Node smoke test for the ERP Sales Order hook with shared artwork across models.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const src = fs.readFileSync(path.join(__dirname, '../crm_integration/public/js/sales_order.js'), 'utf8')
const nodes = []
function $(name) {
  const node = { name, value: '', css() {return this}, on() {return this}, appendTo() {return this},
    attr(attrs) {Object.assign(this,attrs); return this}, text(value) {this.value=value; return this} }
  nodes.push(node)
  return node
}
let refresh, open, shown
const frappe = {boot:{lang:'zh'},ui:{
  form:{on(name, obj) {assert.equal(name,'Sales Order');refresh=obj.refresh}},
  Dialog: class { fields_dict={plates:{$wrapper:{}}}; show(){shown=true} },
}}
vm.runInNewContext(src.slice(src.indexOf('// Original customer artwork is retrieved')), {$,frappe,URLSearchParams})
const doc = {docstatus:1,name:'SO/1',custom_crm_order_no:'CRM-1'}
const frm = {doc, add_custom_button(label, action){assert.equal(label,'客户原图');open=action}}
refresh(frm)
assert.equal(open,undefined)
doc.custom_kit_receipt='receipt'
doc.items=Array.from({length:20},(_,i)=>({
  name:'ID-'+i, item_code:'A'+i, custom_mes_route_scenario:'KIT_V1',
  custom_kit:JSON.stringify({plates:[{print:true,slot:1,source_sha256:'abc'},{print:false,slot:2},
    {print:true,slot:3,source_sha256:'abc'},{print:true,slot:4,source_sha256:'def'}]}),
}))
doc.docstatus=2
refresh(frm)
assert.equal(open,undefined)
doc.docstatus=1
refresh(frm)
assert.equal(nodes.length,0)
open()
assert.ok(shown)
assert.equal(nodes.filter(n=>n.src).length,2)
assert.equal(nodes.filter(n=>n.href?.endsWith('&download=1')).length,2)
assert.ok(nodes.some(n=>n.value==='A19 · 背板 1, 3'))
assert.ok(nodes.some(n=>n.src?.endsWith('order=SO%2F1&row=ID-0&slot=4')))
console.log('ERP UI: 20 models, 60 uses, 2 unique previews, 2 downloads; ordinary and cancelled hidden')
