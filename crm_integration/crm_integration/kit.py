"""A kit is an immutable sales line, never a BOM or a stock posting."""
import hashlib
import json
import re
from decimal import Decimal

import frappe

MODE = "KIT_V1"
V2 = "KIT_V2"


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
		row.get("custom_kit") or row.get("custom_mes_route_scenario") in (MODE, V2)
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


def verify_components(kit, row):
	require_enabled()
	kind = kit.get("kind")
	plates = kit.get("plates")
	check(kind in ("SET", "PC", "TPU") and kit.get("entry") in ("PARTS", "CUSTOM"))
	check(type(kit.get("quantity")) is int and kit["quantity"] > 0 and kit["quantity"] == Decimal(str(row.get("qty"))))
	check(type(kit.get("quote_version")) is int and kit["quote_version"] > 0 and not kit.get("quote_only"))
	check(isinstance(plates, list) and bool(kit.get("shell_item")) == (kind != "PC")
		and bool(kit.get("plate_item")) == (kind != "TPU"))
	if kind == "SET":
		check(kit.get("set_qty") == kit["quantity"] and 1 <= len(plates) == kit.get("plates_per_set") <= 10)
		if kit["entry"] == "PARTS":
			check(len(plates) == 1 and not plates[0].get("print") and plates[0].get("fit") == "NONE")
		sale = kit["sku"]
	else:
		check(kit["entry"] == "PARTS" and len(plates) == int(kind == "PC") and "set_qty" not in kit)
		sale = kit.get("plate_item" if kind == "PC" else "shell_item")
	check(sale == kit.get("sales_sku") == row.get("item_code"))
	cents = kit.get("shell_cents")
	check(type(cents) is int and (cents == 0 if kind == "PC" else cents > 0))
	for part in plates:
		check(type(part.get("cents")) is int and part["cents"] > 0)
		check(part.get("fit") in ("NONE", "RING", "STAND")
			and len(part.get("accessories") or []) == int(part["fit"] != "NONE"))
		cents += part["cents"]
	check(Decimal(str(kit["price_mxn"])) * 100 == cents)


def verify(doc):
	receipt = decode(doc.get("custom_kit_receipt"))
	check(doc.get("currency") == "MXN" and len(receipt) == len(doc.get("items")))
	result = {}
	seen = set()
	for row in doc.get("items"):
		key = row.get("custom_crm_order_item_id")
		kit = decode(row.get("custom_kit"))
		check(key and key not in result and row.get("custom_mes_route_scenario") in (MODE, V2))
		check(kit.get("schema_version") == row.get("custom_mes_route_scenario") and kit.get("kit_id") and kit["kit_id"] not in seen)
		seen.add(kit["kit_id"])
		digest = hashlib.sha256(encode({k: v for k, v in kit.items() if k != "digest"}).encode()).hexdigest()
		check(digest == kit.get("digest") == receipt.get(key))
		check(re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", kit.get("sku") or ""))
		check(Decimal(kit["price_mxn"]) == Decimal(str(row.get("rate"))) > 0)
		check(all(kit.get(k) for k in ("shop_line_id", "template_id", "template_revision", "revision", "die_revision")))
		if kit["schema_version"] == V2:
			verify_components(kit, row)
		else:
			check(kit["sku"] == row.get("item_code") and kit.get("shell_item") and kit.get("plate_item"))
			check(type(kit.get("set_qty")) is int and kit["set_qty"] > 0 and kit["set_qty"] == Decimal(str(row.get("qty"))))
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
	check(len({(k["schema_version"], k.get("entry"), k.get("quote_version")) for k in result.values()}) == 1)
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
		materials.update(kit[key] for key in ("shell_item", "plate_item") if kit.get(key))
		for plate in kit["plates"]:
			materials.update(plate["accessories"])
		row["custom_kit"] = encode(kit)
	if frappe.conf.get("alterna_kit_enabled") == 1:
		check(all(isinstance(code, str) and code and not code.upper().startswith(("TEST-", "UAT-"))
			for code in [*materials, *(k["die_revision"] for k in kits.values()), *(k["sku"] for k in kits.values())]))
		check(not payload.get("test_only") and all(k.get("shell_item") != k.get("plate_item") for k in kits.values()))
	active = frappe.get_all("Item", filters={"name": ["in", list(materials)], "disabled": 0, "is_stock_item": 1}, pluck="name")
	check(set(active) == materials)
	sales = {k["sales_sku"] for k in kits.values() if k["schema_version"] == V2}
	if sales:
		check(sales == set(frappe.get_all("Item", filters={"name": ["in", list(sales)], "disabled": 0,
			"is_sales_item": 1}, pluck="name")))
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


@frappe.whitelist(methods=["GET"])
def artwork(order, row, slot, download="0"):
	"""Read a single authorized, approved plate. Never accept a URL, attachment id or digest from a browser."""
	import requests
	from werkzeug.wrappers import Response
	from crm_integration.crm_integration import sales_order

	require_enabled()
	check(isinstance(order, str) and bool(order) and isinstance(row, str) and bool(row))
	check(re.fullmatch(r"[1-9]|10", str(slot)) and str(download) in ("0", "1"))
	doc = frappe.get_doc("Sales Order", order)
	doc.check_permission("read")
	check(doc.docstatus == 1 and doc.get("custom_crm_order_no") and doc.get("custom_kit_receipt"))
	line = next((item for item in doc.get("items") if item.get("name") == row), None)
	check(line)
	key = line.get("custom_crm_order_item_id")
	kit = verify(doc)[key]
	check(int(slot) <= len(kit["plates"]))
	plate = kit["plates"][int(slot) - 1]
	check(plate["print"])
	url = sales_order.get_crm_status_api_url().rstrip("/")
	check(url.endswith("/external/receive/status"))
	try:
		response = requests.post(url.removesuffix("status") + "kit-artwork",
			headers={"X-API-Key": sales_order.get_crm_status_api_key()},
			json={"erpOrderId": doc.name, "crmOrderNo": doc.get("custom_crm_order_no"),
				"crmOrderItemId": key, "proofId": plate["proof_id"], "digest": kit["digest"]},
			verify=sales_order.get_crm_status_api_verify_ssl(), timeout=(4, 20), allow_redirects=False)
	except requests.RequestException:
		frappe.throw(frappe._("Original image unavailable. Try again later."))
	data = response.content
	check(response.status_code == 200 and hashlib.sha256(data).hexdigest() == plate["source_sha256"])
	if data.startswith(b"\x89PNG\r\n\x1a\n"):
		ext, mime = "png", "image/png"
	elif data.startswith(b"\xff\xd8\xff"):
		ext, mime = "jpg", "image/jpeg"
	elif data.startswith(b"RIFF") and data[8:12] == b"WEBP":
		ext, mime = "webp", "image/webp"
	else:
		frappe.throw(frappe._("Invalid image format"))
	disposition = "attachment" if str(download) == "1" else "inline"
	filename = re.sub(r"[^A-Za-z0-9_.-]", "_", f"{doc.name}-{line.get('idx')}-{slot}.{ext}")
	return Response(data, content_type=mime, headers={
		"Content-Disposition": f'{disposition}; filename="{filename}"',
		"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
		"Cross-Origin-Resource-Policy": "same-origin",
	})
