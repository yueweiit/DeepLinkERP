(function (root) {
 const translateText = (text, args = []) => String((globalThis.__ || (value => value))(text)).replace(/\{(\d+)\}/g, (_, i) => args[i] ?? "");
 const engine = typeof module === "object" && module.exports ? require("./compact_list.js") : root.DeepLinkERPCompactList;
 const ws = typeof module === "object" && module.exports ? require("./material_request_workspace.js") : root.DeepLinkERPMaterialRequestWorkspace;
 const categories = ws.categories;
 const pendingView = "mes_pending";
 const issuedView = "mes_issued";
 const viewIds = [pendingView, issuedView, "all"];
 const issueTypes = ["Material Issue", "Material Transfer for Manufacture", "Injection Molding Issuance"];
 const legacyTypes = ["Purchase", "Material Transfer", "Material Issue", "Manufacture", "Subcontracting", "Customer Provided", "Material Transfer for Manufacture", "Injection Molding Issuance"];
 const categoryLabels = Object.assign(Object.create(null), categories, Object.fromEntries(legacyTypes.map(type => [`legacy:${type}`, type])));
 const pendingFields = ["name", "docstatus", "material_request_type", "status", "per_ordered"];
 const canShowPending = controller => pendingFields.every(field => controller.allowed.has(field));
 const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
 function viewQuery(args, controller) {
  const filters = [...(args.filters || [])];
  if (controller.mrKind) filters.push(["Material Request","name","in",controller.mrKindNames?.length ? controller.mrKindNames : [""]]);
  if (controller.mrKeyword) filters.push(["Material Request","name","in",controller.mrMatches?.length ? controller.mrMatches : [""]]);
  const category = controller.quick.custom_mes_issue_category;
  if (category?.startsWith("legacy:") && legacyTypes.includes(category.slice(7)) && controller.allowed.has("custom_mes_issue_category") && controller.allowed.has("material_request_type")) {
   filters.push(["Material Request", "custom_mes_issue_category", "is", "not set"], ["Material Request", "material_request_type", "=", category.slice(7)]);
  } else if (category && controller.allowed.has("custom_mes_issue_category")) {
   filters.push(["Material Request", "custom_mes_issue_category", "=", category]);
  }
  if (controller.allowed.has("schedule_date")) {
   if (controller.quick.need_from_date) filters.push(["Material Request", "schedule_date", ">=", controller.quick.need_from_date]);
   if (controller.quick.need_to_date) filters.push(["Material Request", "schedule_date", "<=", controller.quick.need_to_date]);
  }
  if (controller.mrView === "all") return {...args, filters};
  // The MES create path assigns this prefix. It also covers older rows whose source field is blank.
  const issueFilters = [["Material Request", "name", "like", "MAT-MR-MES-%"],
   ["Material Request", "docstatus", "=", 1],
   ["Material Request", "material_request_type", "in", issueTypes]];
  return {...args, filters:[...filters, ...issueFilters, ...(controller.mrView === issuedView
   ? [["Material Request", "per_ordered", ">=", 100]]
   : [["Material Request", "status", "not in", ["Stopped", "Cancelled"]], ["Material Request", "per_ordered", "<", 100]])]};
 }
 function renderViewCounts(controller) {
  controller.$mrViews?.find("[data-mr-count]").each(function() {
   const count = controller.mrCounts?.[this.dataset.mrCount];
   controller.root.$(this).text(typeof count === "number" ? count.toLocaleString() : count ?? "…");
  });
 }
 function refreshViewCounts(controller) {
  const frappe = controller.root.frappe;
  if (!frappe.call || !controller.originals?.get_args) return;
  let base;
  try { base = grid.buildQuery(controller.originals.get_args.call(controller.list), controller.quick, controller.allowed); }
  catch (_) { return; }
  const version = ++controller.mrCountVersion;
  controller.mrCounts = {[pendingView]:null, [issuedView]:null, all:null};
  if (!canShowPending(controller)) controller.mrCounts[pendingView] = controller.mrCounts[issuedView] = "—";
  renderViewCounts(controller);
  for (const view of viewIds) {
   if (view === controller.mrView || view !== "all" && !canShowPending(controller)) continue;
   const query = viewQuery(base, {...controller, mrView:view});
   const args = grid.buildRequests(query, [], controller.allowed).count;
   Promise.resolve().then(() => frappe.call({method:"frappe.desk.reportview.get_count", args, silent:true})).then(response => {
    if (version !== controller.mrCountVersion) return;
    controller.mrCounts[view] = Number(response.message || 0);
    renderViewCounts(controller);
   }).catch(() => {
    if (version !== controller.mrCountVersion) return;
    controller.mrCounts[view] = "—";
    renderViewCounts(controller);
   });
  }
 }
 function acceptCurrentCount(controller) {
  if (!controller.mrCounts) return;
  controller.mrCounts[controller.mrView] = controller.total;
  renderViewCounts(controller);
 }
 function setView(controller, view) {
  if (!viewIds.includes(view) || view !== "all" && !canShowPending(controller) || view === controller.mrView) return;
  controller.list.clear_checked_items?.();
  markView(controller,view);
  controller.setPage(0);
  return controller.refresh();
 }
 function markView(controller,view) {
  controller.mrView = view;
  controller.$mrViews?.find("[data-mr-view]").each(function() {
   const selected = this.dataset.mrView === view;
   controller.root.$(this).attr("aria-pressed", String(selected)).toggleClass("btn-primary", selected).toggleClass("btn-default", !selected);
  });
 }
 function mountViews(controller) {
  if (!controller.$filters) return;
  const $ = controller.root.$;
  const label = text => grid.escapeHTML(controller.translate(text));
  controller.$mrViews = $(`<div class="dlp-mr-view-strip"><div class="btn-group btn-group-sm dlp-mr-views" role="group" aria-label="${label("物料需求视图")}">
   ${[[pendingView,"待发料"],[issuedView,"已发料"],["all","全部"]].map(([view,text]) => `<button type="button" class="btn btn-sm ${controller.mrView === view ? "btn-primary" : "btn-default"}" data-mr-view="${view}" aria-pressed="${controller.mrView === view}" ${view !== "all" && !canShowPending(controller) ? "disabled" : ""}>${label(text)} <span class="dlp-mr-view-count" data-mr-count="${view}">…</span></button>`).join("")}
  </div></div>`).insertBefore(controller.$filters);
  controller.$mrViews.on("click.dlpMRViews", "[data-mr-view]", event => setView(controller, event.currentTarget.dataset.mrView));
  if (controller.root.document) {
   mountKind(controller);
   mountSearch(controller);
   const filters=$('<details class="dlp-mr-filter-fold"><summary class="btn btn-default btn-sm"></summary></details>').appendTo(controller.$mrViews);
   filters.find("summary").text(controller.translate("更多筛选"));
   filters.on("toggle",()=>controller.$filters.toggle(filters.prop("open")));
   controller.$filters.hide();
  }
  renderViewCounts(controller);
 }
 function mountKind(c) {
  const $=c.root.$;
  const tabs=$('<div class="dlp-mr-kinds" role="tablist"></div>').attr("aria-label",c.translate("需求类型")).insertBefore(c.$mrViews);
  const panel=c.list.$result.attr("id") || "dlp-mr-section-results";
  c.list.$result.attr({id:panel,role:"tabpanel"});
  c.mrKind="order";
  c.setProviderScope("all",false);
  for(const [key,label] of [["order","按订单领料"],["consumable","消耗品补料"],["","全部申请"]]) {
   $("<button type='button' role='tab'></button>").attr({"data-mr-kind":key,id:"dlp-mr-kind-"+(key || "all"),
    "aria-controls":panel}).text(c.translate(label)).appendTo(tabs);
  }
  function selectTab() {
   tabs.find("[data-mr-kind]").each(function(){
    const selected=this.dataset.mrKind===c.mrKind;
    $(this).attr({"aria-selected":String(selected),tabindex:selected?0:-1});
    if(selected)c.list.$result.attr("aria-labelledby",this.id);
   });
  }
  selectTab();
  function setKind(kind) {
   if ((kind==="order") !== (c.providerScope==="all")) c.setProviderScope(kind==="order"?"all":"orders",false);
   if(kind!=="order" && ((kind==="consumable")!==(c.mrKind==="consumable") || c.mrKind==="order"))
    c.useColumnScope(kind==="consumable"?"consumable":"",kind==="consumable"?consumableColumns:defaultColumns);
   c.mrKind=kind;c.mrKindNames=[];selectTab();
  }
  const beforeRefresh=c.list.before_refresh.bind(c.list);
  c.list.before_refresh=async(...args)=>{
   if((Object.keys(c.root.frappe.route_options || {}).length || c.root.location?.search) && c.list.parse_filters_from_route_options().length) {
    setKind("");markView(c,"all");
    c.list.clear_checked_items?.();c.resetAdvancedFilters?.();c.setPage(0);
    if (Object.keys(c.quick).length) {
     c.resetting=true;
     try { await c.resetQuickInputs(); } finally { c.resetting=false; }
    }
   }
   return beforeRefresh(...args);
  };
  let generation=0, index, inFlight, useCurrentIndex=false;
  const refresh=c.list.refresh.bind(c.list);
  c.list.refresh=async(...args)=>{
   const kind=c.mrKind,version=++generation,reuse=useCurrentIndex;
   useCurrentIndex=false;
   if(!kind) return refresh(...args);
   try {
    let result=index;
    if(!reuse || !result || result.unavailable || Date.now()-result.readAt>30000) {
     inFlight ||= ws.call("request_kinds",{}).then(data=>index={...data,readAt:Date.now()}).finally(()=>{inFlight=null;});
     result=await inFlight;
    }
    if(version!==generation)return;
    c.mrKindNames=result[kind];
    if(result.unavailable)c.root.frappe.show_alert({message:c.translate("MES 暂不可用"),indicator:"orange"});
   } catch(error) {
    if(version!==generation)return;
    c.pendingFilterRefresh?.reject(error);
    c.root.frappe.show_alert({message:c.translate("物料读取失败，重试"),indicator:"orange"});
    return;
   }
   return refresh(...args);
  };
  tabs.on("click","[data-mr-kind]",event=>{
   const kind=event.currentTarget.dataset.mrKind;
   if(kind===c.mrKind)return;
   setKind(kind);useCurrentIndex=true;
   c.list.clear_checked_items?.();c.list.data=[];c.list.render_list();c.setPage(0);c.refresh();
  }).on("keydown","[data-mr-kind]",event=>{
   const options=tabs.find("[data-mr-kind]").get(), pos=options.indexOf(event.currentTarget);
   const next={Home:0,End:options.length-1,ArrowLeft:(pos+options.length-1)%options.length,ArrowRight:(pos+1)%options.length}[event.key];
   if(next==null)return;
   event.preventDefault();options[next].focus();options[next].click();
  });
 }
 function mountSearch(c) {
  const input = c.root.$('<input type="search" maxlength="120" class="form-control input-xs dlp-mr-search">')
   .attr({placeholder:c.translate("搜索 ODT、产品、物料或型号"),"aria-label":c.translate("搜索 ODT、产品、物料或型号")}).appendTo(c.$mrViews);
  let generation=0, timer;
  c.resetAdvancedFilters=()=>{clearTimeout(timer);generation++;input.val("");c.mrKeyword="";c.mrMatches=[];c.mrLineMatches={};};
  input.on("input",()=>{
   clearTimeout(timer);
   const term=String(input.val()).trim(), version=++generation;
   timer=setTimeout(async ()=>{
    try {
     const match=term ? await ws.call("find_requests",{text:term}) : {names:[]};
     if (version!==generation) return;
     c.mrKeyword=term;c.mrMatches=match.names;c.mrLineMatches=match.lines || {};
     c.list.clear_checked_items?.();c.setPage(0);c.refresh();
     if(match.unavailable) c.root.frappe.show_alert({message:c.translate("MES 暂不可用"),indicator:"orange"});
    } catch (_) {
     if(version!==generation) return;
     input.val(c.mrKeyword || "");c.root.frappe.show_alert({message:c.translate("搜索失败，请重试"),indicator:"orange"});
    }
   },250);
  });
 }
 const minColumnWidth=64, maxColumnWidth=800;
 const clampWidth = value => Math.max(minColumnWidth, Math.min(maxColumnWidth, Math.round(value)));
 function widthStorageKey(controller) {
  const frappe = controller.root.frappe;
  return `${grid.preferenceKey(frappe.boot?.sitename || controller.root.location?.host, frappe.session?.user)}:widths`;
 }
 function restoreColumnWidths(controller) {
  let saved;
  try { saved = JSON.parse(controller.root.localStorage?.getItem(widthStorageKey(controller)) || "null"); } catch (_) { return; }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
  for (const col of columns) {
   const width=saved[col.fieldname];
   if(!(controller.displayAllowed || controller.allowed).has(col.fieldname) || !Number.isFinite(width)) continue;
   // Earlier versions saved every default along with the user's resized columns.
   if(saved.version!==2 && (width===col.width || col.fieldname==="mr_availability" && [107,165].includes(width))) continue;
   col.width=clampWidth(width);col.manualWidth=true;
  }
 }
 function saveColumnWidths(controller) {
  const saved=Object.fromEntries(columns.filter(col=>col.manualWidth).map(col=>[col.fieldname,col.width]));
  try { controller.root.localStorage?.setItem(widthStorageKey(controller), JSON.stringify({...saved,version:2})); }
  catch (_) { /* Widths remain usable when browser storage is unavailable. */ }
 }
 function pickingTracks(visible) {
  const growth={products:2,materials:3,batches:2,mr_product:2,mr_item_name:3,mr_item_code:1,mr_location:2,mr_process:2};
  const weights=visible.map(col=>col.frozen || col.manualWidth ? 0 : growth[col.fieldname] || 0);
  if (!weights.some(Boolean)) {
   const stretch=visible.findLastIndex(col=>!col.frozen && !col.manualWidth);
   if(stretch>=0)weights[stretch]=1;
  }
  const totalWeight=weights.reduce((sum,w)=>sum+w,0);
  const minimum=visible.reduce((sum,col)=>sum+col.width,76);
  return visible.map((col,i)=>weights[i]
   ? `calc(${col.width}px + max(0px, 100cqw - ${minimum}px) * ${weights[i]/totalWeight})`
   : `${col.width}px`);
 }
 function previewColumnWidth(controller, field) {
  const host = controller.list.$result?.[0];
  if (!host?.querySelectorAll) return;
  const visible = controller.preferences.columns.map(name => columns.find(col => col.fieldname === name)).filter(Boolean);
  const tracks = controller.columnTemplate();
  for (const node of host.querySelectorAll(".dlp-po-grid-header, .dlp-po-grid-row")) node.style.setProperty("--dlp-po-columns", tracks);
  const resized = columns.find(col => col.fieldname === field);
  for (const node of host.querySelectorAll(`.dlp-po-grid-cell[data-fieldname="${field}"]`)) node.style.width = `${resized.width}px`;
  for (const node of host.querySelectorAll(`[data-mr-resize="${field}"]`)) node.setAttribute("aria-valuenow", String(resized.width));
  const frozenEnd = visible.findIndex(col => col.fieldname === "custom_odt");
  let left = 76;
  for (const col of visible.slice(0, frozenEnd + 1)) {
   for (const node of host.querySelectorAll(`.dlp-po-frozen[data-fieldname="${col.fieldname}"]`)) node.style.setProperty("--dlp-po-left", `${left}px`);
   left += col.width;
  }
 }
 function mountColumnResize(controller) {
  restoreColumnWidths(controller);
  const {root, list} = controller;
  if (!root.document?.addEventListener || !list.$result?.on) return;
  const change = (field, width) => {
   const col = columns.find(entry => entry.fieldname === field);
   if (!col || col.width === width) return false;
   col.width = width;col.manualWidth=true;
   previewColumnWidth(controller, field);
   return true;
  };
  const finish = focusField => {
   saveColumnWidths(controller);repaint(controller);
   if (focusField) list.$result.find(`[data-mr-resize="${focusField}"]`)[0]?.focus?.();
  };
  list.$result.on("click.dlpMRResize", "[data-mr-resize]", event => { event.preventDefault(); event.stopPropagation(); });
  list.$result.on("focusin.dlpMRResize","[data-mr-resize]",event=>{
   const handle=event.currentTarget;
   handle.setAttribute("aria-valuenow",String(Math.round(handle.parentElement.getBoundingClientRect().width)));
  });
  list.$result.on("keydown.dlpMRResize", "[data-mr-resize]", event => {
   if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
   event.preventDefault(); event.stopPropagation();
   const field = event.currentTarget.dataset.mrResize;
   const col = columns.find(entry => entry.fieldname === field);
   const width=event.currentTarget.parentElement?.getBoundingClientRect().width || col?.width;
   if (col && change(field, clampWidth(width + (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 20 : 10)))) finish(field);
  });
  list.$result.on("pointerdown.dlpMRResize", "[data-mr-resize]", event => {
   if (event.button !== 0) return;
   const field = event.currentTarget.dataset.mrResize;
   const col = columns.find(entry => entry.fieldname === field);
   if (!col) return;
   event.preventDefault(); event.stopPropagation();
   const startX = event.originalEvent?.clientX ?? event.clientX;
   const startWidth = event.currentTarget.parentElement?.getBoundingClientRect().width || col.width, pointerId = event.originalEvent?.pointerId ?? event.pointerId;
   let changed = false;
   const move = next => {
    if (next.pointerId !== pointerId) return;
    changed = change(field, clampWidth(startWidth + next.clientX - startX)) || changed;
   };
   const stop = next => {
    if (next.pointerId !== pointerId) return;
    root.document.removeEventListener("pointermove", move);
    root.document.removeEventListener("pointerup", stop);
    root.document.removeEventListener("pointercancel", stop);
    if (changed) finish();
   };
   root.document.addEventListener("pointermove", move);
   root.document.addEventListener("pointerup", stop);
   root.document.addEventListener("pointercancel", stop);
  });
 }
 function headerResizeHandle(controller, col) {
  const label = escape(`${controller.translate(col.label)}：${controller.translate("拖动或按方向键调整列宽")}`);
  return `<span class="dlp-mr-resize" data-mr-resize="${escape(col.fieldname)}" role="separator" tabindex="0" aria-orientation="vertical" aria-label="${label}" aria-valuemin="${minColumnWidth}" aria-valuemax="${maxColumnWidth}" aria-valuenow="${col.width}" title="${label}"></span>`;
 }
 const lineFields = ["mr_availability","mr_process","mr_item_code","mr_item_name","mr_pending","mr_unit","mr_location","mr_requested","mr_issued"];
 const computedFields = [...lineFields,"mr_product","mr_link_state","mr_spec"];
 const columns = [
  ["custom_odt","ODT",94],["mr_item_name","物料名称",156],["mr_item_code","物料编码",124],
  ["mr_pending","待发数量",ws.spanish()?136:88],["mr_unit","单位",66],["mr_location","发料库位",180],
  ["mr_product","产品",112],["mr_process","生产工序",156],["schedule_date","需求日期",112],
  ["status","状态",104],["mr_link_state","生产单关联",134],["custom_mes_issue_category","申请类别",118],
  ["mr_availability","发料提示",ws.spanish()?235:174],["mr_requested","需求数量",94],["mr_issued","已发料数量",94],
  ["company","公司",140],["custom_material_request_no","MES申请号",240],["transaction_date","申请日期",112],
  ["set_from_warehouse","来源仓库",190],["per_ordered","已发料/履行%",112],["owner","创建人",128],
  ["custom_picking_request_no","需求单号",162],["mr_spec","规格",132],["department","申请部门",128],
 ].map(([fieldname,label,width])=>({fieldname,label,width}));
 const defaultColumns = ["custom_odt","mr_product","mr_item_name","mr_pending","mr_unit","mr_location","mr_availability"];
 const consumableColumns = ["custom_picking_request_no","department","mr_item_name","mr_spec","mr_pending","mr_unit","status","mr_availability"];
 const orderColumns=[["odt","ODT",116],["products","产品",156],["materials","待领物料",210],
  ["requests","需求单数",106],["unfinished","未发完单数",118],["review","需核对行数",118],["progress","状态",118],
  ["batches","生产批次号",230],["company","公司",156]]
  .map(([fieldname,label,width])=>({fieldname,label,width}));
 const orderProvider={
  columns:orderColumns,virtualFields:orderColumns.map(c=>c.fieldname).filter(f=>f!=="company"),
  migratePreferences:p=>p?.version===71?p:{...p,columns:undefined},preferenceVersion:71,
  defaultColumns:orderColumns.map(c=>c.fieldname).filter(f=>!["company","batches"].includes(f)),
  summary:()=>"",emptyLabel:"没有符合条件的需求单",
  request(c,native){
   const args=viewQuery(grid.buildQuery(native,c.quick,c.allowed),{...c,mrView:"all",mrKeyword:""});
   return {method:"deeplinkerp_branding.services.material_request_workspace.get_order_page",
    args:{filters:args.filters,or_filters:args.or_filters,order_by:args.order_by,view:c.mrView,with_batches:Number(c.preferences?.columns?.includes("batches") || false),
     ...(c.mrKeyword ? {match_names:c.mrMatches || []} : {})}};
  },
  onPayload(c){c.mrCounts=c.providerPayload.counts || {};renderViewCounts(c);},
  renderValue(key,row){
   if(key==="odt")return ws.formLink(row.name,row.odt || "—");
   if(key==="products")return escape([...new Set(row.products.map(ws.localized))].join(" / ") || "—");
   if(key==="materials")return escape(row.materials.map(ws.itemName).join("、") || "—");
   if(key==="batches")return escape((row.batches || []).join(" / ") || "—");
   if(key==="progress")return escape(ws.t(({pending:"待发料",partial:"部分已发料",issued:"已发料"})[row.progress] || "—"));
   return escape(row[key] ?? "—");
  },
  async exportCurrent(c){
   const args=c.list.get_args();
   if(!c.root.DeepLinkERPPurchaseOrderExport?.downloadWorkbook)await c.root.frappe.require("/assets/deeplinkerp_branding/js/purchase_order_export.js");
   const exporter=c.root.DeepLinkERPPurchaseOrderExport;
   const workbook=await exporter.fetchNativeWorkbook(c.root,{...args,columns:c.preferences.columns},"deeplinkerp_branding.services.material_request_export.export_orders");
   exporter.downloadWorkbook(c.root,workbook,c.translate("按订单领料"));
  },
 };
 function migrateColumns(value) {
  if(!value || !Array.isArray(value.columns)) return value;
  const old=value.columns.filter(key=>key!=="name");
  if(!old.length) return {...value,columns:undefined};
  if(value.version<6 && old.length===consumableColumns.length-1 && old.every((key,i)=>key===consumableColumns[i]))
   return {...value,columns:consumableColumns};
  if(value.version>=4) return {...value,columns:old};
  const former=columns.slice(0,12).map(col=>col.fieldname);
  const inherited=["transaction_date","company","set_from_warehouse","per_ordered","custom_material_request_no"];
  if(value.version===3) {
   const expected=[...defaultColumns,...inherited];
   return old.length===expected.length && expected.every(key=>old.includes(key)) ? {...value,columns:defaultColumns} : value;
  }
  if(value.version===2 && !former.every(key=>old.includes(key))) return value;
  const extras=old.filter(key=>!former.includes(key) && (value.version || key!=="owner"));
  return {...value,columns:extras.length===inherited.length && inherited.every(key=>extras.includes(key)) ? defaultColumns : [...new Set([...defaultColumns,...extras])]};
 }
 function repaint(c) {
  c.list.render_list();
  c.list.set_rows_as_checked?.();
  for(const d of c.list.data || []) {
   if(!d._mrOpen || !d._mrDetail) continue;
   const area=c.list.$result.find("[data-mr-inline]").filter((_,el)=>el.dataset.mrInline===d.name);
   if(area.length) ws.bindPicking(area,d._mrDetail,d._mrState);
  }
 }
 function loadRows(c,response) {
  const docs=c.list.data || [];
  const page=response?.message?.picking, term=c.mrKeyword || "";
  for(const doc of docs) {
    const context=page?.requests[doc.name];
    if(!context) {doc._mrError=true;continue;}
    const all=c.root.frappe.utils.dict(page.keys,context.lines), hits=c.mrLineMatches?.[doc.name];
    doc._mr={...context,lines:all,pick_labels:page.labels || ws.pickLabels};
    const matches=term && all.filter(l=>hits?.ids?.includes(l.name) || hits?.indexes?.includes(l.idx) ||
     [l.item_code,l.item_name,l.location,l.bin_label].some(v=>String(v||"").toLocaleLowerCase().includes(term.toLocaleLowerCase())));
    doc._mrLines=matches.length ? matches : all;
    doc._mrSummary=ws.overview(doc._mrLines);
    doc._mrTerm=matches.length ? term : "";
  }
 }
 function bindWorkspace(c) {
  const result=c.list.$result;
  if(!result?.off) return;
  ws.bindOrders(result);
  result.off(".dlpMRPick").on("click.dlpMRPick","[data-mr-lines]",async event=>{
   event.preventDefault();event.stopPropagation();
   const doc=c.list.data.find(row=>row.name===event.currentTarget.dataset.mrLines);
   if(!doc) return;
   const nextFilter=event.currentTarget.dataset.mrViewState;
   doc._mrState ||= {mode:"material",query:doc._mrTerm};
   const switching=nextFilter!=null && nextFilter!==doc._mrState.filter;
   doc._mrOpen=switching || !doc._mrOpen;
   if(nextFilter!=null) {doc._mrState.filter=nextFilter;doc._mrState.groupKey=null;}
   const current=()=>c.list.data.includes(doc);
   repaint(c);
   if(doc._mrOpen && !doc._mrDetail && !doc._mrLoading) {
    doc._mrLoading=true;
    try { const values=await ws.call("get_workspace",{names:[doc.name],detail:true});
     if(!values[doc.name]) throw Error();
     doc._mrDetail=values[doc.name];doc._mrDetailError=false;
    } catch(_) {doc._mrDetailError=true;}
    finally {doc._mrLoading=false;if(current()) repaint(c);}
   }
   if(current()) result.find("[data-mr-lines]").filter((_,el)=>el.dataset.mrLines===doc.name && el.dataset.mrViewState===nextFilter).first().trigger("focus");
  }).on("click.dlpMRPick","[data-mr-retry]",event=>{event.stopPropagation();c.refresh();});
 }
 function rowExtra(c,doc) {
  if(doc._mrError) return '<button class="btn btn-link btn-xs" data-mr-retry>'+escape(c.translate("物料读取失败，重试"))+'</button>';
  if(!doc._mrOpen) return "";
  const content=doc._mrDetail ? ws.pickSearch(doc._mrState.query)+'<div data-mr-materials></div>' : doc._mrDetailError ?
   '<button type="button" class="btn btn-link" data-mr-retry>'+escape(c.translate("物料读取失败，重试"))+'</button>' : escape(c.translate("正在读取…"));
  return '<section class="dlp-mr-inline" data-mr-inline="'+escape(doc.name)+'">'+content+'</section>';
 }
 function workValue(field,doc,fmt) {
  const source=doc._mr?.source, list=doc._mrLines || [], first=list[0], sum=doc._mrSummary;
  if(field==="custom_odt") return !fmt.allowed || fmt.allowed.has("custom_odt") ? ws.orderLink(doc.name,source,doc.custom_odt) : "";
  if(field==="mr_product") return escape(ws.localized(source?.product));
  if(field==="mr_link_state") return escape(ws.linkState(doc,doc._mr));
  if(field==="custom_picking_request_no")return ws.formLink(doc.name,doc.custom_picking_request_no || "—");
  if(field==="mr_spec")return escape([...new Set(list.map(l=>l.spec).filter(Boolean))].join(" / ") || "—");
  if(!lineFields.includes(field)) return;
  if(!first) return "—";
  const detailButton=(label,filter)=>'<button type="button" class="btn btn-link dlp-mr-drill" data-mr-lines="'+escape(doc.name)+'" '+(filter?'data-mr-view-state="'+escape(filter)+'" ':'')+'aria-expanded="'+Boolean(doc._mrOpen && (!filter || doc._mrState?.filter===filter))+'">'+escape(label)+'</button>';
  if(field==="mr_item_name") {
   const name=ws.itemName(first.item_name);
   return detailButton(sum.parts.length>1 ? ws.formats("{0} 等 {1} 类",name,sum.parts.length) : name);
  }
  if(field==="mr_item_code") return list.length===1 ? ws.formLink(doc.name,first.item_code || "—") : detailButton(ws.formats("{0} 个编码",new Set(list.map(l=>l.item_code).filter(Boolean)).size));
  if(field==="mr_location") {
   if(sum.bins===1){const line=list.find(l=>l.location);return '<span title="'+escape(line.location)+'">'+ws.pickLocation(line)+'</span>';}
   return sum.bins ? escape(ws.formats("{0} 个库位",sum.bins)) : ws.pickLocation(first);
  }
  if(field==="mr_availability") {
   const counts=new Map();
   for(const line of list){const s=ws.stateOf(line);counts.set(s,(counts.get(s)||0)+1);}
   const present=Object.entries(doc._mr.pick_labels || {}).filter(([key])=>counts.has(key));
   const issues=present.filter(([key])=>key!=="sufficient" && key!=="done");
   const hints=(issues.length ? issues : present).map(([key,hint])=>{
    const label=ws.t(hint), count=counts.get(key);
    const text=list.length===1 ? label : ws.formats(count===1 ? "{0}（1 行）" : "{0}（{1} 行）",label,ws.number(count));
    return detailButton(text,key);
   });
   return hints.length ? '<div class="dlp-mr-hints">'+hints.join("")+'</div>' : "—";
  }
  if(field==="mr_process") return escape(ws.stages({stages:list.flatMap(l=>l.stages || [])}));
  if(field==="mr_unit") return escape(ws.unit(list.length===1 ? first.uom : sum.perPart.uom));
  const metric={mr_requested:"qty",mr_issued:"issued",mr_pending:"pending"}[field];
  if(!metric) return;
  if(list.length===1) return ws.number(first[metric]);
  if(sum.parts.length===1) return ws.number(ws.amount(list,metric).value);
  return metric==="pending" && sum.perPart.value!=null ? escape(ws.formats("每类 {0}",ws.number(sum.perPart.value))) : detailButton(ws.t("见明细"));
 }
 async function exportCurrent(controller,args,fields) {
  const {root} = controller;
  if (!root.DeepLinkERPPurchaseOrderExport?.downloadWorkbook)
   await root.frappe.require("/assets/deeplinkerp_branding/js/purchase_order_export.js");
  const exporter=root.DeepLinkERPPurchaseOrderExport;
  const request={columns:fields,filters:args.filters,or_filters:args.or_filters,order_by:args.order_by,group_by:args.group_by};
  const workbook=await exporter.fetchNativeWorkbook(root,request,"deeplinkerp_branding.services.material_request_export.export_rows");
  exporter.downloadWorkbook(root,workbook,controller.translate("Material Request"));
 }
 const grid = engine.create({exportCurrent,provider:orderProvider,doctype:"Material Request",columns,defaultColumns,computedFields,lineFields,columnTracks:pickingTracks,
  preferenceVersion:6,migratePreferences:migrateColumns,controllerKey:"dlpMaterialRequestGrid",
  onColumnsChange:c=>{if(c.mrKind==="order" && c.preferences.columns.includes("batches"))return c.refresh();},
  routeClass:"dlp-material-request-grid-active",freezeUntil:"custom_odt",
  numbers:["per_ordered","mr_pending","mr_requested","mr_issued"],dates:["transaction_date","schedule_date"],
  quickFields:["custom_odt","status","company"],searchFields:["name","custom_material_request_no"],
  extraFields:["name","material_request_type","modified"],
  renderSequence:(_,doc,number)=>'<span class="list-subject">'+ws.formLink(doc.name,number,ws.t("查看明细"))+'</span>',
  onMount:c=>{c.list.method="deeplinkerp_branding.services.material_request_workspace.get_list_page";c.mrView=canShowPending(c)?pendingView:"all";c.mrCounts={[pendingView]:null,[issuedView]:null,all:null};c.mrCountVersion=0;mountColumnResize(c);bindWorkspace(c);},
  onRequestStart:c=>{c.mrCountVersion++;c.mrCounts={[pendingView]:null,[issuedView]:null,all:null};renderViewCounts(c);},
  onRows:(c,response)=>{loadRows(c,response);refreshViewCounts(c);},onCount:acceptCurrentCount,mountControls:mountViews,
  transformQuery:viewQuery,headerCellExtra:(c,col)=>c.providerScope==="all"?"":headerResizeHandle(c,col),rowExtra,controls:[
  {fieldname:"custom_odt",fieldtype:"Data",label:translateText("ODT")},
  {fieldname:"custom_mes_issue_category",fieldtype:"Select",label:translateText("申请类别"),options:`\nconsumable\nraw_material\nsemi_finished\nunclassified\n${legacyTypes.map(type => `legacy:${type}`).join("\n")}`},
  {fieldname:"status",fieldtype:"Select",label:translateText("状态")},
  {fieldname:"company",fieldtype:"Link",options:"Company",label:translateText("公司")},
  {fieldname:"from_date",fieldtype:"Date",label:translateText("申请日期起"),permission_field:"transaction_date"},
  {fieldname:"to_date",fieldtype:"Date",label:translateText("申请日期止"),permission_field:"transaction_date"},
  {fieldname:"need_from_date",fieldtype:"Date",label:translateText("需求日期起"),permission_field:"schedule_date"},
  {fieldname:"need_to_date",fieldtype:"Date",label:translateText("需求日期止"),permission_field:"schedule_date"}
 ],optionalFields:["custom_odt","custom_mes_issue_category","custom_material_request_no"],legacyDisplayFields:["custom_odt","custom_mes_issue_category"],optionLabels:{custom_mes_issue_category:categoryLabels},renderValue(field,doc,formatters,escape) {
  if(field !== "custom_mes_issue_category") return workValue(field,doc,formatters);
  if(field === "custom_mes_issue_category") return escape((!formatters.allowed || formatters.allowed.has(field) ? (formatters.translate || (x=>x))(categories[doc.custom_mes_issue_category] || "") : "") || (formatters.allowed && !formatters.allowed.has("material_request_type") ? "" : (formatters.translate || (x=>x))(doc.material_request_type || "")));
 }});
 grid.categories = categories;
 if(typeof module === "object" && module.exports) module.exports = grid;
 root.DeepLinkERPMaterialRequestGrid = grid;
 grid.install(root);
})(typeof globalThis !== "undefined" ? globalThis : this);
