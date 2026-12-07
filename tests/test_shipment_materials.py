"""Shipment material lists suggest receipt quantities without leaving native permissions."""

import importlib.util
import sys
import types
import unittest
from pathlib import Path


class Row(dict):
	__getattr__ = dict.get


def load(stubs):
	saved = {name: sys.modules.get(name) for name in stubs}
	sys.modules.update(stubs)
	try:
		path = Path(__file__).parents[1] / "deeplinkerp_branding/services/shipment_materials.py"
		spec = importlib.util.spec_from_file_location("deeplinkerp_branding.services.shipment_materials", path)
		module = importlib.util.module_from_spec(spec)
		spec.loader.exec_module(module)
		return module
	finally:
		for name, value in saved.items():
			if value is None:
				sys.modules.pop(name, None)
			else:
				sys.modules[name] = value


class ShipmentMaterialTests(unittest.TestCase):
	def setUp(self):
		self.readable = {"Overseas Cost Batch", "Overseas Cost Item", "Purchase Order"}
		self.batches = [Row(name="B1", batch_no="BN1", waybill_no="WB1", container_no="C1", current_version="v2", status="Calculated", transport_mode="SEA")]
		self.items = [
			Row(material_code="A", product_name="Alpha", quantity=500, actual_shipped_qty=0, unit="个", supplier="Acme"),
			Row(material_code="B", product_name="Beta", quantity=10, actual_shipped_qty=8, unit="套"),
			Row(material_code="A", product_name="Alpha", quantity=20, actual_shipped_qty=0, unit="个"),
		]
		self.orders = [
			Row(name="PO-OLD", company="C", supplier="Other", supplier_name="Other", transaction_date="2026-01-01", modified="m"),
			Row(name="PO-NEW", company="C", supplier="Acme", supplier_name="Acme", transaction_date="2026-02-01", modified="m"),
			Row(name="PO-BLOCKED", company="C", supplier="Acme", supplier_name="Acme", transaction_date="2026-03-01", modified="m"),
		]
		self.lines = [
			Row(name="L-OLD", parent="PO-OLD", idx=1, item_code="A", qty=100, received_qty=0, uom="个：pieza"),
			Row(name="L-NEW", parent="PO-NEW", idx=1, item_code="A", qty=1000, received_qty=600, uom="个：pieza"),
			Row(name="L-B", parent="PO-NEW", idx=2, item_code="B", qty=8, received_qty=0, uom="Nos"),
			Row(name="L-BLOCKED", parent="PO-BLOCKED", idx=1, item_code="A", qty=50, received_qty=0, uom="个"),
		]
		self.item_filters = None
		frappe = types.ModuleType("frappe")
		frappe.PermissionError = type("PermissionError", (Exception,), {})
		frappe.whitelist = lambda **kwargs: lambda method: method
		frappe._ = lambda message: message
		frappe.throw = lambda message, error=None: (_ for _ in ()).throw((error or ValueError)(message))
		self.can_create_receipt = True
		self.reads = []
		frappe.has_permission = lambda doctype, permission="read": doctype in self.readable if permission == "read" else self.can_create_receipt
		frappe.db = types.SimpleNamespace(exists=lambda doctype, name: True)

		def get_list(doctype, fields=None, filters=None, or_filters=None, reader="get_list", **kwargs):
			if doctype.startswith("Overseas"):
				self.reads.append((reader, doctype, tuple(fields)))
			if doctype == "Overseas Cost Batch":
				wanted = {value for _, _, value in or_filters}
				return [row for row in self.batches if wanted & {row.name, row.batch_no, row.waybill_no}]
			if doctype == "Overseas Cost Item":
				self.item_filters = filters
				return self.items
			return self.orders

		def get_all(doctype, filters=None, **kwargs):
			if doctype.startswith("Overseas"):
				return get_list(doctype, filters=filters, reader="get_all", **kwargs)
			return [row for row in self.lines if row.parent in filters["parent"][1] and row.item_code in filters["item_code"][1]]

		frappe.get_list, frappe.get_all = get_list, get_all
		payment = types.ModuleType("deeplinkerp_branding.services.purchase_payment_service")

		class Reader:
			def preload(self, *args):
				pass

		class Var:
			def set(self, value):
				return None

			def reset(self, token):
				pass

		payment._RecordReader, payment._record_reader = Reader, Var()
		actions = types.ModuleType("deeplinkerp_branding.services.purchase_document_actions")
		actions.SHIPMENT_WAREHOUSE_PERMISSION = "需要仓库权限"
		actions.can_use_receiving_warehouse = lambda: self.can_receive
		self.can_receive = True
		workflow = types.ModuleType("deeplinkerp_branding.services.purchase_workflow")
		everything = {"name", "batch_no", "waybill_no", "container_no", "current_version", "status", "transport_mode", "source_approval_no",
			"material_code", "product_name", "quantity", "actual_shipped_qty", "unit", "shipped_uom", "purchase_order_no", "supplier", "batch",
			"version", "is_excluded", "company", "supplier_name", "docstatus", "modified", "per_received", "transaction_date",
			"item_code", "qty", "received_qty", "uom"}
		workflow._permitted = lambda doctype, parenttype=None: everything
		workflow._readable_fields = lambda doctype: everything if doctype in self.readable else set()
		workflow._receiving_order = lambda row, can_create: {**row, "eligible": row.name != "PO-BLOCKED", "reason": "已关闭" if row.name == "PO-BLOCKED" else ""}
		package = types.ModuleType("deeplinkerp_branding.services")
		package.__path__ = []
		package.purchase_payment_service = payment
		self.module = load({"frappe": frappe, "deeplinkerp_branding": types.ModuleType("deeplinkerp_branding"),
			"deeplinkerp_branding.services": package, "deeplinkerp_branding.services.purchase_payment_service": payment,
			"deeplinkerp_branding.services.purchase_document_actions": actions, "deeplinkerp_branding.services.purchase_workflow": workflow})
		self.frappe = frappe

	def test_units_compare_across_logistics_and_erp_spellings(self):
		unit = self.module.unit_key
		self.assertEqual({unit("个"), unit("个：pieza"), unit("PCS"), unit("Nos")}, {"个"})
		self.assertEqual(unit("set"), unit("套：conjunto"))
		self.assertNotEqual(unit("kg"), unit("个"))

	def test_lines_merge_per_material_and_fall_back_to_purchase_quantity(self):
		lines = self.module.material_lines(self.items)
		self.assertEqual([(line["material_code"], line["shipped_qty"]) for line in lines], [("A", 520), ("B", 8)])
		self.assertEqual(lines[0]["suppliers"], ["Acme"])

	def test_supplier_then_oldest_order_and_each_line_used_once(self):
		result = self.module.get_shipment_materials("WB1")
		self.assertEqual(result["state"], "ok")
		self.assertEqual(self.item_filters, {"batch": "B1", "version": "v2", "is_excluded": 0})
		alpha, beta = result["lines"]
		self.assertEqual([(row["order"], row["qty"]) for row in alpha["allocations"]], [("PO-NEW", 400), ("PO-OLD", 100)])
		self.assertEqual(alpha["unmatched_qty"], 20)
		self.assertEqual(alpha["candidate_orders"], 2)
		self.assertFalse(alpha["unit_mismatch"])
		self.assertTrue(beta["unit_mismatch"])
		self.assertEqual(result["quantities"], {"L-NEW": 400, "L-OLD": 100, "L-B": 8})
		self.assertEqual({row["name"] for row in result["orders"]}, {"PO-NEW", "PO-OLD"})

	def test_named_order_on_the_sheet_wins(self):
		self.items[0]["purchase_order_no"] = "PO-OLD"
		alpha = self.module.get_shipment_materials("BN1")["lines"][0]
		self.assertEqual([row["order"] for row in alpha["allocations"]], ["PO-OLD"])
		self.assertEqual(alpha["unmatched_qty"], 420)

	def test_cost_users_read_natively(self):
		self.assertEqual(self.module.get_shipment_materials("WB1")["access"], "native")
		self.assertEqual({reader for reader, _, _ in self.reads}, {"get_list"})

	def test_receivers_without_cost_access_get_only_logistics_fields(self):
		self.readable -= {"Overseas Cost Batch", "Overseas Cost Item"}
		result = self.module.get_shipment_materials("WB1")
		self.assertEqual((result["state"], result["access"]), ("ok", "receiving"))
		self.assertEqual(result["quantities"], {"L-NEW": 400, "L-OLD": 100, "L-B": 8})
		self.assertEqual({reader for reader, _, _ in self.reads}, {"get_all"})
		selected = set().union(*(fields for _, _, fields in self.reads))
		self.assertEqual(selected, self.module.BATCH_FIELDS | self.module.ITEM_FIELDS)
		self.assertFalse(selected & {"unit_price", "goods_value", "total_cost_rmb", "profit_rmb", "sales_amount", "alloc_price_mxn"})
		self.can_create_receipt = False
		self.assertEqual(self.module.get_shipment_materials("WB1"), {"state": "restricted"})

	def test_permission_and_lookup_states(self):
		self.assertEqual(self.module.get_shipment_materials("missing")["state"], "not_found")
		self.readable.discard("Purchase Order")
		result = self.module.get_shipment_materials("WB1")
		self.assertEqual((result["orders"], result["quantities"]), ([], {}))
		self.can_receive = False
		with self.assertRaises(self.frappe.PermissionError):
			self.module.get_shipment_materials("WB1")
		with self.assertRaises(ValueError):
			self.module.get_shipment_materials("<script>")

	def test_ambiguous_reference_is_refused(self):
		self.batches.append(Row(name="B2", batch_no="WB1", current_version="v1"))
		with self.assertRaises(ValueError):
			self.module.get_shipment_materials("WB1")


if __name__ == "__main__":
	unittest.main()
