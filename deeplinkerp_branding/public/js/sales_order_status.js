(function (root, factory) {
	const api = factory(root);
	if (typeof module === "object" && module.exports) module.exports = api;
	root.DeepLinkERPSalesStatus = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
	"use strict";
	const financialGroups = { pending: ["Pending Deposit Confirmation", "Deposit Confirmation Processing"], approved: ["Pending Production", "Pending Final Payment", "Deliverable", "Partially Delivered", "Completed"], rejected: ["Rejected"] };
	const financialLabels = { pending: "待财务审核", approved: "已放行生产", rejected: "已驳回" };
	const statusLabels = { "Pending Confirmation": "待确认", "Pending Deposit Confirmation": "待财务放行", "Deposit Confirmation Processing": "CRM/MES 同步中", "Pending Production": "生产已放行", "Pending Final Payment": "待尾款确认", "Deliverable": "可发货", "Partially Delivered": "部分发货", "Completed": "已完成", "Rejected": "已驳回", "Cancelled": "已取消", "Closed": "已关闭" };
	const orderStatusLabels = { Draft: "草稿", "To Deliver and Bill": "待交付及开票", "To Bill": "待开票", "To Deliver": "待交付", Completed: "已完成", Cancelled: "已取消", Closed: "已关闭", "On Hold": "已暂停" };
	const processTones = { "Pending Confirmation": "warning", "Pending Deposit Confirmation": "warning", "Deposit Confirmation Processing": "info", "Pending Production": "info", "Pending Final Payment": "warning", "Deliverable": "success", "Partially Delivered": "info", "Completed": "success", "Rejected": "danger", "Cancelled": "muted", "Closed": "muted" };
	const orderTones = { Draft: "muted", "To Deliver and Bill": "info", "To Bill": "info", "To Deliver": "info", Completed: "success", Cancelled: "muted", Closed: "muted", "On Hold": "warning" };
	const financialTones = { pending: "warning", approved: "success", rejected: "danger" };
	const TERMINAL = ["Draft", "Cancelled", "Closed", "On Hold", "Completed"];
	const DUE_SOON_DAYS = 3;

	const financialGroup = value => Object.keys(financialGroups).find(group => financialGroups[group].includes(value));
	const financialLabel = value => financialLabels[financialGroup(value)] || "—";
	const financialTone = value => financialTones[financialGroup(value)] || "muted";

	function businessState(doc) {
		if (doc.status === "Cancelled" && doc.custom_process_status === "Rejected") return { label: "已驳回", tone: "danger" };
		if (TERMINAL.includes(doc.status) || !statusLabels[doc.custom_process_status]) return { label: orderStatusLabels[doc.status] || doc.status || "—", tone: orderTones[doc.status] || "muted" };
		return { label: statusLabels[doc.custom_process_status], tone: processTones[doc.custom_process_status] || "info" };
	}

	function today() {
		return root.frappe?.datetime?.get_today?.() || new Date().toISOString().slice(0, 10);
	}

	function daysUntil(date, from = today()) {
		const target = Date.parse(`${String(date || "").slice(0, 10)}T00:00:00Z`), start = Date.parse(`${String(from || "").slice(0, 10)}T00:00:00Z`);
		return Number.isFinite(target) && Number.isFinite(start) ? Math.round((target - start) / 86400000) : null;
	}

	function awaitingDelivery(doc) {
		return doc.docstatus !== 2 && !TERMINAL.includes(doc.status) && !(Number(doc.per_delivered) >= 100) && doc.custom_process_status !== "Rejected";
	}

	// Only open orders are flagged; a finished order's past date is history, not a warning.
	function deliveryHint(doc, from = today(), translate = text => text) {
		return doc.delivery_date && awaitingDelivery(doc) ? dateHint(doc.delivery_date, from, translate) : null;
	}

	function dateHint(date, from = today(), translate = text => text) {
		const days = daysUntil(date, from);
		if (days === null || days > DUE_SOON_DAYS) return null;
		if (days < 0) return { tone: "danger", days, label: translate("逾期 {0} 天").replace("{0}", -days), short: translate("逾期{0}天").replace("{0}", -days) };
		if (days === 0) return { tone: "warning", days, label: translate("今天到期"), short: translate("今天") };
		return { tone: "warning", days, label: translate("{0} 天后到期").replace("{0}", days), short: translate("{0}天后").replace("{0}", days) };
	}

	return { financialGroups, financialLabels, statusLabels, orderStatusLabels, financialGroup, financialLabel, financialTone, businessState, daysUntil, deliveryHint, dateHint, awaitingDelivery, today, DUE_SOON_DAYS };
});
