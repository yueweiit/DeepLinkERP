"""Run inside a disposable, network-isolated kit.localhost bench. No network or MES service required."""
import json
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

import frappe

from crm_integration.crm_integration import api, kit, sales_order


def rejected(op, *args):
	try:
		op(*args)
	except frappe.ValidationError:
		return
	raise AssertionError("unexpected acceptance")


def run(directory, phase):
	kit.require_test()
	if frappe.local.site != "kit.localhost" or phase not in ("A", "B"):
		raise RuntimeError("requires a dedicated local UAT site and phase A or B")
	data = json.loads((Path(directory) / f"erp-{phase}.json").read_text())
	no = data["custom_crm_order_no"]
	if data["company"] != "Alterna UAT" or no not in ("KIT-SHOP-" + phase, "KIT-UI-" + phase):
		raise RuntimeError("expected a synthetic test order")
	with patch("requests.sessions.Session.send", side_effect=AssertionError("outgoing request")):
		rejected(api.create_and_submit_sales_order, deepcopy(data))
		bad = deepcopy(data)
		bad["items"][0]["custom_kit"]["plates"][0]["slot"] = 0
		rejected(api.create_and_submit_kit_sales_order, bad)
		assert not api.get_kit_sales_order_state("KIT-ABSENT-" + phase).get("effectiveErpOrderId")
		result = api.create_and_submit_kit_sales_order(deepcopy(data))
		assert result["kit_receipt"] == data["kit_receipt"]
		frappe.db.commit()
		again = api.create_and_submit_kit_sales_order(deepcopy(data))
		assert api.get_kit_sales_order_state(no)["effectiveErpOrderId"] == result["name"]
		assert again["name"] == result["name"] and again["idempotent_replay"]
		doc = frappe.get_doc("Sales Order", result["name"])
		assert doc.docstatus == 1 and doc.get("custom_process_status") == "Pending Deposit Confirmation"
		assert (doc.total_qty, doc.grand_total) == ((100, 2740) if phase == "A" else (150, 5265))
		rejected(sales_order.run_confirm_deposit_sync, doc)
		rejected(sales_order.push_sales_order_to_mes, doc)
		packet = sales_order.build_mes_sales_order_payload(doc)
		assert packet["test_only"] and packet["triggered_by"] == "kit_preview"
		assert packet["data"]["items"][0]["kit"] == data["items"][0]["custom_kit"]
		assert frappe.db.count("Sales Order", {"custom_crm_order_no": no}) == 1

		# The same pilot SKU must still support ordinary purchases. Roll back only this local probe.
		standard = deepcopy(data)
		standard.pop("kit_receipt")
		line = standard["items"][0]
		line.pop("custom_kit")
		line.pop("custom_mes_route_scenario")
		rejected(api.create_and_submit_sales_order, deepcopy(standard))
		frappe.db.savepoint("ordinary_order")
		try:
			standard.update(custom_crm_order_no="UAT-PLAIN-" + phase, custom_odt="PLAIN-" + phase)
			line["custom_crm_order_item_id"] = "PLAIN-ROW-" + phase
			normal = api.create_and_submit_sales_order(standard)
			plain = frappe.get_doc("Sales Order", normal["name"])
			out = sales_order.build_mes_sales_order_payload(plain)
			assert "kit_receipt" not in normal and "test_only" not in out
			assert "kit" not in out["data"]["items"][0] and out["triggered_by"] == "erp_confirm_deposit"
			assert plain.total_qty == doc.total_qty and plain.grand_total == doc.grand_total
		finally:
			frappe.db.rollback(save_point="ordinary_order")
		assert frappe.db.count("Stock Ledger Entry") == frappe.db.count("GL Entry") == 0
		return packet
