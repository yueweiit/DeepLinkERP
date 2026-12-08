const assert = require("node:assert/strict");
const test = require("node:test");
const grid = require("../deeplinkerp_branding/public/js/sales_order_list.js");

function query(view, delegated = false) {
	const filters = [["Sales Order", "company", "=", "permitted company"]];
	const or_filters = [["Sales Order", "name", "like", "%text%"]];
	const allowed = new Set(["custom_factory_parent", "custom_delegated_fulfilment", "custom_process_status"]);
	return grid.transformQuery({filters, or_filters}, {allowed, salesView:view, salesDelegatedQueue:delegated, quick:{}});
}
test("customer and factory scopes use the origin link before query, without changing search or company", () => {
	for (const [view, op] of [["all", "not set"], ["mine", "not set"], ["finance", "not set"], ["factory", "set"]]) {
		const result = query(view);
		assert.deepEqual(result.filters[0], ["Sales Order", "company", "=", "permitted company"]);
		assert.deepEqual(result.filters[1], ["Sales Order", "custom_factory_parent", "is", op]);
		assert.equal(result.or_filters[0][3], "%text%");
	}
});
test("finance can find delegated originals without including ordinary manual holds", () => {
	const active = query("finance").filters, delegated = query("finance", true).filters;
	assert.ok(active.some(f => f[1] === "status" && f[3].includes("On Hold")));
	assert.ok(delegated.some(f => f[1] === "status" && f[3] === "On Hold"));
	assert.ok(delegated.some(f => f[1] === "custom_delegated_fulfilment" && f[3] === 1));
});
test("product routing is escaped and native hold remains visible", () => {
	assert.match(grid.renderValue("dlp_product", {dlp_producers:["<F>"]}, {}), /生产公司.*&lt;F&gt;/);
	assert.match(grid.renderValue("dlp_business_state", {status:"On Hold", custom_delegated_fulfilment:1}, {}), /分厂履约 · 原单暂停/);
	assert.doesNotMatch(grid.renderValue("dlp_business_state", {status:"On Hold"}, {}), /分厂履约/);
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
