"""Permission-scoped product and warehouse navigation for the Mexico inventory pages."""

from __future__ import annotations

from dataclasses import dataclass

from . import inventory_detail_service as inventory

COMPANY = "YUEWEI MX"
COMPANY_SUFFIX = " - YWFM"
WAREHOUSE_RENAMES = {
	"INVENTARIO SEMITERMINADO": "Almacén de semielaborados 半成品仓",
	"INVENTARIO TERMINADO": "Almacén de productos terminados 成品仓",
	"Almacén de moldes": "Almacén de moldes 模具仓",
}
WAREHOUSE_ROOTS = {
	"semi_finished": ("INVENTARIO SEMITERMINADO",),
	"finished_goods": ("INVENTARIO TERMINADO",),
	"mold": ("Almacén de moldes",),
	"material": ("INVENTARIO ALMACÉN GENERAL", "ALMACEN IML"),
}
LEGACY_BALANCE_WAREHOUSES = {"semi_finished": "半成品 - YWFM", "finished_goods": "成品 - YWFM"}


def legacy_issue_warehouses(company: str) -> frozenset[str]:
	"""Historical Mexico balance accounts with no physical picking location."""
	if company != COMPANY:
		return frozenset()
	return frozenset((*LEGACY_BALANCE_WAREHOUSES.values(), "IML 仓库" + COMPANY_SUFFIX))


@dataclass(frozen=True)
class WarehouseScope:
	names: tuple[str, ...]
	pending: tuple[str, ...]
	locations: dict[str, dict[str, str]]
	choices: tuple[str, ...]

	@property
	def storage_locations(self) -> tuple[str, ...]:
		return tuple(name for name, display in self.locations.items() if not display.get("location_pending"))


def warehouse_scope(category: str, selected: str = "") -> WarehouseScope:
	frappe = inventory.frappe
	root_names = WAREHOUSE_ROOTS[category]
	root_ids = {
		label + COMPANY_SUFFIX
		for name in root_names
		for label in (name, WAREHOUSE_RENAMES.get(name, name))
	}
	fields = ["name", "warehouse_name", "parent_warehouse", "is_group", "lft", "rgt"]
	active = {"company": COMPANY, "disabled": 0}
	# A permitted leaf can be visible even when the root is not a selectable link.
	roots = frappe.get_all("Warehouse", filters={**active, "is_group": 1, "name": ["in", sorted(root_ids)]},
		fields=fields, limit_page_length=0)
	warehouses = frappe.get_list("Warehouse", filters=active, fields=fields, order_by="name asc", limit_page_length=0)
	by_name = {row["name"]: row for row in warehouses}
	branches = {}
	for row in warehouses:
		for root in roots:
			if _inside(row, root):
				branches[row["name"]] = root
				break
	if selected and selected not in branches:
		frappe.throw(inventory._("没有权限查看所选仓库。"), frappe.PermissionError)

	leaves = [
		row for row in warehouses
		if row["name"] in branches and not row["is_group"] and (not selected or _inside(row, by_name[selected]))
	]
	locations = {
		row["name"]: _location_display(row, branches[row["name"]], by_name)
		for row in leaves
	}
	pending = []
	legacy = LEGACY_BALANCE_WAREHOUSES.get(category)
	if not selected and legacy in by_name and legacy not in locations and not by_name[legacy]["is_group"]:
		pending.append(legacy)
	return WarehouseScope(
		names=tuple(locations) + tuple(pending),
		pending=tuple(pending),
		locations=locations,
		choices=tuple(branches),
	)


def _inside(row: dict, root: dict) -> bool:
	return root["lft"] <= row["lft"] <= row["rgt"] <= root["rgt"]


def _location_display(row: dict, root: dict, by_name: dict[str, dict]) -> dict[str, str]:
	parent = by_name.get(row["parent_warehouse"]) or root
	parent_label = parent["warehouse_name"]
	previous = next((old for old, new in WAREHOUSE_RENAMES.items() if new == parent_label), parent_label)
	for label in dict.fromkeys((parent_label, previous)):
		display = inventory._warehouse_display_fields({
			"warehouse": row["name"], "warehouse_name": row["warehouse_name"],
			"parent_warehouse": root["name"], "parent_warehouse_name": label,
		})
		if display["warehouse_location"]:
			return display
	if inventory._is_location_code(row["warehouse_name"]):
		return {"display_warehouse": root["name"], "warehouse_location": row["warehouse_name"]}
	return {
		"display_warehouse": root["name"],
		"warehouse_location": "",
		"location_pending": True,
	}


@inventory._whitelist
def warehouse_query(doctype, txt, searchfield, start, page_len, filters):
	"""Return only selectable warehouses for the scoped inventory link field."""
	inventory._require_categorized_inventory_read_permission()
	inventory._require_company_permission(COMPANY)
	parsed = inventory._parse_filters(filters)
	category = parsed.get("category")
	inventory.get_category_definition(category)
	scope = warehouse_scope(category)
	choices = scope.choices
	if inventory._truthy(parsed.get("storage_only")):
		from .inventory_location_edit import stock_entry_warehouses

		inventory._require_stock_entry_create_permission()
		choices = stock_entry_warehouses(scope.storage_locations)
	term = inventory._text(txt).casefold()
	matches = sorted((name for name in choices if term in name.casefold()),
		key=lambda name: (name.casefold() != term, name.casefold()))
	offset = inventory._parse_start(start)
	length = max(1, min(100, inventory._parse_start(page_len)))
	return [(name,) for name in matches[offset : offset + length]]


def exact_sku(context: dict, filters: dict) -> str:
	code = inventory._text(filters.get("exact_sku"))
	if code:
		return code
	keyword = inventory._text(filters.get("keyword"))
	if not keyword:
		return ""
	if keyword in context["items"]:
		return keyword
	if context["sku_field"]:
		matches = inventory.frappe.get_list("Item", filters={
			"custom_sku": keyword, "name": ["in", context["items"]],
		}, pluck="name", limit_page_length=2)
		if len(matches) == 1:
			return matches[0]
	return ""
