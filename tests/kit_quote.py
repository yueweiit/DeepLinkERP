"""Read-only acceptance of the two Alterna samples on a disposable kit.localhost site."""
from collections import Counter
from decimal import Decimal

import frappe
from crm_integration.crm_integration import kit


def submitted(crm_no, expected_total):
	ids = frappe.get_all("Sales Order", filters={"custom_crm_order_no": crm_no}, pluck="name")
	assert len(ids) == 1, (crm_no, ids)
	doc = frappe.get_doc("Sales Order", ids[0])
	assert doc.docstatus == 1 and doc.currency == "MXN"
	assert Decimal(str(doc.grand_total)) == expected_total
	return doc


def breakdown(doc):
	lines = kit.verify(doc)
	assert len({line["shop_line_id"] for line in lines.values()}) == len(doc.items)
	sales, materials, art = Counter(), Counter(), {}
	for line in lines.values():
		assert line["schema_version"] == "KIT_V2"
		q = line["quantity"]
		if line.get("shell_item"):
			assert line["shell_cents"] == 800
			materials["TPU"] += q
		if line["kind"] == "SET":
			sales[line["sku"], "SET"] += q
		else:
			assert line["kind"] == "PC"
		for part in line["plates"]:
			materials["PC"] += q
			if part["print"]:
				materials["PRINT"] += q
				art.setdefault(part["source_sha256"], set()).add(part["fit"])
			if part["fit"] != "NONE":
				materials[part["fit"]] += q
			if line["kind"] == "PC":
				sales[line["sku"], part["cents"]] += q
	print(doc.name, doc.custom_crm_order_no, len(lines), dict(materials), doc.grand_total)
	return sales, materials, art, lines.values()


def run(custom, parts, ordinary):
	kit.require_test()
	doc = submitted(custom, 3700)
	sales, materials, art, lines = breakdown(doc)
	assert len(lines) == 4 and len(art) == 2
	assert sales == Counter({(f"NDN4030{model}31", "SET"): 50 for model in [1064, 1152, 1144, 1145]})
	assert all(line["entry"] == "CUSTOM" and [p["cents"] for p in line["plates"]] == [200, 350, 500] for line in lines)
	assert materials == Counter(TPU=200, PC=600, PRINT=400, RING=200)

	doc = submitted(parts, 5725)
	sales, materials, art, lines = breakdown(doc)
	assert all(line["entry"] == "PARTS" for line in lines)
	assert len(lines) == 19 and len(art) == 3 and {"NONE", "RING"} in art.values()
	assert materials == Counter(TPU=400, PC=900, PRINT=300, RING=100, STAND=50)
	# Synthetic test codes 9701 and 9702 stand for Moto G17 and G06.
	matrix = {
		1064: [0, 50, 0, 0, 0], 1152: [0, 0, 50, 0, 0], 1171: [100, 0, 0, 50, 0],
		9701: [100, 20, 40, 20, 20], 9702: [100, 40, 60, 0, 0],
		1162: [100, 40, 0, 30, 30], 1170: [0, 50, 0, 0, 0],
	}
	assert sales == Counter({(f"NDN4030{code}31", col): qty for code, quantities in matrix.items()
		for col, qty in zip(["SET", 200, 350, 500, 600], quantities) if qty})
	# Same price, different artwork on the same model must remain two sales lines.
	g17 = [line for line in lines if line["sku"] == "NDN4030970131" and line["kind"] == "PC"]
	assert len(g17) == 5 and all(line["quantity"] == 20 for line in g17)
	assert len({line["plates"][0]["source_sha256"] for line in g17 if line["plates"][0]["cents"] == 350}) == 2
	control = submitted(ordinary, 600)
	assert not control.get("custom_kit_receipt") and len(control.items) == 1
	row = control.items[0]
	assert not row.get("custom_kit") and row.qty == 50 and row.rate == 12
	print(control.name, ordinary, "ordinary order OK")
