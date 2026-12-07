(function (root) {
 "use strict";
 const t = text => (root.__ || (value => value))(text);
 const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
 const types = {
  "Purchase Order": ["采购订单", "purchase-order", "purchase-order/view/list"],
  "Purchase Receipt": ["采购入库", "purchase-receipt", "purchase-receipt/view/list"],
  "Purchase Invoice": ["采购应付", "purchase-invoice", "purchase-payables"],
 };
 const service = "deeplinkerp_branding.services.purchase_workflow.";
 const label = key => esc(t(key));
 const link = (type, name) => `<a href="/desk/${types[type][1]}/${encodeURIComponent(name)}">${esc(name)}</a>`;
 const quantity = value => root.DeepLinkERPPurchasePayments.formatQuantity(value);
 const money = (value, currency) => root.DeepLinkERPPurchasePayments.formatMoney(value, currency);
 const isPart = (value, percent) => value != null && Number.isFinite(Number(value)) && Number(value) >= percent;
 let requestedEditor = null;
 function openOrderEditor(name) {
  if (!name) return;
  requestedEditor = name;
  return root.frappe.set_route("Form", "Purchase Order", name);
 }

 function approvals(refs = []) {
  return refs.map(ref => {
   const number = esc(ref.number);
   if (!number) return "";
   try {
    const url = new URL(ref.approval_url);
    const route = "#/plainapproval?";
    const orgs = url.searchParams.getAll("corpid");
    const instances = new URLSearchParams(url.hash.slice(route.length)).getAll("procInstId");
    if (url.origin === "https://aflow.dingtalk.com" && !url.username && !url.password &&
        url.pathname === "/dingtalk/web/query/pchomepage.htm" &&
        url.searchParams.get("from") === "oflow" && url.searchParams.get("op") === "true" &&
        orgs.length === 1 && /^[A-Za-z0-9_-]{1,180}$/.test(orgs[0]) &&
        url.hash.startsWith(route) && instances.length === 1 && /^[A-Za-z0-9_+/=-]{1,180}$/.test(instances[0])) {
     return `<a class="dlp-po-approval" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer" title="${label("打开钉钉原审批")}">${number} <span aria-hidden="true">↗</span></a>`;
    }
   } catch { /* A historical record can have no verified instance. */ }
   return `<span title="${label("缺少可核对的钉钉原审批关联")}">${number}</span>`;
  }).filter(Boolean).join(" · ") || "—";
 }

 function itemSummary(progress) {
  if (!progress || progress.state === "restricted") return "—";
  const visible = new Set(progress.item_fields || []), items = new Map();
  for (const row of progress.items || []) {
   const name = visible.has("item_name") && row.item_name;
   const code = visible.has("item_code") && row.item_code;
   if (name || code) items.set(code || name, name || items.get(code) || code);
  }
  const values = [...new Set(items.values())];
  if (!values.length) return "—";
  const extra = values.length > 2 ? ` +${values.length - 2}` : "";
  return `<span title="${esc(values.join(" · "))}">${esc(values.slice(0, 2).join(" · "))}${extra}</span>`;
 }

 function billingStatus(doc) {
  if (doc.docstatus === 0) return "草稿";
  if (doc.docstatus === 2) return "已取消";
  if (doc.is_return) return "退货";
  if (doc.per_billed == null) return "应付进度不可见";
  if (isPart(doc.per_billed, 100)) return "已全额建应付";
  if (doc.per_billed > 0) return "部分已建应付";
  return doc.draft_invoices?.length ? "应付草稿" : "待建应付";
 }

 function navigation(current, host = root) {
  const canRead = type => host.frappe.model.can_read?.(type);
  const canOpenPayables = canRead("Payment Entry") && Object.hasOwn(host.frappe.boot?.page_info || {}, "purchase-payables");
  return `<nav class="dlp-procurement-tabs" aria-label="${label("采购流程")}">${Object.entries(types)
   .filter(([type]) => type === current || (canRead(type) && (type !== "Purchase Invoice" || canOpenPayables)))
   .map(([type, [text, , route]]) => `<a href="/desk/${route}"${type === current ? ' class="active" aria-current="page"' : ""}>${label(text)}</a>`).join("")}</nav>`;
 }

 function mountList(c, type) {
  c.$procurementTabs?.remove();
  c.$procurementTabs = c.root.$(navigation(type, c.root)).insertBefore(c.$filters);
 }

 async function mountForm(frm, reversal) {
  const type = frm.doctype, doc = frm.doc;
  if (!types[type]) return;
  const layout = frm.layout, name = doc.name;
  const generation = frm.dlpWorkflowGeneration = (frm.dlpWorkflowGeneration || 0) + 1;
  layout.wrapper.children(".dlp-purchase-flow").remove();
  layout.page.removeClass("dlp-purchase-native-hidden");
  if (frm.is_new() || !Array.isArray(doc.items)) {
   root.DLPDeskFirstLoad?.formReady(frm);
   await reversal;
   return;
  }
  const current = () => frm.dlpWorkflowGeneration === generation && frm.doc.name === name && root.cur_frm === frm;
  const title = type === "Purchase Order" ? "订购物料与服务" : type === "Purchase Receipt" ? "入库明细" : "应付明细";
  if (type === "Purchase Order") frm.page.set_title(name);
  const box = root.$(`<section class="dlp-purchase-flow">${navigation(type)}
   <div class="dlp-flow-heading"><div class="dlp-flow-facts">${facts(doc, type)}</div>
   <button type="button" class="btn btn-default btn-sm dlp-flow-toggle" aria-expanded="false">${label("查看原单")}</button></div>
   <div class="dlp-flow-business"><div class="dlp-flow-progress"></div><h4>${label(title)}</h4>${lines(doc, type)}
   <div class="dlp-flow-links"></div></div></section>`).insertBefore(layout.page);
  const toggle = box.find(".dlp-flow-toggle");
  const showNative = open => {
   layout.page.toggleClass("dlp-purchase-native-hidden", !open);
   box.find(".dlp-flow-business").prop("hidden", open);
   box.find(".dlp-flow-actions").prop("hidden", open);
   toggle.attr("aria-expanded", String(open)).text(t(open ? "返回业务明细" : "查看原单"));
   frm.dlpWorkflowNative = open ? name : null;
  };
  const editRequested = type === "Purchase Order" && requestedEditor === name;
  if (editRequested) requestedEditor = null;
  showNative(frm.is_dirty() || frm.dlpWorkflowNative === name || Boolean(root.location.hash) || (editRequested && doc.docstatus === 0));
  root.DLPDeskFirstLoad?.formReady(frm);
  toggle.on("click", () => {
   const open = toggle.attr("aria-expanded") !== "true";
   if (!open && frm.is_dirty()) {
    root.frappe.show_alert({ message: t("请先保存原单，再办理后续操作"), indicator: "orange" });
    return;
   }
   showNative(open);
  });
  try {
   const [{ message }, verifiedReversal] = await Promise.all([root.frappe.call({
    method: service + "get_document_flow", type: "GET", args: { doctype: type, name }, silent: true,
   }), reversal]);
   if (current()) renderFlow(box, doc, type, message, verifiedReversal);
  } catch {
   if (current()) box.find(".dlp-flow-links").text(t("关联进度不可见，请核对权限或刷新"));
  }
 }

 function facts(doc, type) {
  return [doc.supplier_name || doc.supplier, doc.transaction_date || doc.posting_date, doc.company,
   doc.currency, type === "Purchase Invoice" && doc.bill_no ? `${t("供应商发票号")} ${doc.bill_no}` : "",
   type === "Purchase Invoice" && doc.due_date ? `${t("到期日")} ${doc.due_date}` : ""]
   .map((value, index) => value ? `<span${index === 0 ? ' class="dlp-flow-supplier"' : ""}>${esc(value)}</span>` : "").join("");
 }

 function lines(doc, type) {
  const order = type === "Purchase Order", receipt = type === "Purchase Receipt";
  const formatAmount = value => money(value, doc.currency);
  const cols = [
   ["item_code", "物料编码"], ["item_name", "物料名称"], ["uom", "单位"],
   ["qty", order ? "订购数量" : receipt ? "本次入库" : "本次计费数量", item => esc(quantity(item.qty))],
   ...(order ? [
    ["received_qty", "已入库数量", item => doc.docstatus === 1 ? esc(quantity(item.received_qty)) : "—"],
    ["received_qty", "待收货数量", item => doc.docstatus === 1 && item.received_qty != null && item.qty != null ? esc(quantity(Math.max(0, item.qty - item.received_qty))) : "—"],
   ] : receipt ? [["warehouse", "收料仓"]] : []),
   ["rate", "单价", item => formatAmount(item.rate)], ["amount", "金额", item => formatAmount(item.amount)],
  ].filter(([field]) => doc.items.some(item => Object.hasOwn(item, field)));
  if (!cols.length) return "";
  return `<div class="dlp-flow-table"><table class="table"><thead><tr>${cols.map(([, text]) => `<th scope="col">${label(text)}</th>`).join("")}</tr></thead>
   <tbody>${doc.items.map(item => `<tr>${cols.map(([field, , format]) => `<td class="${format ? "text-right" : ""}">${format ? format(item) : esc(item[field] || "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
 }

 function renderFlow(box, doc, type, chain, reversal) {
  const order = type === "Purchase Order", receipt = type === "Purchase Receipt";
  const actions = root.DeepLinkERPPurchasePayments;
  const metric = (key, value) => `<div><span>${label(key)}</span><strong>${value}</strong></div>`;
  const formatBalances = field => (chain.balances || []).map(row => money(row[field], row.currency)).join(" · ") || "—";
  const progress = chain.order_progress?.find(row => row.name === doc.name);
  const orderQuantities = field => (progress?.units || []).map(row => `${esc(quantity(row[field]))} ${esc(row.uom)}`).join(" · ") || "—";
  const stats = order
   ? [["订单金额", money(doc.grand_total, doc.currency)], ["已入库", doc.docstatus === 1 ? orderQuantities("received") : "—"],
      ["待收货", doc.docstatus === 1 ? orderQuantities("pending") : "—"]]
   : receipt
    ? [["本次入库金额", money(doc.grand_total, doc.currency)], ["应付进度", label(billingStatus({ ...doc, draft_invoices: chain.draft_invoices }))],
       [chain.shared_payable || chain.invoices?.some(row => row.shared) ? "共享应付整单余额" : "未付余额", formatBalances("outstanding")]]
    : [["应付原币金额", money(doc.grand_total, doc.currency)], ["已付 / 核销", money(chain.balance?.settled, chain.balance?.currency)],
       ["未付余额", money(chain.balance?.outstanding, chain.balance?.currency)]];
  const related = (key, html) => html ? `<div><span>${label(key)}</span> ${html}</div>` : "";
  const linked = (key, type, names) => related(key, (names || []).map(name => link(type, name)).join(" · "));
  const blocked = actions.reversalBlocked(reversal || chain.reversal);
  box.find(".dlp-flow-progress").html(stats.map(row => metric(...row)).join(""));
  if (chain.supplier_pending) box.find(".dlp-flow-supplier").text(t("供应商待确认"));
  const shipment = chain.shipment_reference;
  box.find(".dlp-flow-facts").append(order ? `<span>${label("钉钉审批号")} ${approvals(chain.approvals)}</span>`
   : shipment ? `<span>${label("物流批次")} ${esc(shipment)}</span>` : "");
  const controls = !blocked && order && chain.receipt_eligibility?.allowed
   ? actions.orderReceiptAction({ ...doc, receipt_eligibility: chain.receipt_eligibility })
   : !blocked && receipt
    ? (chain.draft_invoices || []).map(row => invoiceButton(doc.name, row.name)).join(" ") +
      (chain.can_create_invoice ? invoiceButton(doc.name) : "") +
      (chain.can_create ? ` <button type="button" class="btn btn-default btn-sm dlp-receipt-pay" data-name="${esc(doc.name)}">${label("付款 / 继续付款")}</button>` : "")
    : "";
  box.find(".dlp-flow-links").html(`<h4>${label("关联单据")}</h4>${
   !order ? linked("来源采购订单", "Purchase Order", chain.orders) : ""}${
   !receipt ? linked("关联采购入库", "Purchase Receipt", chain.receipts) : ""}${
   (order || receipt) ? linked("关联采购应付", "Purchase Invoice", chain.invoices?.map(row => row.name)) : ""}${
   (order || receipt) && root.frappe.model.can_read("Payment Entry") ? `<div><button type="button" class="btn btn-link btn-sm dlp-flow-records">${label("采购付款记录")}</button></div>` : ""}${
   (chain.warnings || []).length ? `<details><summary>${label("查看核对提示")}</summary><ul>${chain.warnings.map(w => `<li>${label(w)}</li>`).join("")}</ul></details>` : ""}${
   controls ? `<div class="dlp-flow-actions">${controls}</div>` : ""}`);
  box.find(".dlp-flow-heading").append(box.find(".dlp-flow-actions").prop("hidden",
   box.find(".dlp-flow-toggle").attr("aria-expanded") === "true"));
  box.find(".dlp-flow-records").on("click", () => actions.recordsRoute(chain));
 }

 function invoiceButton(name, draft) {
  return `<button type="button" class="btn btn-primary btn-sm dlp-receipt-invoice" data-name="${esc(name)}" data-target="${esc(draft)}">${label(draft ? "继续应付草稿" : "创建采购应付")}</button>`;
 }

 function plannedQuantities(materials, selected) {
  const planned = {};
  for (const line of materials?.state === "ok" ? materials.lines : [])
   for (const row of line.allocations) if (selected.has(row.order)) planned[row.line] = (planned[row.line] || 0) + Number(row.qty);
  return Object.keys(planned).length ? planned : null;
 }

 function materialsHTML(materials, selected) {
  if (!materials || materials.state === "unavailable") return "";
  const note = text => `<p class="text-muted">${label(text)}</p>`;
  if (materials.state === "restricted") return note("当前账号不能查看物流物料清单；可按订单号手动选单");
  if (materials.state === "not_found") return note("没有找到该编号的物流批次物料清单");
  if (materials.state !== "ok") return note("物流物料清单暂时读取失败；可按订单号手动选单");
  const batch = materials.batch;
  const chip = (tone, text) => `<span class="dlp-chip dlp-tone-${tone}">${esc(text)}</span>`;
  const state = line => {
   const used = line.allocations.filter(row => selected.has(row.order)).reduce((sum, row) => sum + Number(row.qty), 0);
   const tags = [!line.allocations.length ? chip("danger", t("无待入库订单"))
    : used + 1e-9 < line.shipped_qty ? chip("warning", `${t("未匹配")} ${quantity(line.shipped_qty - used)}`) : chip("success", t("已匹配"))];
   if (line.unit_mismatch) tags.push(chip("warning", t("单位不同，请核对")));
   if (line.candidate_orders > 1) tags.push(chip("muted", t("多张订单可匹配")));
   return tags.join(" ");
  };
  const orders = line => line.allocations.map(row => `${link("Purchase Order", row.order)} × ${esc(quantity(row.qty))} ${esc(row.uom || "")}`).join("<br>") || "—";
  const facts = [["物流批次", batch.batch_no || batch.name], ["运单号", batch.waybill_no], ["柜号", batch.container_no]]
   .filter(([, value]) => value).map(([key, value]) => `${label(key)} ${esc(value)}`).join(" · ");
  return `<h4>${label("本票物料清单")}</h4><p class="text-muted">${facts}</p>${materials.lines.length ? `<div class="dlp-flow-table"><table class="table"><thead><tr>${
   ["物料编码", "物料名称", "本次运输", "匹配订单", "状态"].map(key => `<th scope="col">${label(key)}</th>`).join("")}</tr></thead><tbody>${
   materials.lines.map(line => `<tr><td>${esc(line.material_code)}</td><td>${esc(line.item_name)}</td><td>${esc(quantity(line.shipped_qty))} ${esc(line.unit)}</td><td>${orders(line)}</td><td>${state(line)}</td></tr>`).join("")}</tbody></table></div>` : note("该批次没有物料行")}${
   materials.truncated ? note("物料行过多，只显示前 500 行") : ""}`;
 }

 function openShipmentPicker() {
  const actions = root.DeepLinkERPPurchasePayments;
  const drawer = actions.createDrawer("按物流收货", true);
  if (!drawer) return;
  const selected = new Map();
  let matches = [], boundReference = "", materials = null;
  actions.drawerBody(drawer, `<div class="dlp-shipment-controls">
   <label>${label("运单号 / 批次号 / 审批号")}<input class="form-control" data-shipment-reference maxlength="140"></label>
   <button type="button" class="btn btn-default" data-shipment-search="reference">${label("查关联订单")}</button>
   <label>${label("追加采购订单")}<input class="form-control" data-order-search maxlength="140"></label>
   <button type="button" class="btn btn-default" data-shipment-search="order_search">${label("查订单")}</button>
   </div><div class="dlp-shipment-materials"></div><div class="dlp-shipment-results"></div><p class="dlp-shipment-notice text-muted" role="status"></p>`);
  const status = drawer.panel.find(".dlp-shipment-notice");
  const next = root.$(`<button type="button" class="btn btn-primary">${label("核对本次收货")}</button>`).appendTo(drawer.panel.find("footer"));
  const show = () => {
   const rows = [...new Map([...selected.values(), ...matches].map(row => [row.name, row])).values()];
   drawer.panel.find(".dlp-shipment-results").html(rows.length ? `<div class="dlp-flow-table"><table class="table"><thead><tr><th></th>${
    ["采购订单号", "供应商", "公司", "已收货%", "状态"].map(key => `<th scope="col">${label(key)}</th>`).join("")}
    </tr></thead><tbody>${rows.map(row => `<tr><td><input type="checkbox" data-shipment-order="${esc(row.name)}" aria-label="${esc(row.name)}"${
     selected.has(row.name) ? " checked" : ""}${row.eligible ? "" : " disabled"}></td>
     <td>${esc(row.name)}</td><td>${esc(row.supplier_name || row.supplier)}</td><td>${esc(row.company)}</td>
     <td>${esc(quantity(row.per_received))}%</td><td>${label(row.eligible ? "待收货" : row.reason)}</td></tr>`).join("")}</tbody></table></div>` : "");
   drawer.panel.find(".dlp-shipment-materials").html(materialsHTML(materials, selected));
   next.prop("disabled", drawer.busy || !selected.size);
  };
  const referenceInput = drawer.panel.find("[data-shipment-reference]");
  function bindReference() {
   const reference = referenceInput.val().trim();
   if (reference !== boundReference) {
    boundReference = reference;
    selected.clear();
    matches = [];
    materials = null;
    status.text("");
    show();
   }
   return reference;
  }
  referenceInput.on("input.dlpShipment", bindReference);
  drawer.panel.on("change.dlpShipment", "[data-shipment-order]", event => {
   const name = event.target.dataset.shipmentOrder;
   if (event.target.checked) {
    if (selected.size >= 100) { event.target.checked = false; drawer.error(new Error(t("每次最多选择 100 张采购订单"))); return; }
    const row = matches.find(item => item.name === name);
    if (row?.eligible) selected.set(name, row);
   } else selected.delete(name);
   show();
  });
  drawer.panel.on("click.dlpShipment", "[data-shipment-search]", async event => {
   if (drawer.busy) return;
   const reference = bindReference();
   const field = event.currentTarget.dataset.shipmentSearch;
   if (!reference) { drawer.error(new Error(t("请填写本次收货的物流编号"))); return; }
   const value = field === "reference" ? reference : drawer.panel.find("[data-order-search]").val().trim();
   if (!value) { drawer.error(new Error(t("请输入物流编号或采购订单号"))); return; }
   drawer.error(new Error(" ")); status.text(""); drawer.setBusy(true);
   try {
    const shipped = field === "reference" ? Promise.resolve(root.frappe.call({ method: "deeplinkerp_branding.services.shipment_materials.get_shipment_materials", type: "GET", args: { reference }, silent: true }))
     .then(({ message }) => message, error => ({ state: "error", message: error?.message })) : null;
    const { message } = await root.frappe.call({ method: service + "find_receiving_orders", type: "GET", args: { [field]: value }, silent: true });
    const listed = shipped ? await shipped : materials;
    if (!drawer.alive() || reference !== boundReference) return;
    materials = listed;
    matches = [...new Map([...(message.orders || []), ...(shipped && materials?.orders || [])].map(row => [row.name, row])).values()];
    for (const row of matches) if (selected.has(row.name)) {
     if (row.eligible) selected.set(row.name, row); else selected.delete(row.name);
    }
    // Orders the material list matched are the likely receipt; the user can still untick or add orders.
    if (shipped) for (const row of materials?.orders || []) if (row.eligible && selected.size < 100) selected.set(row.name, row);
    if (!matches.length) status.text(t(field === "reference" ? "没有找到已关联订单，可以按订单号追加" : "没有符合条件的订单"));
    else if (message.has_more) status.text(t("只显示前 100 张，请缩小查询范围"));
   } catch (error) { if (drawer.alive()) drawer.error(error); }
   finally { if (drawer.alive()) { drawer.setBusy(false); show(); } }
  });
  next.on("click", () => {
   const reference = bindReference();
   if (!selected.size || drawer.busy) return;
   if (!reference) { drawer.error(new Error(t("请填写本次收货的物流编号"))); return; }
   drawer.close(true);
   const planned = plannedQuantities(materials, selected);
   return actions.batchDocumentDrawer("Purchase Order", [...selected.values()].map(({ name, modified }) => ({ name, modified })),
    "Purchase Receipt", planned ? { reference, quantities: planned } : { reference });
  });
  show();
 }

 root.DeepLinkERPPurchaseWorkflow = { approvals, billingStatus, itemSummary, mountList, mountForm, openOrderEditor, openShipmentPicker, link, plannedQuantities, materialsHTML };
})(globalThis);
