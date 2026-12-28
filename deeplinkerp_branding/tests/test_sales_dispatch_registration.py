"""Read-only sales projections and the validated CRM registration boundary."""
import json
from unittest import TestCase
from unittest.mock import patch

import frappe

from deeplinkerp_branding.services import compact_sales_service as service
from deeplinkerp_branding.services import sales_shipment_status as ship

FIELDS = {"item_code", "qty", "custom_crm_order_item_id"}


class DispatchRegistration(TestCase):
	def setUp(self):
		self.doc = frappe._dict(name="SO", docstatus=1, custom_crm_order_no="CRM1",
			items=[frappe._dict(name="a", qty=20, item_code="a", custom_crm_order_item_id="1")])
		self.docs = {"SO": self.doc}

	def progress(self, batches, history=None):
		with patch.object(ship, "_signed_logs", return_value=[("SO", {"batches": entry}) for entry in batches]):
			return ship.crm_progress(self.docs, FIELDS, history or {}).get("SO")

	def test_statuses_and_history_overlap(self):
		self.assertIsNone(self.progress([]))
		self.assertEqual(self.progress([], {"SO":{"quantity":"0", "batches":[]}})["state"], "none")
		self.assertEqual(self.progress([{"a": 5}, {"a": 5}]), {"state":"partial", "qty":5, "total":20})
		previous = {"SO":{"quantity":"12", "batches":["prior","a"]}}
		self.assertEqual(self.progress([{"a":5}, {"b":8}], previous), {"state":"full","qty":20,"total":20})
		self.assertEqual(self.progress([{"b":9}], previous), {"state":"review"})
		self.assertEqual(self.progress([{"b":7}, {"b":8}]), {"state":"review"})

	def test_unconfirmed_or_conflicting_records_do_not_override_posted_progress(self):
		self.doc.per_delivered = 100
		self.assertIsNone(self.progress([]))
		self.assertEqual(self.progress([{"a": 7}], {"SO":{"quantity":"12", "batches":["a"]}}), {"state":"review"})
		self.assertEqual(self.progress([{"a": 12}], {"SO":{"quantity":"12", "batches":["a"]}})["qty"], 12)
		log = frappe._dict(reference_name="SO", response_payload=json.dumps({"signature":"obsolete"}))
		with patch.object(frappe, "get_all", side_effect=[[log], []]):
			self.assertEqual(ship.crm_progress(self.docs, FIELDS), {"SO":{"state":"review"}})

	def test_no_unauthorized_or_cancelled_projection(self):
		self.assertEqual(ship.crm_progress({}, FIELDS), {})
		self.assertEqual(ship.crm_progress(self.docs, FIELDS - {"qty"}), {})
		self.doc.docstatus = 2
		self.assertIsNone(self.progress([{"a":5}]))
		with patch.object(service, "_read", side_effect=frappe.PermissionError), \
			patch.object(service, "crm_progress", side_effect=AssertionError):
			with self.assertRaises(frappe.PermissionError):
				service.get_posted_shipment("SO", 1)

	def test_factory_sees_only_own_signed_quantities(self):
		self.doc.custom_factory_parent = "hidden"
		self.doc.custom_crm_order_no = None
		with patch("crm_integration.crm_integration.integration_log.create_crm_log") as log:
			ship.record_registration(self.doc, {"A":5, "B":3})
			args = log.call_args.kwargs
		self.assertEqual(args["reference_name"], "SO")
		stored = frappe._dict(reference_name="SO", response_payload=json.dumps(args["response_payload"]))
		with patch.object(ship, "crm_history", return_value={}), patch.object(frappe,"get_all",return_value=[stored]), \
			patch.object(service, "commercial_orders", side_effect=AssertionError):
			self.assertEqual(service._dispatch_details(self.doc,FIELDS),
				{"dlp_crm_dispatch":{"state":"partial","qty":8,"total":20}})
			self.doc["items"][0].qty = 21
			self.assertEqual(service._dispatch_details(self.doc,FIELDS), {"dlp_crm_dispatch":{"state":"review"}})

	def test_record_failure_never_acknowledges_an_unsaved_dispatch(self):
		with patch("crm_integration.crm_integration.integration_log.create_crm_log",return_value=None):
			with self.assertRaises(RuntimeError):
				ship.record_registration(self.doc, {"A": 2})
