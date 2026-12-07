"""Stock selectors use the enabled MES series that are still on sale in CRM."""

from __future__ import annotations

from dataclasses import dataclass

from . import inventory_detail_service as inventory
from .inventory_mes_client import MesCatalogUnavailable, read_projection

CACHE_KEY = "inventory_active_product_series"
LAST_VERIFIED_KEY = "inventory_active_product_series_last_verified"


@dataclass(frozen=True)
class ProductSeries:
	code: str
	label: str
	stage_prefixes: tuple[str, ...]
	mold_codes: frozenset[str]

	def matches(self, category: str, item_code: str) -> bool:
		if category == "mold":
			return item_code in self.mold_codes
		if category == "semi_finished":
			return item_code.startswith(self.stage_prefixes)
		return item_code.startswith(self.code)

	def option(self) -> dict[str, str]:
		return {"value": self.code, "label": self.label}


def active_series() -> list[ProductSeries] | None:
	frappe = inventory.frappe
	cache = getattr(frappe, "cache", None)
	rows = cache.get_value(CACHE_KEY) if cache else None
	if rows is None:
		try:
			rows = read_projection("inventory-products")
		except MesCatalogUnavailable:
			previous = cache.get_value(LAST_VERIFIED_KEY) if cache else None
			if cache:
				cache.set_value(CACHE_KEY, previous or [], expires_in_sec=15)
			rows = previous or []
		else:
			if rows is None:
				return None
			if not isinstance(rows, list):
				return []
			if cache:
				cache.set_value(CACHE_KEY, rows, expires_in_sec=300)
				cache.set_value(LAST_VERIFIED_KEY, rows, expires_in_sec=1800)
	return [_product(row) for row in rows]


def _product(row: dict) -> ProductSeries:
	code = row["code"]
	label = " · ".join(dict.fromkeys(name for name in (row["name_es"], row["name_zh"], code) if name))
	# ERP stage codes retain the series letters for stock from earlier processes.
	prefixes = (code.rstrip("0123456789") or code, *row["stages"])
	return ProductSeries(code, label, prefixes, frozenset(row["molds"]))
