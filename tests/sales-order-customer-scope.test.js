const assert = require("node:assert/strict");
const test = require("node:test");
const grid = require("../deeplinkerp_branding/public/js/sales_order_list.js");

function query(view, delegated = false) {
	const filters = [["Sales Order", "company", "=", "permitted company"]];
	const or_filters = [["Sales Order", "name", "like", "%text%"]];
	const allowed = new Set(["custom_factory_parent", "custom_delegated_fulfilment", "custom_process_status"]);
	return grid.transformQuery({filters, or_filters}, {allowed, salesView:view, salesDelegatedQueue:delegated, quick:{}});
}
test("every sales view excludes technical orders before paging, without changing search or company", () => {
	for (const [view, op] of [["all", "not set"], ["mine", "not set"], ["finance", "not set"], ["factory", "not set"]]) {
		const result = query(view);
		assert.deepEqual(result.filters[0], ["Sales Order", "company", "=", "permitted company"]);
		assert.deepEqual(result.filters[1], ["Sales Order", "custom_factory_parent", "is", op]);
		assert.equal(result.or_filters[0][3], "%text%");
	}
});
test("finance lists pending originals together without a separate factory tab", () => {
	const active = query("finance").filters;
	assert.deepEqual(active.find(f => f[1] === "status")[3], ["Closed", "Cancelled", "Stopped"]);
	assert.ok(active.some(f => f[1] === "docstatus" && f[3] === 1));
});
test("one production column is inserted after product in existing layouts and can then be hidden", () => {
	const columns = ["name", "dlp_product", "delivery_date"], allowed = new Set([...columns, "dlp_producer"]);
	const prefs = grid.normalizePreferences({version:5,columns}, allowed);
	assert.deepEqual(prefs.columns, ["name","dlp_product","dlp_producer","delivery_date"]);
	assert.deepEqual(grid.normalizePreferences({...prefs,columns},allowed).columns, columns);
	assert.deepEqual(grid.presets.main.slice(2,5), ["dlp_product","dlp_producer","delivery_date"]);
	assert.equal(grid.renderValue("dlp_producer", {dlp_producers:["<F>"]}, {}), "&lt;F&gt;");
	assert.equal(grid.renderValue("dlp_producer", {}, {}), "—");
	assert.equal(grid.renderValue("dlp_producer", {dlp_producers:["A","B"]}, {}), "A / B");
	assert.doesNotMatch(grid.renderValue("dlp_product", {dlp_product:"P",dlp_producers:["COMPANY"]}, {}), /COMPANY/);
});
test("legacy commercial rows show their recorded business milestone; manual pause remains a pause", () => {
	const doc = {docstatus:1,status:"On Hold",custom_process_status:"Pending Production"};
	assert.match(grid.renderValue("dlp_business_state", {...doc,custom_delegated_fulfilment:1,custom_factory_residual:0}, {}), /生产已放行/);
	for (const residual of [1,undefined]) {
		const manual={...doc,custom_delegated_fulfilment:1,custom_factory_residual:residual};
		assert.match(grid.renderValue("dlp_business_state", manual, {}), /已暂停/);
		assert.match(grid.renderValue("custom_process_status", manual, {}), /已暂停/);
	}
	assert.match(grid.renderValue("dlp_business_state", doc, {}), /已暂停/);
	assert.match(grid.renderValue("status", doc, {}), /已暂停/);
});
test("unreadable source fails closed; a SKU restricts parent identities without joining the item table", () => {
	const args = {filters:[]};
	const c = {allowed:new Set(["items"]), quick:{product:"A"}, list:{meta:{fields:[{fieldname:"custom_factory_parent"}]}}, productScope:{code:"A",names:["SO-1"]}};
	assert.deepEqual(grid.transformQuery(args,c).filters, [
		["Sales Order","name","in",[]], ["Sales Order","name","in",["SO-1"]]
	]);
	c.quick.product="B";
	assert.deepEqual(grid.transformQuery({filters:[]},c).filters.at(-1), ["Sales Order","name","in",[]]);
});
