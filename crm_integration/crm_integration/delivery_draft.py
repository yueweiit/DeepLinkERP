"""CRM registration only. No posting, stock planning, order completion or finance release."""
from contextlib import nullcontext

import frappe
from frappe import _
from frappe.utils import flt

from . import delivery_note as native
from .api import get_shipment_request_payload
from .auth import validate_crm_api_user


@frappe.whitelist(methods=["POST"])
def create_delivery_note(shipment=None):
	validate_crm_api_user()
	return register(get_shipment_request_payload(shipment), write=True)


@frappe.whitelist(methods=["POST"])
def verify_delivery_note(shipment=None):
	validate_crm_api_user()
	return register(get_shipment_request_payload(shipment), write=False)


def conflict(reason):
	native.throw_crm_shipment_identity_conflict(reason)


def _get_order(name, write):
	return frappe.get_doc("Sales Order", name, for_update=write)


def _target(master, payload, write):
	"""Use the same agency route, original row keys and shipment identity as legacy shipments."""
	from deeplinkerp_branding.services.lemos_shipping import _part_rows

	event = payload[native.CRM_SHIPMENT_FIELD]
	key = native.crm_shipment_fingerprint([event])
	record = frappe.db.get_value("Agency Shipment Route", key, ["sales_order", "source_key", "documents"],
		as_dict=True, for_update=write)
	if record and (record.sales_order != master.name or record.source_key != native.get_crm_shipment_source_fingerprint(payload)):
		conflict(_("代发记录与本次 CRM 来源不符。"))
	if master.get("custom_factory_residual") and native.get_delivery_note_by_crm_shipment_no(event, for_update=write):
		if record:
			conflict(_("原单和代发记录重复，请核对。"))
		return master, payload, None
	if not master.get("custom_delegated_fulfilment"):
		if record:
			conflict(_("本批已有工厂代发记录，不能在原单重新建单。"))
		return master, payload, None
	names = frappe.db.sql("SELECT name FROM `tabSales Order` WHERE custom_factory_parent=%s "
		"AND docstatus=1 ORDER BY name" + (" FOR UPDATE" if write else ""), (master.name,))
	orders = [_get_order(name, write) for (name,) in names]
	grouped = _part_rows(master, orders, _rows(payload))
	if len(grouped) != 1:
		conflict(_("出库明细必须唯一对应一张工厂子单。"))
	order = next(o for o in orders if o.name in grouped)
	shipment = "factory-" + native.crm_shipment_fingerprint([event, order.company])
	action = dict(payload, sales_order=order.name, items=grouped[order.name], custom_crm_shipment_no=shipment)
	action.pop("custom_crm_order_no", None)
	return order, action, (key, record)


def _rows(payload):
	rows = []
	for item in payload["items"]:
		identity = item.get("custom_crm_order_item_id")
		if not identity or not item.get("item_code"):
			frappe.throw(_("缺少 CRM 订单明细编号或物料。"))
		rows.append(dict(item, crm_order_item_id=str(identity)))
	return rows


def _validate_balance(order, allocations, write):
	# Native delivered_qty excludes open drafts. Serialize all batches against the locked order.
	reserved = frappe.db.sql("""SELECT i.so_detail, i.qty FROM `tabDelivery Note Item` i
		JOIN `tabDelivery Note` d ON d.name=i.parent
		WHERE i.against_sales_order=%s AND d.docstatus=0 AND d.is_return=0 AND i.qty>0"""
		+ (" FOR UPDATE" if write else ""), (order.name,))
	totals = native.get_allocation_qty_by_sales_order_item(allocations)
	for row, qty in reserved:
		totals[row] = totals.get(row, 0) + flt(qty)
	for item in order.get("items", []):
		if flt(totals.get(item.name, 0) + flt(item.delivered_qty) - flt(item.qty), 9) > 0:
			conflict(_("含已有草稿的出库数量超过原单明细数量。"))


def register(request, *, write):
	payload = native.normalize_crm_shipment_payload(request)
	native.validate_crm_shipment_payload(payload)
	if native.is_strict_crm_shipment(payload) or payload.get("_crm_order_items"):
		frappe.throw(_("登记接口不支持补库、补单或回放参数。"))
	event = payload[native.CRM_SHIPMENT_FIELD]
	for field in ("registration_org", "registration_event", "registration_company", "sales_order", "custom_crm_order_no"):
		if not isinstance(payload.get(field), str) or not payload[field].strip() or len(payload[field]) > 120:
			frappe.throw(_("缺少有效的出库标识或公司。"))
	with (native.crm_shipment_lock(event) if write else nullcontext()):
		master = _get_order(payload["sales_order"], write)
		from crm_integration.crm_integration.kit import guard
		guard(master)
		if master.docstatus != 1 or master.get("custom_crm_order_no") != payload["custom_crm_order_no"]:
			conflict(_("ERP 原单未提交或与 CRM 订单不匹配。"))
		key = "factory-" + native.crm_shipment_fingerprint([event])
		with (native.crm_shipment_lock(key) if write else nullcontext()):
			order, action, agency = _target(master, payload, write)
			return _resolve(master, order, payload, action, agency, write)


def _resolve(master, order, payload, action, agency, write):
	from crm_integration.crm_integration.shipment_statement import _check_match
	from deeplinkerp_branding.services.factory_posting import posting_company

	event = payload[native.CRM_SHIPMENT_FIELD]
	company = posting_company(order)
	if not native.is_crm_integration_enabled(order.company) or company != payload["registration_company"]:
		conflict(_("ERP 实际发货公司与产品所属业务单元不一致或未启用集成。"))
	shipment = action[native.CRM_SHIPMENT_FIELD]
	marker = "register-only:" + payload["registration_event"]
	names = frappe.db.sql("""SELECT name, custom_crm_shipment_no FROM `tabDelivery Note`
		WHERE custom_crm_shipment_no IN (%s,%s) OR custom_crm_batch_no=%s OR custom_crm_event_id=%s""",
		(event, shipment, event, marker))
	if len(names) > 1 or (names and names[0][1] != shipment):
		conflict(_("该批次已在另一条发货路径建单，请核对。"))
	# The current read on the indexed shipment key also sees a concurrent winner after a lock wait.
	dn = native.get_delivery_note_by_crm_shipment_no(shipment, for_update=write)
	if names and (not dn or names[0][0] != dn.name):
		conflict(_("当前出库单信息已改变。"))
	if agency and agency[1]:
		if not dn or frappe.parse_json(agency[1].documents).get("documents") != [dn.name]:
			conflict(_("代发记录指向的出库单与批次不匹配。"))
	if dn and (dn.docstatus == 2 or dn.is_return or (dn.get("custom_crm_event_id") and
		(dn.custom_crm_event_id != marker or dn.get("custom_crm_source_organization") != payload["registration_org"]))):
		conflict(_("本批已取消、退货或已绑定其他事件。"))
	if dn and agency and not dn.get("custom_crm_event_id"):
		# Legacy factory documents fingerprinted the pre-mapping request, without the row alias.
		from deeplinkerp_branding.services.lemos_shipping import _part_rows
		legacy = _part_rows(master, [order], payload["items"])
		native.validate_crm_persisted_source(dn, dict(action, items=legacy[order.name]))
	else:
		native.validate_crm_persisted_source(dn, action)
	allocations = native.allocate_crm_shipment_items(order, action["items"] if agency else _rows(payload), dn, strict=True)
	blockers = []
	for entry in allocations:
		entry.warehouse = native.resolve_crm_shipment_warehouse(order, entry, blockers, strict=True)
	if blockers:
		frappe.throw("\n".join(blockers))
	replay = bool(dn)
	header = dict(crm_shipment_no=event, company=company, sales_order=master.name, fulfillment_order=order.name,
		registration_event=payload["registration_event"], registration_org=payload["registration_org"])
	if not dn:
		if any(so.get("custom_process_status") not in native.DRAFT_ALLOWED_STATUSES for so in (master, order)):
			frappe.throw(_("订单尚未完成订金确认或当前状态不允许建单。"))
		if order.status in ("On Hold", "Closed", "Completed", "Cancelled") or master.status in ("Closed", "Completed", "Cancelled"):
			frappe.throw(_("该销售订单当前不能办理出库。"))
		_validate_balance(order, allocations, write)
		if not write:
			return dict(header, status="missing", stock_updated=False)
		dn = native.make_crm_delivery_note(order, action, allocations, registration=payload)
		if dn.docstatus != 0 or dn.get("custom_crm_event_id") != marker:
			conflict(_("未正确保存出库登记草稿。"))
		if agency:
			doc = frappe.get_doc(dict(doctype="Agency Shipment Route", sales_order=master.name,
				source_key=native.get_crm_shipment_source_fingerprint(payload),
				documents=frappe.as_json(dict(documents=[dn.name], register_only=True))))
			doc.insert(set_name=agency[0], ignore_permissions=True)
	_check_match(dn, order)
	native.validate_crm_delivery_note_identity(dn, order, allocations)
	posted = bool(frappe.db.exists("Stock Ledger Entry", dict(voucher_type="Delivery Note", voucher_no=dn.name, is_cancelled=0)))
	if (dn.docstatus == 1) != posted or dn.get("custom_crm_stock_supplement"):
		conflict(_("库存流水与单据状态不一致，请人工核对。"))
	if write and not replay:
		from deeplinkerp_branding.services.sales_shipment_status import record_registration

		# Use the original batch on both orders, never the factory transport key.
		record_registration(master, {event: dn.total_qty})
		if order.name != master.name:
			record_registration(order, {event: dn.total_qty})
	return dict(header, name=dn.name, status="success" if posted else "draft", docstatus=dn.docstatus,
		stock_updated=posted, idempotent_replay=replay, supplement_ids=[])
