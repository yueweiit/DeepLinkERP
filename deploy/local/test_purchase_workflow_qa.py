"""Run the procurement chain on the isolated synthetic purchase workflow site."""

import json
import os
import sys
from uuid import uuid4

import frappe
from frappe.utils import add_days, nowdate

from deeplinkerp_branding.services import purchase_document_actions as actions
from deeplinkerp_branding.services import purchase_payment_service as payments
from deeplinkerp_branding.services import purchase_repost_boundary
from deeplinkerp_branding.services import purchase_workflow as workflow
from deeplinkerp_branding.services.unified_purchase_service import get_unified_purchase_list

SITE = "po-grid-qa.localhost"
DB = "qa_po_workflow_20261201"
COMPANY = "Purchase Flow QA"
SHIPMENT = "QA-SHIP-001"
SUPPLIERS = ("QA Packaging", "QA Polymer")
ITEMS = ("QA-BOX", "QA-INNER")
OA = "QA-OA-APPROVAL-001"
FLOW_USER = "qa.procurement@example.invalid"


def run():
    _setup()
    first, second, other = [_order(supplier, count) for supplier, count in
        [(SUPPLIERS[0], 2), (SUPPLIERS[0], 1), (SUPPLIERS[1], 1)]]
    _legacy_oa(first.name)
    expected = {first.name, second.name, other.name}
    found = workflow.find_receiving_orders(reference=SHIPMENT)
    assert {row["name"] for row in found["orders"] if row["eligible"]} == expected, found
    assert {row["name"] for row in workflow.find_receiving_orders(order_search=first.name)["orders"]} == {first.name}

    listed = get_unified_purchase_list({"search": OA, "scope": "orders"}, page_length=20)["rows"]
    assert len(listed) == 1 and listed[0]["name"] == first.name
    approval = listed[0]["oa_references"][0]["approval_url"]
    assert approval.endswith("?procInstId=QA-INSTANCE-A")
    assert workflow.get_document_flow("Purchase Order", first.name)["approvals"][0]["approval_url"] == approval
    assert {row["name"] for row in get_unified_purchase_list({"search": "QA-INNER", "scope": "orders"})["rows"]} == {first.name}

    sources = [_version(doc) for doc in (first, second, other)]
    preview = actions.preview_document_batch(sources, merge="shipment", shipment_reference=SHIPMENT)
    assert len(preview["documents"]) == 2
    by_supplier = {p["document"]["supplier"]: p["document"] for p in preview["documents"]}
    assert {row["source_name"] for row in by_supplier[SUPPLIERS[0]]["items"]} == {first.name, second.name}
    changes = [{"items": [{"key": row["key"], "qty": 0 if row["item_code"] == ITEMS[1] else 4}
        for row in p["document"]["items"]]} for p in preview["documents"]]
    token = str(uuid4())
    drafts = actions.record_document_batch(preview["sources"], changes, token, merge="shipment", shipment_reference=SHIPMENT)
    assert not drafts.get("failed"), drafts
    assert len(drafts["documents"]) == 2
    documents = [p["document"] for p in drafts["documents"]]
    native_names = [doc["name"] for doc in documents]
    assert all(doc["docstatus"] == 0 for doc in documents)
    assert frappe.db.count("Stock Ledger Entry", {"voucher_no": ["in", native_names]}) == 0
    assert all(row["item_code"] != ITEMS[1] for doc in documents for row in doc["items"])
    replay = actions.record_document_batch(preview["sources"], changes, token, merge="shipment", shipment_reference=SHIPMENT)
    assert replay["reused"]
    assert [p["document"]["name"] for p in replay["documents"]] == native_names
    assert [p["document"]["sources"] for p in replay["documents"]] == [doc["sources"] for doc in documents]
    try:
        actions._check_shipment_draft(frappe.get_doc("Purchase Receipt", native_names[0]), "QA-WRONG-SHIPMENT")
    except frappe.ValidationError:
        frappe.clear_messages()
    else:
        raise AssertionError("A different shipment must not reuse a receipt draft")
    confirmed = actions.record_document_batch(preview["sources"], [{}, {}], str(uuid4()), merge="shipment", shipment_reference=SHIPMENT,
        confirm=1, documents=[{key: doc[key] for key in ("name", "modified")} for doc in documents])
    assert not confirmed.get("failed"), confirmed
    assert all(p["document"]["docstatus"] == 1 for p in confirmed["documents"])
    assert frappe.db.count("Stock Ledger Entry", {"voucher_no": ["in", native_names], "is_cancelled": 0}) == 3
    assert all(frappe.get_doc("Purchase Order", po.name).items[0].received_qty == 4 for po in (first, second, other))
    assert frappe.get_doc("Purchase Order", first.name).items[1].received_qty == 0

    receipt = next(doc["name"] for doc in documents if doc["supplier"] == SUPPLIERS[0])
    assert receipt in workflow.get_document_flow("Purchase Order", first.name)["receipts"]
    chain = workflow.get_document_flow("Purchase Receipt", receipt)
    assert set(chain["orders"]) == {first.name, second.name} and chain["can_create_invoice"]
    assert chain["shipment_reference"] == SHIPMENT
    _check_shipment_reentry(first.name)
    invoice = _partial_invoice(receipt)
    chain = workflow.get_document_flow("Purchase Invoice", invoice.name)
    assert chain["receipts"] == [receipt]
    assert chain["balance"]["outstanding"] == 20 and 0 < frappe.db.get_value("Purchase Receipt", receipt, "per_billed") < 100
    payable = payments.get_purchase_payables(search="QA-BILL-001")["rows"][0]
    assert payable["name"] == invoice.name and payable["bill_no"] == "QA-BILL-001"
    assert payable["due_date"] and payable["receipts"] == [receipt]
    _split_on_accounting_headers(first, second)
    return {"order": first.name, "receipt": receipt, "invoice": invoice.name, "passes": 9}


def _check_shipment_reentry(order_name):
    current = _version(frappe.get_doc("Purchase Order", order_name))
    try:
        actions.preview_document_batch([current], merge="shipment", shipment_reference=SHIPMENT)
    except frappe.ValidationError as error:
        assert frappe._(actions.SHIPMENT_ALREADY_RECEIVED) == str(error), str(error)
        frappe.clear_messages()
    else:
        raise AssertionError("A posted shipment must not be received again for the same order")
    different = actions.preview_document_batch([current], merge="shipment", shipment_reference="QA-SHIP-002")
    assert different["documents"][0]["document"]["name"] is None


def _setup():
    purchase_repost_boundary.initialize()
    assert frappe.db.count("Purchase Order") == 0, "This QA fixture requires an empty site"
    frappe.set_user("Administrator")
    frappe.flags.in_test = True
    frappe.flags.mute_emails = True
    year = nowdate()[:4]
    if not frappe.db.exists("Fiscal Year", year):
        frappe.get_doc({"doctype": "Fiscal Year", "year": year, "year_start_date": f"{year}-01-01",
            "year_end_date": f"{year}-12-31"}).insert()
    frappe.get_doc({"doctype": "Company", "company_name": COMPANY, "abbr": "QPF", "default_currency": "CNY",
        "country": "China"}).insert()
    for supplier in SUPPLIERS:
        frappe.get_doc({"doctype": "Supplier", "supplier_name": supplier, "supplier_group": "All Supplier Groups",
            "supplier_type": "Company"}).insert()
    for item in ITEMS:
        frappe.get_doc({"doctype": "Item", "item_code": item, "item_name": item, "item_group": "Products",
            "stock_uom": "Nos", "is_stock_item": 1}).insert()


def _order(supplier, count):
    due = add_days(nowdate(), 1)
    order = frappe.get_doc({"doctype": "Purchase Order", "company": COMPANY, "supplier": supplier, "currency": "CNY",
        "custom_oa_logistics_code": SHIPMENT, "schedule_date": due,
        "items": [{"item_code": code, "qty": 10, "rate": 10, "warehouse": "Stores - QPF", "schedule_date": due}
            for code in ITEMS[:count]]}).insert()
    order.submit()
    return order


def _legacy_oa(order):
    fields = {"doctype": "OA Purchase Request", "oa_code": OA, "process_instance_id": "QA-INSTANCE-A",
        "target_company": COMPANY, "purchase_order": order, "apply_date": nowdate()}
    # Seed a read-only reverse association. This fixture does not import or approve a source.
    frappe.get_doc(fields).insert(ignore_mandatory=True, set_name=OA)


def _partial_invoice(receipt):
    projection = actions.preview_document("Purchase Receipt", receipt, "Purchase Invoice")["document"]
    changes = {"bill_no": "QA-BILL-001", "bill_date": nowdate(), "items": [
        {"key": row["key"], "qty": 2 if i == 0 else 0} for i, row in enumerate(projection["items"])
    ]}
    result = actions.save_document_draft("Purchase Receipt", receipt, "Purchase Invoice", changes, str(uuid4()),
        expected_source_modified=projection["source_modified"])
    invoice = result["document"]
    confirmed = actions.submit_document("Purchase Invoice", invoice["name"], invoice["modified"], request_id=str(uuid4()))
    assert not confirmed.get("failed"), confirmed
    assert frappe.db.count("GL Entry", {"voucher_no": invoice["name"], "is_cancelled": 0}) > 0
    return frappe.get_doc("Purchase Invoice", invoice["name"])


def _split_on_accounting_headers(first, second):
    first.cost_center = "QPF-CC-A"
    second.cost_center = "QPF-CC-B"
    assert actions._merge_signature(first) != actions._merge_signature(second)


def _version(doc):
    return {"name": doc.name, "modified": str(doc.modified)}


if __name__ == "__main__":
    frappe.init(site=SITE)
    frappe.connect()
    try:
        assert frappe.conf.db_name == DB and frappe.conf.db_host == "db"
        if not frappe.get_meta("Purchase Order").has_field("custom_oa_logistics_code"):
            from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

            create_custom_fields({"Purchase Order": [{"fieldname": "custom_oa_logistics_code",
                "label": "QA Logistics Number", "fieldtype": "Data"}]})
            frappe.db.commit()
        info = run()
        if "--keep" in sys.argv:
            from frappe.desk.page.setup_wizard.setup_wizard import enable_setup_wizard_complete

            for app in ("frappe", "erpnext"):
                enable_setup_wizard_complete(app)
            frappe.db.set_single_value("System Settings", "setup_complete", 1)
            roles = ("System Manager", "Purchase Manager", "Stock Manager", "Accounts Manager", "Purchase User",
                "Stock User", "Accounts User")
            frappe.get_doc({"doctype": "User", "email": FLOW_USER, "first_name": "Purchase QA", "language": "zh",
                "send_welcome_email": 0, "new_password": os.environ["QA_PASSWORD"],
                "roles": [{"role": role} for role in roles]}).insert()
            frappe.db.commit()
        print(json.dumps(info))
    finally:
        frappe.db.rollback()
        frappe.destroy()
