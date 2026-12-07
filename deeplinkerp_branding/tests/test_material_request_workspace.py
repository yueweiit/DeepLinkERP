import unittest
from types import SimpleNamespace
from unittest.mock import patch

import frappe

from deeplinkerp_branding.services import material_request_workspace as workspace


class MaterialRequestProjectionTest(unittest.TestCase):
    def test_saved_articles_must_all_identify_one_product_without_claiming_a_live_order(self):
        rows = [frappe._dict(parent=parent, article_code=article) for parent, articles in {
            "confirmed": ["SKU-A", "SKU-B"], "mixed": ["SKU-A", "SKU-C"],
            "incomplete": ["SKU-A", "missing"], "blank": ["SKU-A", None], "ambiguous": ["SKU-D"]
        }.items() for article in articles]
        matches = [{"article": a, "product_code": p, "product": [p, p + "-es"]} for a, p in
                   (("SKU-A", "P"), ("SKU-B", "P"), ("SKU-C", "Q"), ("SKU-D", "P"), ("SKU-D", "Q"))]
        parents = sorted({r.parent for r in rows})
        with patch.object(frappe, "get_list", return_value=rows) as read, \
             patch.object(workspace, "read_projection", return_value=matches) as catalog:
            self.assertEqual(workspace._allocation_products(parents), (
                {"confirmed": {"kind": "allocation", "product_code": "P", "product": ["P", "P-es"]}}, False))
            self.assertEqual(read.call_args.kwargs["filters"]["parent"], ["in", parents])
            self.assertEqual(read.call_args.kwargs["parent_doctype"], workspace.MR)
            catalog.assert_called_once_with("inventory-article-products", {"article": ["SKU-A", "SKU-B", "SKU-C", "SKU-D", "missing"]})

    def test_product_search_skips_erp_when_no_series_matches(self):
        with patch.object(frappe, "get_list") as read, patch.object(workspace, "read_projection", return_value=[]):
            self.assertEqual(workspace._find_allocation_products("AG10A01", set()), (set(), False))
            read.assert_not_called()
        with patch.object(frappe.db, "exists", return_value=True), patch.object(workspace, "_fields", return_value=set()):
            self.assertFalse(workspace._can_read_articles({"custom_item_details"}))
            self.assertFalse(workspace._can_read_articles(set()))

    def test_confirmed_picks_use_real_pending_and_leave_short_rows_for_manual_picking(self):
        source = SimpleNamespace(name="MR", material_request_type="Material Issue", items=[
            frappe._dict(name=key, custom_verified_pick_warehouse="P17") for key in ("ok", "short", "done")
        ])
        rows = [frappe._dict(material_request_item=key, s_warehouse="old", qty=180, conversion_factor=2)
                for key in ("ok", "short", "done")]
        target = SimpleNamespace(company="YUEWEI MX", items=rows, from_warehouse="old", remove=rows.remove)
        actual = [frappe._dict(name=key, location="P17", pick_state=state, pending=qty, conversion_factor=4)
                  for key, state, qty in (("ok", "sufficient", 3), ("short", "short", 180), ("done", "sufficient", 0))]
        with patch.object(workspace, "get_workspace", return_value={"MR": {"lines": actual}}), \
             patch("deeplinkerp_branding.services.inventory_location_edit.stock_entry_warehouses", side_effect=set), \
             patch.object(frappe, "has_permission", return_value=True), patch.object(frappe, "get_list", return_value=["P17"]):
            workspace.clear_unassigned_sources(target, source)
        self.assertEqual([(r.material_request_item, r.s_warehouse, r.qty, r.transfer_qty) for r in rows], [("ok", "P17", 6, 12)])
        self.assertIsNone(target.from_warehouse)

    def test_type_comes_from_origin_and_unknown_legacy_stays_unclassified(self):
        header = frappe._dict(custom_mes_issue_category="consumable", custom_odt="BD25")
        self.assertEqual(workspace._request_kind(header, {"kind": "production"}), "order")
        self.assertEqual(workspace._request_kind(header, {"kind": "general"}), "consumable")
        self.assertEqual(workspace._request_kind(header, None), "order")
        self.assertIsNone(workspace._request_kind({}, None))

    def test_order_identity_requires_company_request_and_erp_record(self):
        header = frappe._dict(name="MR-1", company="MX", custom_material_request_no="MIR-1", custom_odt="ODT-1")
        source = {"ref": "MIR-1", "erp": "MR-1", "company": "MX", "odt": "ODT-1"}
        self.assertEqual(workspace._match(header, [source]), source)
        for changes in ({"company": "CN"}, {"erp": "MR-2"}, {"ref": "MIR-2"}, {"odt": "ODT-2"}, {"conflict": True}):
            with self.subTest(changes=changes):
                self.assertIsNone(workspace._match(header, [dict(source, **changes)]))
        self.assertIsNone(workspace._match(header, [source, source]))

    def test_warehouse_follows_the_issue_or_manufacturing_transfer(self):
        line = frappe._dict(warehouse="DEST", from_warehouse="ROW-SOURCE")
        header = frappe._dict(material_request_type="Material Transfer for Manufacture", set_from_warehouse="HEADER-SOURCE")
        self.assertEqual(workspace._issue_location(header, line), "ROW-SOURCE")
        line.from_warehouse = None
        self.assertEqual(workspace._issue_location(header, line), "HEADER-SOURCE")
        header.set_from_warehouse = None
        self.assertIsNone(workspace._issue_location(header, line))
        header.material_request_type = "Material Issue"
        self.assertEqual(workspace._issue_location(header, line), "DEST")

    def test_stages_and_models_stay_with_their_verified_parent_and_line(self):
        front, rear = ["Front", "Delantera"], ["Rear", "Trasera"]
        docs = {"A": {"source": {"stages": [front]}}, "B": {"source": {"stages": [rear]}}}
        lines = [frappe._dict(parent="A", name="a1", idx=1), frappe._dict(parent="B", name="b1", idx=1),
                 frappe._dict(parent="A", name="manual", idx=2)]
        rows = [frappe._dict(parent="B", material_request_item_idx=1, remarks="Rear - ABS", model="Phone B"),
                frappe._dict(parent="A", material_request_item="a1", remarks="Front - ABS", model="Phone A"),
                frappe._dict(parent="A", material_request_item="b1", material_request_item_idx=2, remarks="Front - ABS")]
        workspace._uses(lines, rows, docs, True)
        self.assertEqual(lines[0].stages, [front])
        self.assertEqual(lines[0].uses[0].model, "Phone A")
        self.assertEqual(lines[1].stages, [rear])
        self.assertEqual(lines[1].uses[0].model, "Phone B")
        self.assertNotIn("uses", lines[2])
        self.assertNotIn("stages", lines[2])

    def test_missing_source_is_not_filled_from_a_mapped_header(self):
        rows = [frappe._dict(s_warehouse="P17"), frappe._dict(s_warehouse="半成品 - YWFM")]
        target = SimpleNamespace(company="YUEWEI MX", from_warehouse="P17", items=rows)
        with patch("deeplinkerp_branding.services.inventory_location_edit.stock_entry_warehouses", side_effect=set), \
             patch.object(frappe, "has_permission", return_value=True), patch.object(frappe, "get_list", return_value=["P17"]):
            workspace.clear_unassigned_sources(target)
        self.assertIsNone(target.from_warehouse)
        self.assertEqual([r.s_warehouse for r in rows], ["P17", None])

    def test_same_bin_totals_and_metric_conversion_must_be_verified(self):
        def line(qty, unit, factor):
            return frappe._dict(parent="MR", location="P17", item_code="X", uom=unit, stock_uom="g",
                                conversion_factor=factor, pending=qty, pick_state="unverified")
        def rows(doctype, **kwargs):
            if doctype == "Item":
                return [("X", "g")]
            return [frappe._dict(item_code="X", warehouse="P17", actual_qty=1200)]
        same_bin = [line(0.7, "kg", 1000), line(600, "g", 1)]
        invalid = line(1, "kg", 1)
        missing = line(2, "g", 1)
        missing.location = "P18"
        hidden_factor = line(2, "g", None)
        with patch.object(frappe, "has_permission", return_value=True), patch.object(frappe, "get_list", side_effect=rows), \
             patch.object(workspace, "_fields", return_value={"stock_uom", "warehouse", "item_code", "actual_qty"}):
            workspace._compare_bin_balances(same_bin)
            workspace._compare_bin_balances([invalid, missing, hidden_factor])
        self.assertEqual([r.pick_state for r in same_bin], ["short", "short"])
        self.assertEqual(invalid.pick_state, "unit_review")
        self.assertTrue(invalid.unit_review)
        self.assertEqual(missing.pick_state, "no_balance")
        self.assertIsNone(missing.stock)
        self.assertEqual(hidden_factor.pick_state, "unverified")


if __name__ == "__main__":
    unittest.main()
