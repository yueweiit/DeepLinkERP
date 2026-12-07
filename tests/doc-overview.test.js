const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const engine = require("../deeplinkerp_branding/public/js/doc_overview.js");
const asset = file => fs.readFileSync(path.join(__dirname, "../deeplinkerp_branding", file), "utf8");
const options = { today: "2026-12-07", money: (value, currency) => `${currency} ${Number(value) || 0}`, date: value => value };
const card = (fn, doc) => engine.cardHTML(fn(doc, options));

test("delivery note card shows source orders, logistics and billing progress and hides CRM bookkeeping", () => {
	const doc = {
		customer_name: "MTLIDER", status: "To Bill", docstatus: 1, posting_date: "2026-12-06", currency: "MXN", grand_total: 33275, total_qty: 1650, per_billed: 25,
		lr_no: "DHL-1", transporter_name: "DHL", custom_crm_shipment_no: "SHP-1", custom_delivery_readiness_status: "Delivered",
		custom_china_settlement_mode: "直接确认应收", custom_china_settled_amount: 0, custom_china_pending_settlement_amount: 33275,
		items: [{ against_sales_order: "SO-1", warehouse: "Stores" }, { against_sales_order: "SO-1", warehouse: "Stores" }],
	};
	const html = card(engine.deliveryNoteCard, doc);
	assert.match(html, /dlp-sales-tone-warning">待开票/);
	assert.match(html, /dlp-sales-tone-success">已发货/);
	assert.match(html, /销售订单 <b><a href="\/desk\/sales-order\/SO-1">SO-1<\/a><\/b>/);
	assert.equal(html.match(/SO-1<\/a>/g).length, 1, "each source order is listed once");
	assert.match(html, /物流单号 <b>DHL-1<\/b>/);
	assert.match(html, /出库仓库<\/span><strong>Stores</);
	assert.match(html, /--dlp-progress:25%/);
	assert.match(html, /dlp-doc-overview-due"><span>待结算<\/span><strong>MXN 33275/);
	assert.match(card(engine.deliveryNoteCard, { ...doc, is_return: 1 }), /dlp-sales-tone-danger">退货单/);
	const noise = engine.noiseFor(engine.CONFIGS["Delivery Note"], doc, []);
	assert.ok(noise.has("custom_crm_event_id") && noise.has("custom_crm_source_fingerprint") && noise.has("custom_crm_shipment_no"));
});

test("sales invoice card separates collected and outstanding amounts and flags due dates", () => {
	const doc = {
		customer_name: "Arabe shop", status: "Partly Paid", docstatus: 1, posting_date: "2026-12-01", due_date: "2026-12-05", currency: "MXN",
		grand_total: 95160, outstanding_amount: 65160, total_qty: 4760, remarks: "No Remarks",
		items: [{ sales_order: "SO-3", delivery_note: "DN-1" }, { sales_order: "SO-3" }, { sales_order: "SO-3" }],
	};
	const html = card(engine.salesInvoiceCard, doc);
	assert.match(html, /dlp-sales-tone-info">部分收款/);
	assert.match(html, /已收款<\/span><strong>MXN 30000/);
	assert.match(html, /dlp-doc-overview-due"><span>待收款<\/span><strong>MXN 65160/);
	assert.match(html, /逾期 2 天/);
	assert.match(html, /出库单 <b><a href="\/desk\/delivery-note\/DN-1">/);
	assert.doesNotMatch(html, /No Remarks|dlp-doc-overview-remark/);
	assert.doesNotMatch(card(engine.salesInvoiceCard, { ...doc, outstanding_amount: 0, status: "Paid" }), /逾期|dlp-doc-overview-due/, "paid invoices raise no due warning");
	assert.match(card(engine.salesInvoiceCard, { ...doc, status: "Overdue and Discounted" }), /dlp-sales-tone-danger">已逾期/);
});

test("payment entry card names the direction, accounts and allocated documents", () => {
	const doc = {
		party_type: "Customer", party_name: "Arabe shop", payment_type: "Receive", docstatus: 1, posting_date: "2026-12-06", reference_no: "TRX-1",
		received_amount: 30000, paid_to: "Bank - YMX", paid_to_account_currency: "MXN", party_account_currency: "MXN", total_allocated_amount: 30000, unallocated_amount: 0,
		references: [{ reference_doctype: "Sales Invoice", reference_name: "SINV-1", allocated_amount: 30000 }],
	};
	const html = card(engine.paymentEntryCard, doc);
	assert.match(html, /dlp-sales-tone-success">收款/);
	assert.match(html, /收款金额<\/span><strong>MXN 30000/);
	assert.match(html, /收款账户<\/span><strong>Bank - YMX/);
	assert.match(html, /<a class="dlp-doc-overview-chip" href="\/desk\/sales-invoice\/SINV-1">SINV-1<small>MXN 30000<\/small><\/a>/);
	assert.doesNotMatch(html, /dlp-doc-overview-due/);
	const pay = card(engine.paymentEntryCard, { ...doc, party_type: "Supplier", payment_type: "Pay", docstatus: 0, paid_amount: 12, paid_from: "Cash - YMX", paid_from_account_currency: "MXN", unallocated_amount: 12, references: [] });
	assert.match(pay, /dlp-sales-tone-warning">付款.*dlp-sales-tone-muted">草稿/);
	assert.match(pay, /付款账户<\/span><strong>Cash - YMX/);
	assert.doesNotMatch(pay, /核销单据|dlp-doc-overview-due/, "drafts are not flagged and empty reference lists are omitted");
	assert.equal(engine.paymentDirection({ party_type: "Supplier", payment_type: "Receive" }).label, "供应商退款");
	assert.match(card(engine.paymentEntryCard, { payment_type: "Internal Transfer", paid_from: "A", paid_to: "B", docstatus: 1 }), /<h3 title="A → B">A → B<\/h3>.*转入账户/);
});

test("purchase orders hide overseas cost technical fields but keep the human readable ones", () => {
	const noise = engine.noiseFor(engine.CONFIGS["Purchase Order"], { docstatus: 0 }, []);
	for (const field of ["custom_overseas_cost_payload_json", "custom_overseas_cost_result_hash", "custom_overseas_business_key", "custom_latingo_source_fingerprint"]) assert.ok(noise.has(field), field);
	for (const field of ["custom_overseas_total_cost_rmb", "custom_overseas_batch_no", "custom_oa_logistics_code"]) assert.ok(!noise.has(field), field);
	assert.ok(!engine.CONFIGS["Purchase Order"].card, "the procurement business view stays the summary for purchase documents");
});

test("noise hiding collapses emptied sections and respects kept sections", () => {
	const classes = node => ({
		set: new Set(), toggleClass(name, on) { on ? this.set.add(name) : this.set.delete(name); }, hasClass(name) { return this.set.has(name); }, ...node,
	});
	const fields = { a: { $wrapper: classes() }, b: { $wrapper: classes() } };
	const visible = { length: 1 }, empty = { length: 0 };
	const sections = [{ wrapper: classes({ find: () => empty }) }, { wrapper: classes({ find: () => visible }) }, { wrapper: classes({ find: () => empty }) }];
	sections[2].wrapper.set.add("keep-me");
	engine.hideNoise({ fields_dict: fields, layout: { sections } }, new Set(["a"]), ["keep-me"]);
	assert.ok(fields.a.$wrapper.hasClass("dlp-doc-noise") && !fields.b.$wrapper.hasClass("dlp-doc-noise"));
	assert.deepEqual(sections.map(section => section.wrapper.hasClass("dlp-doc-noise-section")), [true, false, false]);
});

test("the shared component is registered once and never edits documents", () => {
	const source = asset("public/js/doc_overview.js"), hooks = asset("hooks.py"), css = asset("public/css/doc_overview.css");
	assert.doesNotMatch(source, /set_df_property|toggle_display|frm\.set_value|frappe\.call|\.save\(/);
	assert.match(source, /__dlpDocOverviewInstalled/);
	assert.ok(hooks.indexOf("js/doc_overview.js") > hooks.indexOf("js/sales_order_status.js"), "the engine loads after the status helpers it uses");
	assert.ok(hooks.indexOf("js/doc_overview.js") < hooks.indexOf("doctype_js"), "it is a desk-wide asset, not a per-doctype script");
	assert.match(css, /\.dlp-doc-overview-chip\{/);
	assert.deepEqual(Object.keys(engine.CONFIGS).sort(), ["Delivery Note", "Payment Entry", "Purchase Invoice", "Purchase Order", "Purchase Receipt", "Sales Invoice"]);
});
