const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const status = require("../deeplinkerp_branding/public/js/sales_order_status.js");
const grid = require("../deeplinkerp_branding/public/js/sales_order_list.js");
const overview = require("../deeplinkerp_branding/public/js/sales_order_overview.js");
const asset = file => fs.readFileSync(path.join(__dirname, "../deeplinkerp_branding", file), "utf8");

test("business state keeps the existing labels and adds a tone for each stage", () => {
	assert.deepEqual(status.businessState({ status: "To Deliver and Bill", custom_process_status: "Pending Deposit Confirmation" }), { label: "待财务放行", tone: "warning" });
	assert.deepEqual(status.businessState({ status: "To Deliver and Bill", custom_process_status: "Deliverable" }), { label: "可发货", tone: "success" });
	assert.deepEqual(status.businessState({ status: "Cancelled", custom_process_status: "Rejected" }), { label: "已驳回", tone: "danger" });
	assert.deepEqual(status.businessState({ status: "Draft", custom_process_status: "Pending Production" }), { label: "草稿", tone: "muted" });
	assert.deepEqual(status.businessState({ status: "To Bill" }), { label: "待开票", tone: "info" });
});

test("delivery hints flag only open orders that are overdue or due within three days", () => {
	const open = { status: "To Deliver and Bill", docstatus: 1, per_delivered: 0 };
	assert.deepEqual(status.deliveryHint({ ...open, delivery_date: "2026-12-04" }, "2026-12-07"), { tone: "danger", days: -3, label: "逾期 3 天", short: "逾期3天" });
	assert.deepEqual(status.deliveryHint({ ...open, delivery_date: "2026-12-07" }, "2026-12-07"), { tone: "warning", days: 0, label: "今天到期", short: "今天" });
	assert.deepEqual(status.deliveryHint({ ...open, delivery_date: "2026-12-10" }, "2026-12-07"), { tone: "warning", days: 3, label: "3 天后到期", short: "3天后" });
	assert.equal(status.deliveryHint({ ...open, delivery_date: "2026-12-11" }, "2026-12-07"), null);
	for (const closed of [{ status: "Completed" }, { status: "Closed" }, { status: "To Bill", per_delivered: 100 }, { status: "Cancelled", docstatus: 2 }, { status: "Draft", docstatus: 0 }]) {
		assert.equal(status.deliveryHint({ ...open, ...closed, delivery_date: "2026-11-01" }, "2026-12-07"), null, closed.status);
	}
});

test("expanded rows show a compact item card with totals and only informative optional columns", () => {
	const detail = {
		header: { currency: "MXN", delivery_date: "2026-12-08" },
		item_fields: ["idx", "item_code", "item_name", "custom_specifications", "qty", "uom", "rate", "amount", "custom_item_tax_amount", "delivery_date"],
		items: [
			{ idx: 1, item_code: "A", item_name: "<b>Phone</b>", qty: 4650, uom: "Nos", rate: 20, amount: 93000, custom_item_tax_amount: 0, delivery_date: "2026-12-08" },
			{ idx: 2, item_code: "B", item_name: "Case", qty: 80, uom: "Nos", rate: 18, amount: 1440, custom_item_tax_amount: 0, delivery_date: "2026-12-08" },
		],
	};
	const html = grid.inlineItemTable(detail);
	assert.match(html, /^<div class="dlp-sales-items-scroll"><table class="table dlp-sales-items dlp-sales-items-inline">/);
	assert.doesNotMatch(html, /data-fieldname="custom_item_tax_amount"|data-fieldname="delivery_date"/, "zero tax and header-equal dates add no information");
	assert.match(html, /&lt;b&gt;Phone&lt;\/b&gt;/);
	assert.match(html, /<tfoot><tr><td><\/td><td>合计 · 2 项<\/td>/);
	assert.match(html, /4,730 <span class="dlp-sales-uom">Nos<\/span>/);
	const taxed = grid.inlineItemTable({ ...detail, items: [{ ...detail.items[0], custom_item_tax_amount: 5, delivery_date: "2026-12-20" }] });
	assert.match(taxed, /data-fieldname="custom_item_tax_amount"/);
	assert.match(taxed, /data-fieldname="delivery_date"/);
	assert.doesNotMatch(taxed, /<tfoot>/, "a single line needs no totals row");
	const restricted = grid.inlineItemTable({ ...detail, item_fields: ["item_name", "qty"] });
	assert.doesNotMatch(restricted, /dlp-sales-uom|data-fieldname="amount"|data-fieldname="rate"/, "unpermitted fields stay hidden");
	assert.equal(grid.inlineItemTable({ ...detail, item_fields: [] }), "<p>无权查看产品明细</p>");
});

test("posted quantities win over the production milestone across list, summary and payment detail", () => {
	const doc = { name: "SO-1", status: "To Deliver and Bill", docstatus: 1, custom_process_status: "Pending Production", dlp_supplier_delivery: false };
	for (const [qty, label] of [[0, "生产已放行"], [0.095238, "部分出库"], [50, "部分出库"], [99.9999, "部分出库"], [100, "已出库"], [102, "已出库"]]) {
		const header = { ...doc, per_delivered: qty };
		assert.equal(status.businessState(header).label, label);
		assert.ok(grid.renderValue("dlp_business_state", header, {}).includes(label));
		assert.ok(overview.overviewSpec(header).tags.some(tag => tag?.label === label));
		assert.ok(grid.detailsHTML({ header, items: [], item_fields: [] }).includes(label));
	}
	assert.equal(status.businessState({ ...doc, status: "Closed", per_delivered: 100 }).label, "已关闭");
	assert.equal(status.businessState({ ...doc, per_delivered: 100, dlp_supplier_delivery: true }).label, "已交付");
	assert.equal(status.businessState({ ...doc, per_delivered: 50, dlp_supplier_delivery: undefined }).label, "部分交付");
	assert.match(overview.overviewHTML({ ...doc, per_delivered: 0.095238 }), />0\.1%<small>/);
	assert.match(overview.overviewHTML({ ...doc, per_delivered: 99.9999 }), />&gt;99\.99%<small>/);
	assert.equal(status.businessState({ ...doc, status: "On Hold", per_delivered: 45 }).label, "已暂停");
	assert.equal(status.businessState({ ...doc, per_delivered: 0, custom_process_status: "Partially Delivered" }).label, "待交付及开票");
});

test("list cells render colored states and delivery countdown without changing other dates", () => {
	const render = (field, doc) => grid.renderValue(field, doc, { translate: text => text, date: value => `D:${value}` });
	assert.equal(render("dlp_business_state", { status: "To Deliver and Bill", custom_process_status: "Deliverable" }), '<span class="dlp-sales-state dlp-sales-tone-success">可发货</span>');
	const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
	const open = { status: "To Deliver and Bill", docstatus: 1, per_delivered: 0 };
	assert.equal(render("delivery_date", { ...open, delivery_date: day(-2) }), `D:${day(-2)}<small class="dlp-sales-due dlp-sales-tone-danger" title="逾期 2 天">逾期2天</small>`);
	assert.doesNotMatch(render("delivery_date", { ...open, delivery_date: day(30) }), /dlp-sales-due/, "distant dates keep the default rendering");
	assert.doesNotMatch(render("transaction_date", { ...open, transaction_date: day(-9) }), /dlp-sales-due/);
});

test("order overview summarizes amounts, progress and references from the loaded document", () => {
	const doc = { customer_name: "Arabe <shop>", custom_crm_order_no: "ORD-1", transaction_date: "2026-12-03", delivery_date: "2026-12-08", status: "To Deliver and Bill", docstatus: 1, custom_process_status: "Pending Production", currency: "MXN", grand_total: 95160, advance_paid: 28548, per_delivered: 40, per_billed: 0, total_qty: 4760, items: [{}, {}, {}], custom_remark: "Ship by air" };
	const html = overview.overviewHTML(doc, { today: "2026-12-07", money: (value, currency) => `${currency} ${value}`, date: value => value });
	assert.match(html, /<h3 title="Arabe &lt;shop&gt;">Arabe &lt;shop&gt;<\/h3>/);
	assert.match(html, /dlp-sales-tone-info">部分交付/);
	assert.match(html, /dlp-sales-tone-success">财务已放行/);
	assert.match(html, /订单金额<\/span><strong>MXN 95160/);
	assert.match(html, /已收预付<\/span><strong>MXN 28548/);
	assert.match(html, /dlp-doc-overview-due"><span>待收金额<\/span><strong>MXN 66612/);
	assert.match(html, /1 天后到期/);
	assert.match(html, /--dlp-progress:40%/);
	assert.match(html, /dlp-doc-overview-primary"><span>订单金额/);
	assert.match(html, /产品 <b>3 项 · 4,760 件<\/b>/);
	assert.match(html, /CRM 单号 <b>ORD-1<\/b>/);
	assert.match(html, /备注<\/span>Ship by air/);
	const draft = overview.overviewHTML({ ...doc, docstatus: 0, status: "Draft", advance_paid: 0, custom_remark: "" }, { today: "2026-12-07", money: value => String(value), date: value => value });
	assert.match(html, /交付 \/ 开票<\/span><strong>.*40%<small>开票 0%<\/small>/);
	assert.doesNotMatch(draft, /待收金额|交付 \/ 开票|已收预付|dlp-doc-overview-remark/, "drafts show no settlement progress");
});

test("CRM bookkeeping fields are hidden only while they still hold their defaults", () => {
	assert.deepEqual(overview.noiseFields({ custom_crm_production_milestone: "NOT_STARTED", custom_crm_approval_round: 0, custom_crm_revision: 0 }).sort(), ["custom_crm_approval_round", "custom_crm_order_id", "custom_crm_production_milestone", "custom_crm_production_started", "custom_crm_revision"]);
	assert.deepEqual(overview.noiseFields({ custom_crm_order_id: "abc", custom_crm_approval_round: 2, custom_crm_revision: 1, custom_crm_production_started: 1, custom_crm_production_milestone: "CUTTING" }), []);
	assert.doesNotMatch(asset("public/js/sales_order_overview.js"), /set_df_property|toggle_display|frm\.set_value|frappe\.call/, "the overview never edits field metadata or data");
});

test("submitted orders hide zero amounts and unticked boxes but keep key totals and editable fields", () => {
	const controls = [
		{ fieldname: "rounding_adjustment", fieldtype: "Currency", status: "Read" },
		{ fieldname: "disable_rounded_total", fieldtype: "Check", status: "Read" },
		{ fieldname: "is_subcontracted", fieldtype: "Check", status: "Read" },
		{ fieldname: "custom_china_settled_amount", fieldtype: "Currency", status: "Read" },
		{ fieldname: "advance_paid", fieldtype: "Currency", status: "Read" },
		{ fieldname: "total_taxes_and_charges", fieldtype: "Currency", status: "Read" },
		{ fieldname: "discount_amount", fieldtype: "Currency", status: "Write" },
		{ fieldname: "in_words", fieldtype: "Data", status: "Read" },
	];
	const doc = { docstatus: 1, rounding_adjustment: 0, disable_rounded_total: 0, is_subcontracted: 1, custom_china_settled_amount: 0, advance_paid: 0, total_taxes_and_charges: "0", discount_amount: 0, in_words: "" };
	assert.deepEqual(overview.settledNoiseFields(doc, controls), ["rounding_adjustment", "disable_rounded_total", "total_taxes_and_charges"]);
	assert.deepEqual(overview.settledNoiseFields({ ...doc, docstatus: 0 }, controls), [], "draft values still change while editing");
});

test("the CRM payment link is shown inside the overview instead of between header and items", () => {
	const source = asset("public/js/sales_order_overview.js"), css = asset("public/css/doc_overview.css");
	assert.match(source, /\.crm-payment-entry-link-wrapper/);
	assert.match(source, /new root\.MutationObserver/);
	assert.match(css, /\.dlp-doc-overview-links \.document-link-badge\{/);
	assert.match(css, /\.dlp-dense-form \.form-section:not\(\.dlp-sales-order-header,\.dlp-sales-items-first\)>\.section-body:not\(\.hide\)\{display:grid/);
	assert.match(css, /\.form-section\.dlp-doc-noise-section\{display:none!important\}/);
	assert.match(source, /keepSections: \["dlp-sales-order-header", "dlp-sales-items-first"\]/);
});

test("sales lists no longer shrink the desk sidebar and new assets are registered", () => {
	const css = asset("public/css/purchase_order_list.css");
	assert.doesNotMatch(css, /dlp-sales-order-grid-active[^{]*\{\s*--sidebar-width/);
	assert.doesNotMatch(css, /dlp-sales-order-grid-active[^{]*custom-filters-right-sidebar/);
	const hooks = asset("hooks.py");
	assert.match(hooks, /js\/sales_order_status\.js\?v=/);
	assert.match(hooks, /css\/doc_overview\.css\?v=/);
	assert.match(hooks, /doctype_js\["Sales Order"\] = \[[^\]]*"public\/js\/sales_order_overview\.js"\]/);
	assert.ok(hooks.indexOf("sales_order_status.js") > hooks.indexOf("compact_list.js"));
});

test("form header keeps one grid when expanded and the toggle names its next action", () => {
	const css = asset("public/css/sales_order_list.css");
	assert.match(css, /\.dlp-sales-order-header>\.section-body:not\(\.hide\)\{display:grid/);
	assert.doesNotMatch(css, /\.dlp-sales-header-expanded \.dlp-sales-header-more\{[^}]*flex/);
	const form = asset("public/js/sales_order_form.js");
	assert.match(form, /expanded \? __\("收起订单资料"\) : __\("更多订单资料"\)/);
});
