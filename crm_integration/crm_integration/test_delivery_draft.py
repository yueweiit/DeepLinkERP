from unittest import TestCase
from unittest.mock import patch

import frappe

from . import delivery_draft as draft

native = draft.native


class TestDraftRegistration(TestCase):
	def setUp(self):
		self.payload = dict(custom_crm_shipment_no="B", custom_crm_order_no="ORD", sales_order="SO",
			registration_company="Factory", registration_org="ORG", registration_event="E",
			items=[dict(item_code="SKU", custom_crm_order_item_id="ROW", qty=7)])
		self.order = frappe._dict(name="SO", docstatus=1, custom_crm_order_no="ORD", company="Factory",
			customer="C", currency="MXN", custom_process_status=native.PENDING_PRODUCTION, status="To Deliver and Bill")
		self.line = frappe._dict(name="I", item_code="SKU", qty=10, delivered_qty=0, warehouse="WH",
			custom_crm_order_item_id="ROW")
		self.order["items"] = [self.line]
		self.note = frappe._dict(name="DN", docstatus=0, custom_crm_event_id="register-only:E",
			custom_crm_source_organization="ORG", company="Factory", customer="C", currency="MXN",
			custom_crm_shipment_no="B", is_return=0, total_qty=7)
		self.log = self.enterContext(patch("crm_integration.crm_integration.integration_log.create_crm_log"))
		self.note["items"] = [frappe._dict(so_detail="I", against_sales_order="SO", item_code="SKU", qty=7, warehouse="WH")]

	def _run(self, *, write=True, existing=None, reserved=(), master=None):
		with patch.object(native,"get_delivery_note_by_crm_shipment_no",return_value=existing), \
			patch.object(native,"is_crm_integration_enabled",return_value=True), \
			patch.object(native,"resolve_crm_shipment_warehouse",return_value="WH"), \
			patch.object(native,"make_crm_delivery_note",return_value=self.note) as create, \
			patch.object(native,"build_crm_stock_plan",side_effect=AssertionError), \
			patch.object(native,"make_crm_stock_supplement",side_effect=AssertionError), \
			patch.object(native,"release_sales_order_for_crm_shipment",side_effect=AssertionError), \
			patch.object(frappe.db,"sql",side_effect=[[],reserved]),patch.object(frappe.db,"exists",return_value=False):
			self.create = create
			action = dict(self.payload, custom_crm_shipment_no="factory-B") if master else self.payload
			return draft._resolve(master or self.order, self.order, self.payload, action, None, write)

	def test_zero_inventory_registers_only_once(self):
		self.assertEqual(self._run(write=False)["status"],"missing")
		self.create.assert_not_called()
		result = self._run()
		self.create.assert_called_once()
		self.assertEqual((result["name"],result["docstatus"],result["stock_updated"]),("DN",0,False))
		self.assertTrue(self._run(existing=self.note)["idempotent_replay"])
		self.log.assert_called_once()
		self.assertEqual(self.log.call_args.kwargs["response_payload"]["batches"], {"B": "7"})
		self.create.assert_not_called()

	def test_factory_and_commercial_order_share_original_batch_once(self):
		master = frappe._dict(self.order, name="PARENT")
		self.order.custom_factory_parent = master.name
		self.note.custom_crm_shipment_no = "factory-B"
		self._run(master=master)
		self.assertTrue(self._run(existing=self.note, master=master)["idempotent_replay"])
		self.assertEqual([(call.kwargs["reference_name"], call.kwargs["response_payload"]["batches"])
			for call in self.log.call_args_list], [("PARENT", {"B":"7"}), ("SO", {"B":"7"})])

	def test_mismatched_company_and_reused_identity_are_blocked(self):
		self.payload["registration_company"]="Other"
		with self.assertRaises(frappe.ValidationError):
			self._run()
		self.create.assert_not_called()
		self.payload["registration_company"]="Factory"
		self.note["items"][0].qty=6
		with self.assertRaises(frappe.ValidationError):
			self._run(existing=self.note)
		self.create.assert_not_called()

	def test_no_overlap_or_deposit_bypass(self):
		with self.assertRaises(frappe.ValidationError):
			self._run(reserved=[("I",4)])
		self.create.assert_not_called()
		self.order.custom_process_status="Pending Deposit Confirmation"
		with self.assertRaises(frappe.ValidationError):
			self._run()
		self.create.assert_not_called()

	def test_registration_never_advances_finance_or_submits(self):
		self.note.flags = frappe._dict(crm_register_only=True)
		with patch.object(native,"set_process_status",side_effect=AssertionError):
			native.set_pending_final_payment_before_insert(self.note)
		with self.assertRaises(frappe.ValidationError):
			native.validate_sales_order_deliverable_before_submit(self.note)

	def test_stock_and_completion_options_rejected(self):
		for field in ("historical_replay","allow_stock_supplement","_crm_order_items"):
			with self.assertRaises(frappe.ValidationError):
				draft.register(dict(self.payload, **{field:True}), write=True)

	def test_date_only_registration_preserves_shipment_date(self):
		self.payload["posting_date"] = "2026-12-02"
		note = frappe.new_doc("Delivery Note")
		with patch.object(native, "make_delivery_note", return_value=note), \
			patch.object(native, "apply_locked_sales_order_header"), \
			patch.object(note, "run_method"), patch.object(note, "insert"):
			native.make_crm_delivery_note(self.order, self.payload, [], registration=self.payload)
		note.validate_posting_time()
		self.assertEqual(str(note.posting_date), self.payload["posting_date"])
		self.assertTrue(note.posting_time)
