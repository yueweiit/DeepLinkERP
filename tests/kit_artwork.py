"""Run with the synthetic CRM KitContractTest directory. Only the Frappe/HTTP boundary is stubbed."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch

import requests


class Order(dict):
	docstatus = 1
	name = "SA-KIT"

	def check_permission(self, action):
		assert action == "read"
		if not self["allowed"]:
			raise PermissionError


def reject(operation):
	try:
		operation()
	except (PermissionError, ValueError):
		return
	raise AssertionError("unexpected artwork access")


def fail(message):
	raise ValueError(message)


def run(directory):
	root = Path(__file__).resolve().parents[1]
	frappe = SimpleNamespace(whitelist=lambda **kw: lambda f: f, conf={"alterna_kit_enabled": 1},
		throw=fail, _=str)
	sales = SimpleNamespace(get_crm_status_api_url=lambda: "https://test.invalid/crm/external/receive/status",
		get_crm_status_api_key=lambda: "no-credential", get_crm_status_api_verify_ssl=lambda: True)
	pkg = ModuleType("crm_integration.crm_integration")
	pkg.sales_order = sales
	spec = importlib.util.spec_from_file_location("kit", root / "crm_integration/crm_integration/kit.py")
	kit = importlib.util.module_from_spec(spec)
	with patch.dict(sys.modules, {"frappe": frappe, "crm_integration.crm_integration": pkg}), patch.object(requests, "post") as post:
		spec.loader.exec_module(kit)
		for phase in "ABM":
			doc = Order(json.loads((directory / f"erp-{phase}.json").read_text()))
			doc["custom_kit_receipt"] = doc.pop("kit_receipt")
			for idx, row in enumerate(doc["items"], 1):
				row.update(name=f"ROW-{phase}-{idx}", idx=idx)
			if phase == "M":
				assert [r["qty"] for r in doc["items"]] == [150, 120]
			line = doc["items"][-1]
			raw = line["custom_kit"]
			assert len(raw["plates"]) == (4 if phase == "A" else 5)
			frappe.get_doc = Mock(return_value=doc)
			doc["allowed"] = False
			post.reset_mock()
			reject(lambda: kit.artwork(doc.name, line["name"], "1"))
			doc["allowed"] = True
			reject(lambda: kit.artwork(doc.name, "UNRELATED", "1"))
			reject(lambda: kit.artwork(doc.name, line["name"], "-1"))
			doc.docstatus = 2
			reject(lambda: kit.artwork(doc.name, line["name"], "1"))
			doc.docstatus = 1
			post.assert_not_called()
			count = 0
			for plate in raw["plates"]:
				slot = str(plate["slot"])
				if not plate["print"]:
					reject(lambda: kit.artwork(doc.name, line["name"], slot))
					continue
				count += 1
				sha = plate["source_sha256"]
				image = next((directory / phase).glob("*" + sha + ".*")).read_bytes()
				post.return_value = SimpleNamespace(status_code=200, content=image)
				for download in ("0", "1"):
					resp = kit.artwork(doc.name, line["name"], slot, download)
					assert resp.data == image and hashlib.sha256(resp.data).hexdigest() == sha
					assert resp.headers["Content-Disposition"].startswith("inline" if download == "0" else "attachment")
					assert "no-store" in resp.headers["Cache-Control"]
					assert post.call_args.args[0] == "https://test.invalid/crm/external/receive/kit-artwork"
					assert post.call_args.kwargs["json"]["crmOrderItemId"] == line["custom_crm_order_item_id"]
					assert post.call_args.kwargs["json"]["proofId"] == plate["proof_id"]
					assert post.call_args.kwargs["allow_redirects"] is False
				post.return_value = SimpleNamespace(status_code=200, content=image + b"corrupt")
				reject(lambda: kit.artwork(doc.name, line["name"], slot))
			assert count == (2 if phase == "A" else 3)
			print(phase, count, "prints, preview/download bytes matched; denied cross-line, tampered, cancelled and unauthorized")
			# A second product series is governed by the same receipt and transaction code, not an Alterna prefix.
			raw["sku"] = line["item_code"] = "ABC0001121831"
			raw.pop("digest")
			raw["digest"] = hashlib.sha256(kit.encode(raw).encode()).hexdigest()
			doc["custom_kit_receipt"][line["custom_crm_order_item_id"]] = raw["digest"]
			assert kit.verify(doc)
			line["item_code"] = "UNRELATED"
			reject(lambda: kit.verify(doc))


if __name__ == "__main__":
	run(Path(sys.argv[1]))
