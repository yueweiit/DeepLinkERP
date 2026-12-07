(() => {
	"use strict";

	const frappe = window.frappe;
	const router = frappe?.router;
	if (!router || window.DLPDeskFirstLoad) return;

	const targets = {
		"sales-order": { doctype: "Sales Order", label: "Sales Order", area: "sales", form: true },
		"purchase-order": { doctype: "Purchase Order", label: "采购订单", area: "purchase", form: true },
		"purchase-receipt": { doctype: "Purchase Receipt", label: "采购入库", area: "purchase", form: true },
		"purchase-invoice": { doctype: "Purchase Invoice", label: "采购应付", area: "purchase", form: true, formOnly: true },
		"purchase-payables": { doctype: "Purchase Invoice", label: "采购应付", area: "purchase", page: true },
		"stock-entry": { doctype: "Stock Entry", label: "Stock movements", context: "Stock movement", area: "stock" },
		"material-request": { doctype: "Material Request", label: "Material Request", area: "stock" },
	};
	const pageRoute = "purchase-payables";
	const pendingMetadata = new Map();
	const documentReads = new Map();
	const managedPages = new WeakSet();
	const filterJobs = new WeakMap();
	const nativeRoute = router.route;
	const nativeParse = router.parse;
	const readRouteOptions = router.set_route_options_from_url;
	const nativeSetRoute = router.set_route;
	const slowHintMs = 1800;
	const retryAfterMs = 18000;
	const superseded = Symbol("superseded desk route");
	let pending, latest, parsing, view;

	function getTarget(path) {
		const match = /^([a-z-]+)(\/view\/list)?\/?$/.exec(path);
		if (!match || !Object.hasOwn(targets, match[1])) return;
		const [, slug, list] = match;
		const target = targets[slug];
		if (target.formOnly) return;
		if (target.page ? !list && frappe.boot.page_info?.[slug] && canRead(target)
			: router.routes[slug]?.doctype === target.doctype) return slug;
	}

	function canRead(target) {
		return frappe.boot.user?.can_read?.includes(target.doctype);
	}

	function matches(slug, route = frappe.get_route() || [], name) {
		const target = targets[slug];
		if (name) return route[0] === "Form" && route[1] === target.doctype && route[2] === name;
		return target.page ? route[0] === slug : route[0] === "List" &&
			route[1] === target.doctype && (!route[2] || route[2] === "List");
	}

	function metadata(key, start) {
		if (!pendingMetadata.has(key)) {
			const request = start();
			const promise = Promise.resolve(request).finally(() => {
				if (pendingMetadata.get(key)?.promise === promise) pendingMetadata.delete(key);
			});
			pendingMetadata.set(key, { request, promise });
		}
		return pendingMetadata.get(key).promise;
	}

	function doctypeMetadata(doctype) {
		return metadata(doctype, () => frappe.model.with_doctype(doctype));
	}

	function pageDefinition() {
		if (window.locals?.Page?.[pageRoute]?.script || frappe.standard_pages?.[pageRoute]) return;
		if (Number(frappe.boot.developer_mode) !== 1 && window.localStorage["_page:" + pageRoute]) return;
		// Use PageView's endpoint without its full-screen freeze. frappe.call syncs the returned Page document.
		return metadata(pageRoute, () => frappe.call({
			method: "frappe.desk.desk_page.getpage",
			type: "GET",
			args: { name: pageRoute },
			silent: true,
			callback(response) {
				if (!response.docs?._dynamic_page) {
					try { window.localStorage["_page:" + pageRoute] = JSON.stringify(response.docs); }
					catch (_) { /* The in-memory Page is enough for this session. */ }
				}
			},
		}));
	}

	function dependencies(slug) {
		const meta = doctypeMetadata(targets[slug].doctype);
		return slug === pageRoute ? Promise.all([meta, doctypeMetadata("Page"), pageDefinition()]) : meta;
	}

	function orderDocument(load) {
		const doctype = targets[load.slug].doctype, name = load.formName;
		if (frappe.get_doc(doctype, name) && frappe.model.get_docinfo(doctype, name)) return;
		const key = JSON.stringify([doctype, name]);
		if (!documentReads.has(key)) {
			// The same native GET supplies the document, field permissions and docinfo.
			// Join it across retries. Never let a duplicate GET overwrite an open draft.
			const read = Promise.resolve(frappe.call({
				method: "frappe.desk.form.load.getdoc", type: "GET", args: { doctype, name }, silent: true,
			})).then(() => {
				if (!frappe.get_doc(doctype, name) || !frappe.model.get_docinfo(doctype, name)) {
					throw Object.assign(new Error("Document not found"), { status: 404 });
				}
			}).finally(() => documentReads.delete(key));
			documentReads.set(key, read);
		}
		return documentReads.get(key);
	}

	// Start the same metadata request on menu intent; it contains no business rows.
	function warmLink(event) {
		if (!frappe.boot?.setup_complete || window.navigator.onLine === false || window.navigator.connection?.saveData) return;
		const link = event.target.closest?.("a[href]");
		if (!link || (event.relatedTarget?.nodeType && link.contains(event.relatedTarget)) || link.origin !== window.location.origin) return;
		const path = link.pathname.replace(/^\/desk\//, "");
		const slug = getTarget(path);
		if (slug && ["purchase", "sales"].includes(targets[slug].area) && canRead(targets[slug])) dependencies(slug)?.catch(() => {});
	}
	document.addEventListener?.("pointerover", warmLink, { passive: true });
	document.addEventListener?.("focusin", warmLink);

	function prefetch(slug) {
		const next = Object.values(targets).find(target => target.area === targets[slug].area &&
			canRead(target) && !window.locals?.DocType?.[target.doctype] && !pendingMetadata.has(target.doctype));
		if (!next) return;
		window.requestIdleCallback?.(() => {
			const connection = window.navigator.connection;
			if (pending || !matches(slug) || window.navigator.onLine === false || connection?.saveData ||
				(connection?.effectiveType && connection.effectiveType !== "4g") ||
				frappe.request?.ajax_count || window.locals?.DocType?.[next.doctype] ||
				pendingMetadata.has(next.doctype)) return;
			// Only warm metadata and its list script. Never call a business list in the background.
			doctypeMetadata(next.doctype).catch(() => {});
		});
	}

	function makeView(container) {
		const section = document.createElement("section");
		section.className = "dlp-desk-first-load";
		section.setAttribute("aria-labelledby", "dlp-first-load-title");
		section.innerHTML = `
			<h1 id="dlp-first-load-title"></h1>
			<div class="dlp-first-load-placeholder" aria-hidden="true">
				<div class="dlp-first-load-filters"><i></i><i></i><i></i></div>
				<div class="dlp-first-load-table"><i></i><i></i><i></i><i></i><i></i><i></i></div>
			</div>
			<p role="status"></p>
			<button type="button" class="btn btn-default btn-sm" hidden></button>`;
		const retryButton = section.querySelector("button");
		retryButton.textContent = __("重试");
		retryButton.addEventListener("click", retry);
		container.append(section);
		return { section, retryButton, title: section.querySelector("h1"), message: section.querySelector("p"),
			placeholder: section.querySelector(".dlp-first-load-placeholder") };
	}

	function stopTimers(load) {
		clearTimeout(load.slow);
		clearTimeout(load.deadline);
	}

	function updateView(message, failed = false) {
		view.message.textContent = __(message);
		view.placeholder.hidden = failed;
		view.retryButton.hidden = !failed;
	}

	function fail(load, error) {
		if (pending !== load) return;
		stopTimers(load);
		const message = window.navigator.onLine === false ? "网络已断开，恢复连接后重试。"
			: error?.status === 403 ? "没有权限打开此页面。" : error?.status === 404 ? "找不到这张单据。" : "页面加载失败，可以重试。";
		updateView(message, true);
	}

	function start(load) {
		const container = frappe.container.container;
		const target = targets[load.slug];
		view ||= makeView(container);
		container.classList.add("dlp-first-load-active");
		view.section.hidden = false;
		view.title.textContent = __(target.label, null, target.context);
		updateView("正在加载页面…");
		stopTimers(load);
		load.slow = setTimeout(() => {
			if (pending === load) updateView("加载时间较长，请稍候…");
		}, slowHintMs);
		load.deadline = setTimeout(() => fail(load), retryAfterMs);
	}

	function close() {
		if (!pending) return;
		stopTimers(pending);
		pending = null;
		view.section.hidden = true;
		frappe.container.container.classList.remove("dlp-first-load-active");
	}

	function retry() {
		const load = pending;
		if (!load || window.navigator.onLine === false) return;
		if (load.retryData) {
			load.ticket = null;
			start(load);
			// Frappe may return the previous Promise when throttling. Only the
			// dispatched request's ticket may report a retry's result.
			try { Promise.resolve(load.retryData()).catch(() => {}); }
			catch (error) { fail(load, error); }
			return;
		}
		// Never remove a cached document form: another tab may hold an unsaved draft.
		const page = !load.formName && load.mounted;
		if (page && frappe.pages?.[page.label] === page) {
			// If initialization stalled before dispatch, remount only this list
			// or Page. A full reload would affect drafts in other Desk tabs.
			delete frappe.pages[page.label];
			const lists = frappe.views?.list_view;
			if (lists?.[page.label]?.parent === page) delete lists[page.label];
			page.remove();
		}
		for (const key of load.slug === pageRoute ? ["Page", "Purchase Invoice", pageRoute] : [targets[load.slug].doctype]) {
			const stale = pendingMetadata.get(key);
			pendingMetadata.delete(key);
			stale?.request?.abort?.();
		}
		frappe.route_options = load.options && { ...load.options };
		router.route();
	}

	function track(name, retryData) {
		const load = pending;
		if (!load?.mounted || load.formName || name !== (targets[load.slug].page ? load.slug : targets[load.slug].doctype)) return;
		const ticket = load.ticket = {
			ready() {
				if (pending !== load || load.ticket !== ticket || !matches(load.slug) ||
					frappe.container.page !== load.mounted) return;
				close();
				prefetch(load.slug);
			},
			fail(error) {
				if (load.ticket === ticket) fail(load, error);
			},
		};
		load.retryData = retryData;
		return ticket;
	}

	function formReady(frm) {
		const load = pending;
		if (!load?.formName || load.formName !== frm.doc.name || targets[load.slug].doctype !== frm.doctype ||
			frappe.container.page !== frm.wrapper || !matches(load.slug, undefined, load.formName)) return;
		close();
	}

	function ownsPage(page) {
		if (latest?.isolated) return Boolean(page && latest.host === page && frappe.container.page === page);
		return !managedPages.has(page) || frappe.container.page === page;
	}

	function canRefresh(page) {
		return ownsPage(page) && !(latest?.host === page && latest?.awaitingFilters);
	}

	function applyListFilters(list, original, args) {
		if (!ownsPage(list.parent)) return;
		const visit = latest;
		const previous = filterJobs.get(list);
		if (!visit?.awaitingFilters && !previous) return original.apply(list, args);
		// Link controls ignore a second assignment during async validation.
		// Queue visits sharing this ListView; intermediate visits never apply.
		const apply = () => {
			if (latest === visit && ownsPage(list.parent)) return original.apply(list, args);
		};
		const job = (previous ? previous.catch(() => {}).then(apply) : Promise.resolve().then(apply)).finally(() => {
			if (filterJobs.get(list) !== job) return;
			filterJobs.delete(list);
			if (latest === visit) visit.awaitingFilters = false;
		});
		filterJobs.set(list, job);
		return job;
	}

	function watchNativeList(list) {
		const getCall = list.get_call_args, noChange = list.no_change;
		const prepare = list.prepare_data, reset = list.reset_defaults;
		const calls = new WeakMap(), responses = new WeakMap();
		let dispatched, rendering;

		list.get_call_args = function (...args) {
			const call = getCall.apply(this, args);
			const request = { key: JSON.stringify([call.method, call.args]) };
			calls.set(call, request);
			const { callback, error, always } = call;
			const failRequest = reason => {
				request.error = reason || new Error("List request failed");
				request.load?.fail(request.error);
			};
			call.callback = response => {
				responses.set(response, request);
				return callback?.(response);
			};
			call.error = (...args) => {
				failRequest(args[0]);
				return error?.(...args);
			};
			call.always = response => {
				if (!response || response.exc || response.session_expired) failRequest(response);
				return always?.(response);
			};
			return call;
		};
		list.no_change = function (call) {
			const request = calls.get(call);
			if (request && dispatched?.key === request.key && dispatched.discarded) this.last_args = null;
			const unchanged = noChange.call(this, call);
			if (!unchanged) dispatched = request;
			if (request && dispatched?.key === request.key) {
				const load = track(list.doctype, () => { list.last_args = null; return list.refresh(); });
				if (load && dispatched.error) load.fail(dispatched.error);
				else if (load && dispatched.complete) load.ready();
				else if (load) dispatched.load = load;
			}
			return unchanged;
		};
		list.prepare_data = function (response) {
			const request = responses.get(response);
			const current = JSON.stringify([this.method, this.get_args()]);
			rendering = request === dispatched && request?.key === current && canRefresh(this.parent) &&
				!request.error ? request : null;
			if (request && !rendering) request.discarded = true;
			if (!request || rendering) return prepare.call(this, response);
		};
		list.reset_defaults = function (...args) {
			const result = reset.apply(this, args);
			if (rendering) {
				rendering.complete = true;
				rendering.load?.ready();
			}
			return result;
		};
	}

	// Native ListView owns filtering and persistence. Calls already queued by a
	// hidden view must not consume the new route's options or persist its filters.
	const listPrototype = frappe.views?.ListView?.prototype;
	const beforeRefresh = listPrototype?.before_refresh;
	if (beforeRefresh) listPrototype.before_refresh = function (...args) { return applyListFilters(this, beforeRefresh, args); };
	for (const name of ["refresh", "before_render", "update_url_with_filters", "setup_realtime_updates"]) {
		const original = listPrototype?.[name];
		if (!original) continue;
		listPrototype[name] = function (...args) {
			if (canRefresh(this.parent)) return original.apply(this, args);
			if (name === "refresh") return Promise.resolve();
		};
	}

	if (nativeSetRoute) {
		router.set_route = function (...args) {
			const previous = latest, options = frappe.route_options;
			if (!previous?.isolated || !options || options !== previous.exposedOptions) {
				return nativeSetRoute.apply(this, args);
			}
			frappe.route_options = null;
			try { return nativeSetRoute.apply(this, args); }
			finally {
				if (latest === previous && !frappe.route_options) frappe.route_options = options;
			}
		};
	}

	router.route = function (...args) {
		if (!frappe.app || !frappe.container?.container || !frappe.boot.setup_complete) return nativeRoute.apply(this, args);
		const path = router.get_sub_path_string();
		const [kind, ...parts] = path.split("/");
		const form = Object.hasOwn(targets, kind) && targets[kind].form && parts[0] && parts[0] !== "view" && !parts[0].startsWith("new-") &&
			router.routes[kind]?.doctype === targets[kind].doctype;
		const slug = form ? kind : getTarget(path);
		const isolated = Boolean(slug || pending || managedPages.has(frappe.container.page));
		const options = frappe.route_options;
		const load = {
			slug, isolated, formName: form ? parts.map(router.decode_component || decodeURIComponent).join("/") : null,
			options: options && (options !== latest?.exposedOptions || !isolated) ? { ...options } : null,
		};
		latest = load;
		if (isolated) frappe.route_options = null;
		if (slug) {
			stopTimers(pending || load);
			pending = load;
			start(load);
			frappe.utils?.scroll_page_to_top?.();
		} else close();

		// Frappe enters parse before the first await in Router.route.
		const previous = parsing;
		let result;
		try {
			parsing = load;
			result = nativeRoute.apply(this, args);
		} finally { parsing = previous; }
		return Promise.resolve(result).catch(error => {
			if (error === superseded) return;
			if (!slug) throw error;
			fail(load, error);
		});
	};

	router.parse = async function (...args) {
		const load = parsing;
		if (load?.isolated && readRouteOptions) {
			frappe.route_options = load.options;
			// Consume native URL and Cmd/Ctrl-open handoff options now; don't
			// leave the shared one-shot handoff for a later route to pick up.
			readRouteOptions.call(this);
			load.options = frappe.route_options;
			frappe.route_options = null;
		}
		if (load?.slug) {
			if (window.navigator.onLine === false) throw new Error("Desk is offline");
			await Promise.all([dependencies(load.slug), load.formName && orderDocument(load)]);
			if (latest !== load) throw superseded;
		}
		if (load?.isolated) frappe.route_options = load.options;
		const previous = this.set_route_options_from_url;
		let parsed;
		try {
			if (load?.isolated && readRouteOptions) this.set_route_options_from_url = () => {};
			parsed = nativeParse.apply(this, args);
		} finally {
			if (load?.isolated && readRouteOptions) this.set_route_options_from_url = previous;
		}
		if (load) load.exposedOptions = frappe.route_options;
		const route = await parsed;
		if (load && latest !== load && (load.isolated || latest?.isolated)) throw superseded;
		return route;
	};

	window.$(document).on("page-change.dlpFirstLoad", () => {
		const load = latest;
		const page = frappe.container.page;
		const route = frappe.get_route();
		if (pending?.formName && matches(pending.slug, route, pending.formName)) {
			if (page?.querySelector?.(".message-page")) { close(); return; }
			if (page?.label === targets[pending.slug].doctype) pending.host = page;
			return;
		}
		if (!load || !page || !route || page.label !== (targets[load.slug]?.page ? load.slug : route.join("/"))) return;
		load.host = page;
		if (pending === load && matches(load.slug)) {
			if (!load.mounted && !targets[load.slug].page) load.awaitingFilters = true;
			load.mounted = page;
			managedPages.add(page);
		}
	});
	router.on("change", () => {
		if (pending && !matches(pending.slug, undefined, pending.formName)) close();
	});
	window.addEventListener("offline", () => { if (pending) fail(pending); });
	window.DLPDeskFirstLoad = {
		track, formReady, ownsPage, canRefresh, watchNativeList, pending: () => Boolean(pending),
		isPending: route => Boolean(pending && matches(pending.slug, route, pending.formName)),
	};
})();
