"""Export the warehouse view with one spreadsheet row per material line."""

import re

import frappe
from frappe.core.doctype.access_log.access_log import make_access_log
from frappe.desk.reportview import validate_args
from frappe.desk.utils import provide_binary_file
from frappe.utils.xlsxutils import get_default_xlsx_styles, make_xlsx

from .material_request_workspace import MR, PICK_HINTS, _fields, get_workspace
from .unified_purchase_service import _require_export_permission

COLUMNS = {
    "custom_picking_request_no": "需求单号", "department": "申请部门", "mr_spec": "规格",
    "custom_odt": "ODT", "mr_item_name": "物料名称", "mr_item_code": "物料编码",
    "mr_availability": "发料提示", "mr_pending": "待发数量", "mr_unit": "单位", "mr_location": "发料库位", "mr_product": "产品",
    "mr_process": "生产工序", "schedule_date": "需求日期", "status": "状态", "mr_link_state": "生产单关联",
    "custom_mes_issue_category": "申请类别", "mr_requested": "需求数量",
    "mr_issued": "已发料数量", "company": "公司", "custom_material_request_no": "MES申请号",
    "transaction_date": "申请日期", "set_from_warehouse": "来源仓库", "per_ordered": "已发料/履行%",
    "owner": "创建人",
}
LINE = {"mr_item_code": "item_code", "mr_spec": "spec", "mr_location": "location", "mr_pending": "pending",
        "mr_requested": "qty", "mr_issued": "issued"}
CATEGORIES = {"consumable": "消耗品", "raw_material": "原料申请", "semi_finished": "半成品申请",
              "unclassified": "未分类", "consumable_replenishment": "通用补料"}


def _row(doc, context, line, spanish):
    source = context.get("source") or {}
    def localized(pair):
        if not pair:
            return None
        return (pair[1] or frappe._(pair[0] or "")) if spanish else (pair[0] or pair[1])
    item_name = line.get("item_name") or ""
    item_parts = re.fullmatch(r"(.+?[\u3400-\u9fff）)])\s+([A-Za-zÁÉÍÓÚÑáéíóúñ].*)", item_name)
    unit = re.split("[:：]", line.get("uom") or "", maxsplit=1)
    link = {"production": "已关联", "general": "通用补料"}.get(source.get("kind"))
    if not link and (doc.get("custom_odt") or doc.get("custom_material_request_no")):
        link = "MES 暂不可用" if context.get("unavailable") else "未匹配到 MES 生产订单"
    row = dict(doc, custom_odt=source.get("odt") or doc.get("custom_odt"),
               mr_product=localized(source.get("product")), mr_link_state=frappe._(link or ""),
               mr_process=" / ".join(dict.fromkeys(localized(p) for p in line.get("stages", []) if any(p))),
               mr_item_name=localized(item_parts.groups()) if item_parts else frappe._(item_name),
               mr_unit=frappe._(unit[-1 if spanish else 0].strip()), status=frappe._(doc.get("status") or ""),
               custom_mes_issue_category=frappe._(CATEGORIES.get(doc.get("custom_mes_issue_category")) or doc.get("material_request_type") or ""))
    row.update({key: line.get(field) for key,field in LINE.items()})
    state = "done" if line.get("pending") == 0 else line.get("pick_state")
    row["mr_availability"] = frappe._(PICK_HINTS.get(state, ""))
    row["mr_location"] = line.get("bin_label") or line.get("location")
    return row


def _cell(value):
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


@frappe.whitelist()
def export_orders(columns, filters=None, or_filters=None, view="all", order_by=None, match_names=None):
    from .material_request_workspace import get_order_page

    labels = dict(odt="ODT", products="产品", materials="待领物料", requests="需求单数",
                  unfinished="未发完单数", review="需核对行数", progress="状态", company="公司", batches="生产批次号")
    keys = frappe.parse_json(columns)
    if not isinstance(keys, list) or not keys or any(not isinstance(k, str) or k not in labels for k in keys):
        frappe.throw(frappe._("导出列无效"))
    _require_export_permission(MR, [])
    data = [[frappe._(labels[k]) for k in keys]]
    start = 0
    while True:
        page = get_order_page(filters, or_filters, view, start, 100, order_by, match_names, with_batches="batches" in keys)
        _require_export_permission(MR, [{"name": n} for row in page["rows"] for n in row["members"]])
        for row in page["rows"]:
            index = 1 if (frappe.local.lang or "").startswith("es") else 0
            row["products"] = " / ".join(dict.fromkeys(p[index] or p[1-index] or "" for p in row["products"]))
            row["materials"] = ", ".join(row["materials"])
            row["batches"] = ", ".join(row["batches"])
            row["progress"] = frappe._({"pending":"待发料", "partial":"部分已发料", "issued":"已发料"}.get(row["progress"], "—"))
            data.append([_cell(row[k]) for k in keys])
        start += len(page["rows"])
        if not page["rows"] or start >= page["total_count"]:
            break
    title = frappe._("按订单领料")
    workbook = make_xlsx(data, title)
    make_access_log(doctype=MR, file_type="Excel", report_name=MR, filters=filters)
    provide_binary_file(title, "xlsx", workbook.getvalue())


@frappe.whitelist()
def export_rows(columns, filters=None, or_filters=None, order_by=None, group_by=None):
    keys = frappe.parse_json(columns)
    if isinstance(keys, list) and "name" in keys:
        # Older saved column selections include the former ERP number column.
        keys = [key for key in keys if key != "name"] or ["mr_item_code", "mr_pending", "mr_unit", "mr_location"]
    if not isinstance(keys, list) or not keys or any(key not in COLUMNS for key in keys) or len(set(keys)) != len(keys):
        frappe.throw(frappe._("导出列无效"))
    allowed = _fields(MR)
    fields = {"name", "owner", "custom_odt", "custom_material_request_no", "custom_mes_issue_category", "material_request_type"} | set(keys)
    query = frappe._dict(doctype=MR, fields=sorted(fields & allowed), filters=filters or [],
                         or_filters=or_filters or [], order_by=order_by, group_by=group_by)
    validate_args(query)
    docs = frappe.get_list(MR, fields=query.fields, filters=query.filters, or_filters=query.or_filters,
                           order_by=query.order_by, group_by=query.group_by, limit_page_length=0)
    _require_export_permission(MR, docs)
    data = [[frappe._(COLUMNS[key]) for key in keys]]
    spanish = (frappe.local.lang or "").lower().startswith("es")
    for offset in range(0, len(docs), 100):
        batch = docs[offset:offset+100]
        contexts = get_workspace([doc.name for doc in batch])
        for doc in batch:
            context = contexts.get(doc.name)
            if context is None:
                continue
            for line in context["lines"] or [{}]:
                row = _row(doc, context, line, spanish)
                data.append([_cell(row.get(key)) for key in keys])
    title = frappe._("Material Request")
    date_fields = {"schedule_date", "transaction_date"}
    metadata = [{"fieldname": key, "fieldtype": "Date" if key in date_fields else "Data"} for key in keys]
    styles = get_default_xlsx_styles(metadata, data[1:])
    # Keep the underlying numeric value in Excel while matching the warehouse display.
    quantity_style = len(styles["styles"])
    styles["styles"].append({"num_format": "#,##0.##"})
    for index, key in enumerate(keys):
        if key in {"mr_pending", "mr_requested", "mr_issued"}:
            styles["column_styles"].setdefault(index, []).append(quantity_style)
    workbook = make_xlsx(data, title, styles=styles)
    make_access_log(doctype=MR, file_type="Excel", report_name=MR, filters=query.filters)
    provide_binary_file(title, "xlsx", workbook.getvalue())
