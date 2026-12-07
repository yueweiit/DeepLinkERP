// Read-only summary of the loaded document; it never saves, fetches or changes field properties.
(function (root, factory) {
	const status = root.DeepLinkERPSalesStatus || (typeof require === "function" ? require("./sales_order_status.js") : null);
	const api = factory(root, status);
	if (typeof module === "object" && module.exports) module.exports = api;
	root.DeepLinkERPSalesOverview = api;
	if (root.frappe?.ui?.form) api.install(root);
})(typeof globalThis !== "undefined" ? globalThis : this, function (root, salesStatus) {
	"use strict";
	const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
	const translate = text => (typeof root.__ === "function" ? root.__(text) : text);
	const defaultMoney = (value, currency) => typeof root.format_currency === "function" ? root.format_currency(value, currency) : `${currency ? `${currency} ` : ""}${(Number(value) || 0).toFixed(2)}`;
	const defaultDate = value => root.frappe?.datetime?.str_to_user?.(value) || value;
	const percent = value => `${Math.round(Math.min(Math.max(Number(value) || 0, 0), 100))}%`;

	// CRM bookkeeping fields only carry information once the CRM has written to them.
	const NOISE = {
		custom_crm_order_id: value => !value,
		custom_crm_approval_round: value => !Number(value),
		custom_crm_revision: value => !Number(value),
		custom_crm_production_started: value => !Number(value),
		custom_crm_production_milestone: value => !value || value === "NOT_STARTED",
	};
	const noiseFields = doc => Object.keys(NOISE).filter(field => NOISE[field](doc[field]));

	// After submission values no longer change, so zero amounts and unticked boxes only repeat defaults.
	const KEEP_WHEN_ZERO = new Set(["grand_total", "rounded_total", "total", "net_total", "total_qty", "advance_paid", "custom_china_settled_amount"]);
	const NUMERIC = new Set(["Currency", "Float", "Int", "Percent"]);
	function settledNoiseFields(doc, controls) {
		if (doc.docstatus === 0) return [];
		return controls.filter(({ fieldname, fieldtype, status }) => status === "Read" && !KEEP_WHEN_ZERO.has(fieldname)
			&& (NUMERIC.has(fieldtype) || fieldtype === "Check") && !Number(doc[fieldname])).map(control => control.fieldname);
	}

	function overviewHTML(doc, options = {}) {
		const t = options.translate || translate, money = options.money || defaultMoney, date = options.date || defaultDate;
		const currency = doc.currency, total = Number(doc.rounded_total || doc.grand_total) || 0, received = Number(doc.advance_paid) || 0;
		const state = salesStatus.businessState(doc), group = salesStatus.financialGroup(doc.custom_process_status);
		const hint = salesStatus.deliveryHint(doc, options.today, t);
		const items = doc.items || [], submitted = doc.docstatus === 1;
		const metric = (label, value, extra = "") => `<div class="dlp-sales-overview-metric${extra}"><span>${esc(t(label))}</span><strong>${value}</strong></div>`;
		const metrics = [
			metric("订单金额", money(total, currency), " dlp-sales-overview-primary"),
			submitted || received ? metric("已收预付", money(received, currency)) : "",
			submitted ? metric("待收金额", money(Math.max(total - received, 0), currency), total - received > 0.005 ? " dlp-sales-overview-due" : "") : "",
			metric("交付日期", `${esc(doc.delivery_date ? date(doc.delivery_date) : "—")}${hint ? `<small class="dlp-sales-due dlp-sales-tone-${hint.tone}">${esc(hint.label)}</small>` : ""}`),
			submitted ? metric("交付 / 开票", `<span class="dlp-sales-overview-progress" style="--dlp-progress:${percent(doc.per_delivered)}"></span>${percent(doc.per_delivered)}<small>${esc(t("开票"))} ${percent(doc.per_billed)}</small>`) : "",
		].join("");
		const tags = [
			`<span class="dlp-sales-state dlp-sales-tone-${state.tone}">${esc(t(state.label))}</span>`,
			group ? `<span class="dlp-sales-state dlp-sales-tone-${salesStatus.financialTone(doc.custom_process_status)}">${esc(t(salesStatus.financialLabel(doc.custom_process_status)))}</span>` : "",
		].join("");
		const refs = [
			doc.custom_crm_order_no ? `<span>${esc(t("CRM 单号"))} <b>${esc(doc.custom_crm_order_no)}</b></span>` : "",
			doc.transaction_date ? `<span>${esc(t("下单"))} <b>${esc(date(doc.transaction_date))}</b></span>` : "",
			doc.po_no ? `<span>${esc(t("客户单号"))} <b>${esc(doc.po_no)}</b></span>` : "",
			`<span>${esc(t("产品"))} <b>${esc(t("{0} 项 · {1} 件").replace("{0}", items.length).replace("{1}", (Number(doc.total_qty) || 0).toLocaleString(undefined, { maximumFractionDigits: 3 })))}</b></span>`,
		].join("");
		const remark = String(doc.custom_remark || "").trim();
		return `<div class="dlp-sales-overview-head"><div class="dlp-sales-overview-title"><h3 title="${esc(doc.customer_name || doc.customer)}">${esc(doc.customer_name || doc.customer || "—")}</h3>${tags}</div><div class="dlp-sales-overview-refs">${refs}</div></div><div class="dlp-sales-overview-metrics">${metrics}</div>${remark ? `<p class="dlp-sales-overview-remark"><span>${esc(t("备注"))}</span>${esc(remark)}</p>` : ""}`;
	}

	function render(frm) {
		const page = frm.layout?.page;
		if (!page?.length) return;
		let card = page.children(".dlp-sales-overview");
		const show = !frm.doc.__islocal && !frm.doctype_layout;
		if (!show) return card.remove();
		if (!card.length) {
			card = root.$('<section class="dlp-sales-overview"><div class="dlp-sales-overview-body"></div><div class="dlp-sales-overview-links" hidden></div></section>').attr("aria-label", translate("订单概览")).prependTo(page);
			card.find(".dlp-sales-overview-links").append(root.$('<span class="dlp-sales-overview-links-label"></span>').text(translate("收付款")));
		}
		card.children(".dlp-sales-overview-body").html(overviewHTML(frm.doc));
		adoptPaymentLinks(frm);
		hideNoise(frm);
	}

	function hideNoise(frm) {
		const controls = Object.values(frm.fields_dict).map(control => ({ fieldname: control.df?.fieldname, fieldtype: control.df?.fieldtype, status: control.disp_status }));
		const noise = new Set([...noiseFields(frm.doc), ...settledNoiseFields(frm.doc, controls)]);
		for (const [fieldname, control] of Object.entries(frm.fields_dict)) control.$wrapper?.toggleClass?.("dlp-sales-noise", noise.has(fieldname));
		// Frappe only collapses sections whose controls it hid itself.
		for (const section of frm.layout?.sections || []) {
			const wrapper = section.wrapper;
			if (!wrapper?.find || wrapper.hasClass("dlp-sales-order-header") || wrapper.hasClass("dlp-sales-items-first")) continue;
			wrapper.toggleClass("dlp-sales-noise-section", !wrapper.find(".frappe-control:not(.hide-control):not(.dlp-sales-noise)").length);
		}
	}

	// crm_integration re-inserts its Payment Entry link after the customer section on every refresh;
	// keep it in the overview so it does not land between the header and the items.
	function adoptPaymentLinks(frm) {
		const layout = frm.layout?.wrapper?.[0];
		const move = () => {
			const slot = root.$(layout).find(".dlp-sales-overview-links").first();
			if (!slot.length) return;
			const stray = root.$(layout).find(".crm-payment-entry-link-wrapper").filter((_, node) => !slot[0].contains(node));
			if (stray.length) {
				slot.find(".crm-payment-entry-link-wrapper").remove();
				slot.append(stray.last());
				stray.not(stray.last()).remove();
			}
			slot.prop("hidden", !slot.find(".crm-payment-entry-link-wrapper").length);
		};
		move();
		if (layout && !frm.dlp_payment_links_observer && typeof root.MutationObserver === "function") {
			frm.dlp_payment_links_observer = new root.MutationObserver(records => {
				if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.classList?.contains("crm-payment-entry-link-wrapper")))) move();
			});
			frm.dlp_payment_links_observer.observe(layout, { childList: true, subtree: true });
		}
	}

	function install(scope) {
		const handlers = { refresh: render, after_save: render };
		for (const field of ["customer_name", "delivery_date", "grand_total", "rounded_total", "advance_paid", "custom_crm_order_no", "po_no", "custom_remark"]) handlers[field] = render;
		scope.frappe.ui.form.on("Sales Order", handlers);
	}

	return { overviewHTML, noiseFields, settledNoiseFields, render, install, NOISE, KEEP_WHEN_ZERO };
});
