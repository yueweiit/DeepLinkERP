"""Material lines for the procurement lists stay inside native document and field permissions."""

import importlib.util
import json
import sys
import types
import unittest
from pathlib import Path


class Row(dict):
	__getattr__ = dict.get


class MaterialLineTests(unittest.TestCase):
	def setUp(self):
		self.denied_doctypes = set()
		self.unreadable = set()
		self.fields = {}
		self.calls = []
		self.children = {
			"Purchase Receipt Item": [
				Row(parenttype="Purchase Receipt", parent="PR1", idx=1, name="PRI1", item_code="A", item_name="Alpha", qty=4, uom="Nos", rate=2, amount=8, warehouse="W", purchase_order="PO1", purchase_order_item="POI1", billed_amt=3),
				Row(parenttype="Purchase Receipt", parent="PR2", idx=1, name="PRI2", item_code="B", item_name="Beta", qty=1, uom="Nos", rate=5, amount=5, warehouse="W", purchase_order="PO2", purchase_order_item="POI2", billed_amt=5),
			],
			"Purchase Order Item": [
				Row(parenttype="Purchase Order", parent="PO1", name="POI1", qty=10, received_qty=4),
				Row(parenttype="Purchase Order", parent="PO2", name="POI2", qty=1, received_qty=1),
			],
			"Purchase Invoice Item": [
				Row(parenttype="Purchase Invoice", parent="PI1", idx=2, name="PII2", item_code="B", qty=1, purchase_receipt=None, pr_detail=None),
				Row(parenttype="Purchase Invoice", parent="PI1", idx=1, name="PII1", item_code="A", qty=5, purchase_order="PO1", po_detail="POI1", purchase_receipt="PR1", pr_detail="PRI1"),
			],
		}
		frappe = types.ModuleType("frappe")
		frappe.PermissionError = type("PermissionError", (Exception,), {})
		frappe.whitelist = lambda: lambda method: method
		frappe._ = lambda message: message
		frappe.parse_json = json.loads
		frappe.has_permission = lambda doctype, permission: doctype not in self.denied_doctypes

		def throw(message, error=None):
			raise (error or ValueError)(message)

		def get_list(doctype, filters, pluck, limit_page_length):
			return [name for name in filters["name"][1] if name not in self.unreadable]

		def get_all(doctype, filters, fields, limit_page_length, order_by=None):
			self.calls.append((doctype, tuple(fields)))
			rows = [row for row in self.children[doctype] if row.parenttype == filters["parenttype"] and row.parent in filters["parent"][1]
				and ("name" not in filters or row.name in filters["name"][1])]
			rows.sort(key=lambda row: (row.parent, row.idx or 0))
			return [Row({field: row.get(field) for field in fields}) for row in rows]

		frappe.throw = throw
		frappe.get_list = get_list
		frappe.get_all = get_all
		model = types.ModuleType("frappe.model")
		model.get_permitted_fields = lambda doctype, **kwargs: self.fields.get(doctype, {
			"Purchase Receipt Item": {"item_code", "item_name", "qty", "uom", "rate", "amount", "warehouse", "purchase_order", "purchase_order_item", "billed_amt"},
			"Purchase Invoice Item": {"item_code", "item_name", "qty", "uom", "rate", "amount", "purchase_order", "po_detail", "purchase_receipt", "pr_detail"},
			"Purchase Order Item": {"qty", "received_qty"},
		}[doctype])
		frappe.model = model
		modules = {"frappe": frappe, "frappe.model": model}
		path = Path(__file__).parents[1] / "deeplinkerp_branding/services/purchase_material_lines.py"
		spec = importlib.util.spec_from_file_location("purchase_material_lines_test_target", path)
		self.service = importlib.util.module_from_spec(spec)
		saved = {name: sys.modules.get(name) for name in modules}
		sys.modules.update(modules)
		try:
			spec.loader.exec_module(self.service)
		finally:
			for name, module in saved.items():
				if module is None:
					sys.modules.pop(name, None)
				else:
					sys.modules[name] = module

	def test_receipt_lines_carry_order_progress_and_payable_without_internal_ids(self):
		result = self.service.get_material_lines("Purchase Receipt", '["PR1", "PR2"]')
		self.assertFalse(result["restricted"])
		self.assertNotIn("purchase_order_item", result["fields"])
		first = result["documents"]["PR1"][0]
		self.assertNotIn("purchase_order_item", first)
		self.assertEqual((first["order_qty"], first["order_received"], first["order_pending"], first["payable_pending"]), (10, 4, 6, 5))
		self.assertEqual(result["documents"]["PR2"][0]["order_pending"], 0)

	def test_invoice_lines_compare_against_receipt_quantity_in_row_order(self):
		lines = self.service.get_material_lines("Purchase Invoice", ["PI1"])["documents"]["PI1"]
		self.assertEqual([line["item_code"] for line in lines], ["A", "B"])
		self.assertEqual((lines[0]["receipt_qty"], lines[0]["qty_gap"]), (4, 1))
		self.assertNotIn("qty_gap", lines[1])
		self.assertFalse({"po_detail", "pr_detail"} & set(lines[0]))

	def test_unreadable_parents_and_sources_are_left_out(self):
		self.unreadable = {"PR2", "PO1"}
		documents = self.service.get_material_lines("Purchase Receipt", ["PR1", "PR2"])["documents"]
		self.assertEqual(list(documents), ["PR1"])
		self.assertNotIn("order_pending", documents["PR1"][0])

	def test_field_level_denials_drop_columns_and_source_figures(self):
		self.fields["Purchase Receipt Item"] = {"item_code", "qty", "purchase_order", "purchase_order_item"}
		self.fields["Purchase Order Item"] = {"qty"}
		result = self.service.get_material_lines("Purchase Receipt", ["PR1"])
		line = result["documents"]["PR1"][0]
		self.assertEqual(result["fields"], ["item_code", "qty", "purchase_order"])
		self.assertFalse({"rate", "amount", "billed_amt", "payable_pending", "order_pending"} & set(line))
		self.assertNotIn("Purchase Order Item", [doctype for doctype, _ in self.calls])

	def test_restricted_without_item_code_or_quantity(self):
		self.fields["Purchase Invoice Item"] = {"item_code", "rate"}
		self.assertEqual(self.service.get_material_lines("Purchase Invoice", ["PI1"]), {"restricted": True, "fields": [], "documents": {}})
		self.assertEqual(self.calls, [])

	def test_rejects_other_doctypes_large_batches_and_unreadable_doctypes(self):
		with self.assertRaises(ValueError):
			self.service.get_material_lines("Purchase Order", ["PO1"])
		with self.assertRaises(ValueError):
			self.service.get_material_lines("Purchase Receipt", [f"PR{i}" for i in range(101)])
		self.denied_doctypes = {"Purchase Invoice"}
		with self.assertRaises(self.service.frappe.PermissionError):
			self.service.get_material_lines("Purchase Invoice", ["PI1"])


if __name__ == "__main__":
	unittest.main()
