const assert = require("node:assert/strict");
const test = require("node:test");
const status = require("../deeplinkerp_branding/public/js/sales_order_status");
const grid = require("../deeplinkerp_branding/public/js/sales_order_list");
const overview = require("../deeplinkerp_branding/public/js/sales_order_overview");

const order = Object.freeze({
	name: "SO", docstatus: 1, status: "To Deliver and Bill", custom_process_status: "Pending Final Payment",
	per_billed: 27, per_delivered: 0, dlp_crm_dispatch: {state: "partial", qty: 6540, total: 7050},
});

test("order, list and detail agree without changing native financial or delivery values", () => {
	assert.match(status.progressText(order), /部分出库 92.77% · 6,540 \/ 7,050/);
	assert.match(grid.renderValue("dlp_dispatched_at", order, {}), /部分出库 92.77%/);
	assert.match(grid.detailsHTML({header: order, items: [], item_fields: [], attachments: []}), /6,540 \/ 7,050/);
	const metric = overview.overviewSpec(order).metrics.at(-1);
	assert.equal(metric.label, "CRM 出库");
	assert.match(metric.html, /27%/);
	assert.equal(status.businessState(order).label, "待尾款确认");
	assert.equal(order.per_delivered, 0);
});

test("unshipped, near completion, Spanish and missing evidence", () => {
	const render = (state, qty) => status.crmDispatchText({dlp_crm_dispatch: {state, qty, total: 100000}});
	assert.equal(status.crmDispatchText({}), "");
	assert.match(render("none", 0), /未出库 0%/);
	assert.match(render("partial", 99999), />99.99%/);
	assert.equal(status.crmDispatchText({dlp_crm_dispatch: {state:"review"}}), "出库待核对");
	global.frappe = {boot:{lang:"es-MX"}};
	try {
		assert.match(render("full", 100000), /Completa 100%/);
		assert.match(status.progressText(order), /Salida CRM · Parcial/);
	} finally { delete global.frappe; }
});

test("a full factory dispatch clears the due warning without changing payment status", () => {
	const overdue = {...order, delivery_date:"2026-12-01"};
	assert.equal(status.deliveryHint(overdue, "2026-12-15").tone, "danger");
	const full = {...overdue, dlp_crm_dispatch:{state:"full", qty:7050, total:7050}};
	assert.equal(status.deliveryHint(full, "2026-12-15"), null);
	assert.deepEqual(status.businessState(full), status.businessState(order));
});
