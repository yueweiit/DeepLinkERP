"""KIT_V1 is an immutable sales line, never a BOM or a stock posting."""
import hashlib
import json
import re
from decimal import Decimal

import frappe

MODE = "KIT_V1"


def require_test():
	if frappe.conf.get("alterna_kit_test") != 1 or not frappe.local.site.endswith(".localhost"):
		frappe.throw("自由组合只允许在隔离测试站点使用")


def require_enabled():
	if frappe.conf.get("alterna_kit_enabled") != 1:
		require_test()


def install_test_fields():
	require_test()
	install_fields()


def install_fields():
	"""Explicit bench execute. Add missing kit fields only, never change an existing field."""
	require_enabled()
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	fields = {}
	for dt, key, kind in [
		("Sales Order", "custom_kit_receipt", "Long Text"),
		("Sales Order Item", "custom_kit", "Long Text"),
		("Sales Order Item", "custom_mes_route_scenario", "Data"),
	]:
		existing = frappe.get_meta(dt).get_field(key)
		if existing and (existing.fieldtype != kind or (kind == "Long Text" and not existing.read_only)):
			frappe.throw("组合字段定义冲突 " + dt + "." + key)
		if not existing:
			fields.setdefault(dt, []).append(dict(fieldname=key, fieldtype=kind, label=key,
				no_copy=1, read_only=1, insert_after="customer" if dt == "Sales Order" else "item_code"))
	if fields:
		create_custom_fields(fields)
	return sorted(key["fieldname"] for rows in fields.values() for key in rows)


def marked(doc):
	return bool(doc.get("custom_kit_receipt") or doc.get("kit_receipt") or any(
		row.get("custom_kit") or row.get("custom_mes_route_scenario") == MODE
		for row in doc.get("items") or []))


def guard(doc):
	if marked(doc):
		frappe.throw("自由组合尚未开放改单、生产放行或出库 / Kit sin habilitar para producción o salida")


def encode(data):
	return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def check(condition):
	if not condition:
		frappe.throw("组合明细、价格、图稿或版本不一致，请核对 CRM 原单")


def decode(raw):
	if isinstance(raw, str):
		raw = json.loads(raw)
	check(isinstance(raw, dict) and raw)
	return raw


def verify(doc):
	receipt = decode(doc.get("custom_kit_receipt"))
	check(doc.get("currency") == "MXN" and len(receipt) == len(doc.get("items")))
	result = {}
	seen = set()
	for row in doc.get("items"):
		key = row.get("custom_crm_order_item_id")
		kit = decode(row.get("custom_kit"))
		check(key and key not in result and row.get("custom_mes_route_scenario") == MODE)
		check(kit.get("schema_version") == MODE and kit.get("kit_id") and kit["kit_id"] not in seen)
		seen.add(kit["kit_id"])
		digest = hashlib.sha256(encode({k: v for k, v in kit.items() if k != "digest"}).encode()).hexdigest()
		check(digest == kit.get("digest") == receipt.get(key))
		check(kit.get("sku") == row.get("item_code") and kit["sku"].startswith("NDN4030"))
		check(type(kit.get("set_qty")) is int and kit["set_qty"] > 0 and kit["set_qty"] == Decimal(str(row.get("qty"))))
		check(Decimal(kit["price_mxn"]) == Decimal(str(row.get("rate"))) > 0)
		check(all(kit.get(k) for k in ("shop_line_id", "template_id", "template_revision", "revision",
			"shell_item", "plate_item", "die_revision")))
		check(isinstance(kit.get("plates"), list) and 1 <= len(kit["plates"]) == kit.get("plates_per_set") <= 10)
		for slot, plate in enumerate(kit["plates"], 1):
			check(plate.get("slot") == slot and type(plate.get("print")) is bool)
			check(isinstance(plate.get("accessories"), list) and len(plate["accessories"]) <= 1)
			if plate["print"]:
				check(re.fullmatch("[0-9a-f]{64}", plate.get("source_sha256", "")))
				check(plate.get("proof_id") == f"{kit['kit_id']}-{slot}")
				for k, low, high in (("zoom", 100, 300), ("x", 0, 100), ("y", 0, 100)):
					check(type(plate.get(k)) is int and low <= plate[k] <= high)
			else:
				check(not plate.get("source_sha256"))
		result[key] = kit
	return result


def prepare(payload):
	require_enabled()
	check(not payload.get("crm_historical_replay"))
	receipt = payload.pop("kit_receipt", None)
	check(isinstance(receipt, dict))
	payload["custom_kit_receipt"] = encode(receipt)
	kits = verify(payload)
	materials = set()
	for row in payload["items"]:
		kit = kits[row["custom_crm_order_item_id"]]
		materials.update([kit["shell_item"], kit["plate_item"]])
		for plate in kit["plates"]:
			materials.update(plate["accessories"])
		row["custom_kit"] = encode(kit)
	if frappe.conf.get("alterna_kit_enabled") == 1:
		check(all(isinstance(code, str) and code and not code.upper().startswith("TEST-")
			for code in [*materials, *(k["die_revision"] for k in kits.values())]))
		check(not payload.get("test_only") and all(k["shell_item"] != k["plate_item"] for k in kits.values()))
	active = frappe.get_all("Item", filters={"name": ["in", list(materials)], "disabled": 0, "is_stock_item": 1}, pluck="name")
	check(set(active) == materials)
	return receipt


def acknowledge(payload, response, receipt):
	doc = frappe.get_doc("Sales Order", response["name"])
	check(doc.get("customer") == payload["customer"] and doc.docstatus == 1)
	check(doc.get("custom_crm_order_no") == payload.get("custom_crm_order_no"))
	check(str(doc.get("delivery_date")) == str(payload.get("delivery_date")))
	check(doc.get("custom_process_status") == "Pending Deposit Confirmation")
	check(receipt == decode(doc.get("custom_kit_receipt")))
	verify(doc)
	return {**response, "kit_receipt": receipt}
