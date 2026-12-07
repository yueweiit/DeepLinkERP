const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../deeplinkerp_branding/public/js/desk_first_load.js"), "utf8");
const doctypes = {
	"purchase-order": "Purchase Order",
	"purchase-receipt": "Purchase Receipt",
	"stock-entry": "Stock Entry",
	"material-request": "Material Request",
	"sales-order": "Sales Order",
	"purchase-invoice": "Purchase Invoice",
	"customer": "Customer",
};

function defer() {
	let resolve, reject;
	const promise = new Promise((a, b) => { resolve = a; reject = b; });
	return { promise, resolve, reject };
}

function desk({ readable = Object.values(doctypes).concat("Purchase Invoice"), allowPage = true, applyFilters } = {}) {
	const pages = {}, delayed = new Map(), metadata = [], timers = new Map(), events = {};
	const paint = [], classes = new Set(), idle = [], activity = [];
	const container = { classList: { add: c => classes.add(c), remove: c => classes.delete(c) },
		append: section => { view.section = section; } };
	const view = {};
	const nodes = { button: { addEventListener: (_, cb) => { view.retry = cb; } }, h1: {}, p: {}, ".dlp-first-load-placeholder": {} };
	const document = { addEventListener: (name, fn) => { events[name] = fn; }, createElement: () => ({ setAttribute() {}, querySelector: key => nodes[key] }) };
	const location = { origin: "https://example.test", pathname: "/desk/sales-order", search: "", reload: () => paint.push("reload") };
	const locals = { DocType: {}, Page: {} };
	const docs = new Map(), absent = new Set(), reads = [];
	const router = {
		routes: Object.fromEntries(Object.entries(doctypes).filter(([, dt]) => readable.includes(dt)).map(([key, dt]) => [key, { doctype: dt }])),
		get_sub_path_string: () => location.pathname.slice(6),
		on: (event, cb) => { events[event] = cb; },
		current_route: ["List", "Sales Order", "List"],
		set_route_options_from_url() {
			frappe.route_options ||= {};
			if (window.localStorage.route_options) {
				frappe.route_options = JSON.parse(window.localStorage.route_options);
				delete window.localStorage.route_options;
			}
			for (const [field, value] of new URLSearchParams(location.search)) frappe.route_options[field] = value;
		},
		async parse() {
			const [key, kind, value] = this.get_sub_path_string().split("/");
			this.set_route_options_from_url();
			if (!this.routes[key]) return kind === "" ? [key, ""] : [key];
			await frappe.model.with_doctype(doctypes[key]);
			return kind && kind !== "view" ? ["Form", doctypes[key], kind] : ["List", doctypes[key], value === "report" ? "Report" : "List"];
		},
		async route() {
			this.current_route = await this.parse();
			const key = frappe.get_route_str().replace(/\/$/, "");
			if (key === "purchase-payables" && allowPage) assert.ok(locals.Page[key], "Page ready before native render");
			pages[key] ||= { label: key, remove: () => activity.push(["remove", key]) };
			frappe.container.page = pages[key];
			paint.push(key);
			events["page-change.dlpFirstLoad"]();
			events.change();
		},
	};
	class ListView {
		update_url_with_filters() { location.search = "?stale=1"; }
		before_refresh() {
			const options = { ...frappe.route_options };
			activity.push(["filters", options]);
			frappe.route_options = null;
			return applyFilters?.(this, options);
		}
		async refresh() { activity.push(["dispatch", this.applied]); }
		before_render() { activity.push(["persist"]); }
	}
	async function read(name) {
		metadata.push(name);
		await delayed.get(name)?.promise;
	}
	const frappe = {
		app: {}, boot: { setup_complete: true, user: { can_read: readable }, page_info: allowPage ? { "purchase-payables": {} } : {} },
		get_doc: (dt, name) => docs.get(dt + ":" + name),
		model: { get_docinfo: (dt, name) => docs.get(dt + ":" + name), async with_doctype(dt) {
			if (locals.DocType[dt]) return;
			await read(dt);
			locals.DocType[dt] = {};
		} },
		async call(options) {
			if (options.method === "frappe.desk.form.load.getdoc") {
				const key = options.args.doctype + ":" + options.args.name;
				reads.push(key);
				await delayed.get(key)?.promise;
				if (!absent.has(key)) docs.set(key, { name: options.args.name });
				return {};
			}
			assert.equal(options.method, "frappe.desk.desk_page.getpage");
			assert.equal(options.type, "GET");
			assert.ok(!options.freeze);
			await read(options.args.name);
			locals.Page[options.args.name] = { script: "page code" };
			options.callback({ docs: [] });
		},
		views: { ListView }, router, pages,
		container: { container },
		get_route: () => router.current_route,
		get_route_str: () => router.current_route.join("/"),
	};
	const window = {
		frappe, navigator: { onLine: true }, location, locals, localStorage: {},
		requestIdleCallback: fn => idle.push(fn), $: () => ({ on: router.on }),
		addEventListener: (event, fn) => { events[event] = fn; },
	};
	let serial = 0;
	vm.runInNewContext(source, { window, document, __: x => x,
		setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
		clearTimeout: key => timers.delete(key),
	});
	return {
		api: window.DLPDeskFirstLoad, frappe, window, location, metadata, paint, idle, classes, activity, docs, absent, reads,
		hover(path) { events.pointerover({ target: { closest: () => ({ origin: location.origin, pathname: "/desk/" + path }) } }); },
		go(path) {
			const [url, search] = path.split("?");
			location.pathname = "/desk/" + url;
			location.search = search ? "?" + search : "";
			return router.route();
		},
		hold(name) {
			const gate = defer(); delayed.set(name, gate);
			return { release: value => { delayed.delete(name); gate.resolve(value); },
				fail: error => { delayed.delete(name); gate.reject(error); } };
		},
		label: () => nodes.h1.textContent, status: () => nodes.p.textContent,
		list() { return Object.assign(new ListView(), { parent: frappe.container.page }); },
		tick(ms) {
			const timer = [...timers].find(([, t]) => t.ms === ms);
			assert.ok(timer, `no timer after ${ms} ms`);
			timers.delete(timer[0]);
			timer[1].fn();
		},
		retry: () => view.retry(),
		offline() { window.navigator.onLine = false; events.offline(); },
		retryVisible: () => nodes.button.hidden === false,
	};
}

test("six cold entries hide the old page until the first valid result, including an empty result", async () => {
	for (const [path, name, title] of [
		["purchase-order/view/list", "Purchase Order", "采购订单"],
		["sales-order/view/list", "Sales Order", "Sales Order"],
		["purchase-receipt", "Purchase Receipt", "采购入库"],
		["purchase-payables", "purchase-payables", "采购应付"],
		["stock-entry", "Stock Entry", "Stock movements"],
		["material-request", "Material Request", "Material Request"],
	]) {
		const h = desk(), blocked = h.hold(name);
		const untilMounted = h.go(path);
		assert.equal(h.label(), title);
		assert.ok(h.classes.has("dlp-first-load-active"));
		assert.deepEqual(h.paint, []);
		h.tick(1800);
		assert.equal(h.status(), "加载时间较长，请稍候…");
		blocked.release();
		await untilMounted;
		assert.equal(h.api.pending(), true, "native route change is not readiness");
		h.api.track(name).ready();
		assert.equal(h.api.pending(), false);
		assert.equal(h.classes.has("dlp-first-load-active"), false);
	}
});

test("late metadata or data cannot reveal an abandoned destination or alter its filters", async () => {
	const h = desk(), delayedPayables = h.hold("purchase-payables");
	await h.go("purchase-order");
	const staleList = new h.frappe.views.ListView();
	staleList.parent = h.frappe.container.page;
	const oldData = h.api.track("Purchase Order");
	const abandoned = h.go("purchase-payables");
	const replacement = h.go("material-request?status=Pending");
	staleList.update_url_with_filters();
	assert.equal(h.location.search, "?status=Pending");
	oldData.ready();
	oldData.fail(new Error("old timeout"));
	await replacement;
	delayedPayables.release();
	await abandoned;
	assert.equal(h.paint.includes("purchase-payables"), false);
	assert.equal(h.label(), "Material Request");
	assert.equal(h.api.pending(), true);
	h.api.track("Material Request").ready();
	assert.equal(h.api.pending(), false);
});

test("metadata failure and an in-flight timeout offer a same-address retry", async () => {
	const h = desk(), original = h.hold("Stock Entry");
	const first = h.go("stock-entry?company=Example");
	original.fail(Object.assign(new Error("offline"), { status: 0 }));
	await first;
	assert.equal(h.retryVisible(), true);
	const slow = h.hold("Stock Entry");
	h.retry();
	h.tick(18000);
	assert.equal(h.retryVisible(), true);
	slow.release();
	await new Promise(setImmediate);
	h.api.track("Stock Entry").ready();
	assert.equal(h.location.search, "?company=Example");
	assert.equal(h.api.pending(), false);
	assert.deepEqual(h.metadata, ["Stock Entry", "Stock Entry"]);
});

test("a data error retries the existing controller; old results do not settle a newer retry", async () => {
	const h = desk();
	await h.go("purchase-payables");
	let retried;
	const load = h.api.track("purchase-payables", () => { retried = h.api.track("purchase-payables"); });
	h.offline();
	assert.equal(h.status(), "网络已断开，恢复连接后重试。");
	h.retry();
	assert.equal(retried, undefined);
	h.window.navigator.onLine = true;
	h.retry();
	await Promise.resolve();
	load.ready();
	load.fail(new Error("returned after retry"));
	assert.equal(h.api.pending(), true);
	assert.equal(h.retryVisible(), false);
	retried.ready();
	assert.equal(h.api.pending(), false);
	assert.deepEqual(h.paint, ["purchase-payables"]);
});

test("a stalled initialization remounts only the failed list; other Desk tabs are preserved", async () => {
	const h = desk();
	await h.go("customer");
	const previous = h.frappe.container.page;
	await h.go("purchase-receipt");
	const stalled = h.frappe.container.page;
	h.tick(18000);
	h.retry();
	await new Promise(setImmediate);
	assert.notEqual(h.frappe.container.page, stalled);
	assert.equal(h.frappe.pages[previous.label], previous);
	assert.ok(!h.paint.includes("reload"));
	assert.deepEqual(h.activity, [["remove", "List/Purchase Receipt/List"]]);
	h.api.track("Purchase Receipt").ready();
});

test("idle warmup reads only an allowed sibling's metadata and joins the next foreground entry", async () => {
	const h = desk(), warmMeta = h.hold("Purchase Receipt");
	await h.go("purchase-order");
	h.api.track("Purchase Order").ready();
	h.idle.shift()();
	assert.deepEqual(h.metadata, ["Purchase Order", "Purchase Receipt"]);
	const receipt = h.go("purchase-receipt");
	warmMeta.release();
	await receipt;
	assert.deepEqual(h.metadata, ["Purchase Order", "Purchase Receipt"], "foreground shares the idle metadata request");
	h.api.track("Purchase Receipt").ready();
	await h.go("purchase-order");
	assert.equal(h.api.pending(), true, "wait for the active controller to confirm that its rows match");
	h.api.track("Purchase Order").ready();
	assert.equal(h.api.pending(), false);
});

test("isolated route options stay with the intended list throughout its initialization", async () => {
	const h = desk(), delayedPo = h.hold("Purchase Order");
	h.frappe.route_options = { docstatus: 1 };
	const old = h.go("purchase-order");
	assert.equal(h.frappe.route_options, null, "don't leak options while metadata is in flight");
	await h.go("purchase-receipt?company=Example");
	delayedPo.release();
	await old;
	assert.deepEqual(h.frappe.route_options, { company: "Example" });

	const receipt = h.list();
	await h.go("material-request?status=Draft");
	receipt.before_refresh();
	await receipt.refresh();
	receipt.before_render();
	assert.deepEqual(h.activity, [], "abandoned views neither consume options nor dispatch or persist filters");
	assert.deepEqual(h.frappe.route_options, { status: "Draft" });
	await h.list().before_refresh();
	assert.deepEqual(h.activity, [["filters", { status: "Draft" }]]);
});

test("re-entering the same list waits for old Link validation, then applies only the latest requested filter", async () => {
	const issue = defer(), receipt = defer();
	const h = desk({ async applyFilters(list, options) {
		const gate = options.type === "Material Issue" ? issue : receipt;
		await gate.promise;
		list.applied = options.type;
	} });
	await h.go("stock-entry?type=Material%20Issue");
	const list = h.list(), old = list.before_refresh();
	await Promise.resolve();
	await h.go("purchase-order");
	await h.go("stock-entry?type=Material%20Receipt");
	const current = list.before_refresh();
	await list.refresh();
	issue.resolve();
	await old;
	list.before_render();
	await list.refresh();
	assert.deepEqual(h.activity, [
		["filters", { type: "Material Issue" }],
		["filters", { type: "Material Receipt" }],
	]);
	receipt.resolve();
	await current;
	await list.refresh();
	assert.deepEqual(h.activity.at(-1), ["dispatch", "Material Receipt"]);
});

test("new-tab handoff options are consumed before slow metadata and cannot enter a different route", async () => {
	const h = desk(), metadata = h.hold("Purchase Order");
	h.window.localStorage.route_options = JSON.stringify({docstatus: 0});
	const first = h.go("purchase-order");
	assert.equal(h.window.localStorage.route_options, undefined);
	await h.go("material-request?status=Pending");
	metadata.release();
	await first;
	assert.deepEqual(h.frappe.route_options, {status: "Pending"});
});

function nativeStockList(h, refresh = () => {}) {
	const list = {
		doctype: "Stock Entry",
		parent: h.frappe.container.page,
		method: "native-list",
		get_args: () => ({ filters: [] }),
		get_call_args() { return { method: this.method, args: this.get_args() }; },
		no_change(call) {
			const key = JSON.stringify(call);
			if (this.last_args === key) return true;
			this.last_args = key;
			return false;
		},
		prepare_data(response) { this.data = response.message; },
		reset_defaults() {},
		refresh,
	};
	h.api.watchNativeList(list);
	return list;
}

test("standard Stock Entry closes only on an accepted dispatch, not a duplicate refresh or stale response", async () => {
	const h = desk();
	await h.go("stock-entry");
	await h.list().before_refresh();
	const list = nativeStockList(h, () => Promise.reject(new Error("stale throttle result")));
	const first = list.get_call_args();
	assert.equal(list.no_change(first), false);
	assert.equal(list.no_change(list.get_call_args()), true);
	assert.equal(h.api.pending(), true);
	h.tick(18000);
	h.retry();
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(h.retryVisible(), false, "the old rejected Promise does not become the retried dispatch's error");
	const second = list.get_call_args();
	assert.equal(list.no_change(second), false);
	const old = { message: ["old"] };
	first.callback(old);
	list.prepare_data(old);
	list.reset_defaults();
	assert.equal(h.api.pending(), true);
	assert.equal(list.data, undefined);
	const fresh = { message: [] };
	second.callback(fresh);
	list.prepare_data(fresh);
	list.reset_defaults();
	assert.deepEqual(list.data, []);
	assert.equal(h.api.pending(), false);
});

test("standard Stock Entry dispatches again if the identical earlier response was discarded while hidden", async () => {
	const h = desk();
	await h.go("stock-entry");
	await h.list().before_refresh();
	const list = nativeStockList(h);
	const prior = list.get_call_args();
	assert.equal(list.no_change(prior), false);
	await h.go("purchase-order");
	const response = { message: ["abandoned"] };
	prior.callback(response);
	list.prepare_data(response);
	list.reset_defaults();
	assert.equal(list.data, undefined);
	await h.go("stock-entry");
	await h.list().before_refresh();
	const fresh = list.get_call_args();
	assert.equal(list.no_change(fresh), false, "a discarded response cannot suppress a new visit's read");
	const valid = { message: ["current"] };
	fresh.callback(valid);
	list.prepare_data(valid);
	list.reset_defaults();
	assert.deepEqual(list.data, ["current"]);
	assert.equal(h.api.pending(), false);
});

test("a trailing slash still mounts the native Payables Page by its canonical name", async () => {
	const h = desk();
	await h.go("purchase-payables/");
	assert.equal(h.api.isPending(["purchase-payables"]), true);
	h.api.track("purchase-payables").ready();
	assert.equal(h.api.pending(), false);
});

test("leaving a targeted load or opening a native form/report/forbidden Page preserves Desk routing", async () => {
	const h = desk({ allowPage: false }), slow = h.hold("Material Request");
	const abandoned = h.go("material-request");
	await h.go("customer");
	slow.release();
	await abandoned;
	assert.deepEqual(h.paint, ["List/Customer/List"]);
	assert.equal(h.api.pending(), false);
	for (const path of ["stock-entry/MAT-0001", "purchase-order/view/report", "purchase-payables"]) {
		const routed = h.go(path);
		assert.equal(h.api.pending(), false);
		await routed;
	}
	assert.ok(!h.metadata.includes("purchase-payables"));
});

test("order and procurement forms reveal only the requested document, not earlier forms or native lists", async () => {
	for (const [slug, doctype] of Object.entries(doctypes).filter(([slug]) =>
		["sales-order", "purchase-order", "purchase-receipt", "purchase-invoice"].includes(slug))) {
		const h = desk();
		await h.go(slug + "/DOC-1");
		const old = { wrapper: h.frappe.container.page, doc: { name: "DOC-1" }, doctype };
		await h.go(slug + "/DOC-2");
		assert.ok(h.api.pending());
		assert.equal(h.api.track(doctype), undefined);
		h.api.formReady(old);
		assert.ok(h.api.pending(), "an earlier document cannot reveal the new form");
		h.api.formReady({ wrapper: h.frappe.container.page, doctype, doc: { name: "DOC-2" } });
		assert.equal(h.api.pending(), false);
		await h.go(slug + "/DOC-3");
		await h.go("customer");
		h.api.formReady(old);
		assert.equal(h.api.pending(), false);
	}
});

test("retry joins the original document read; a late missing document cannot replace a later form", async () => {
	const h = desk(), key = "Purchase Order:DRAFT", gate = h.hold(key);
	const start = h.go("purchase-order/DRAFT");
	h.tick(18000);
	h.retry();
	assert.deepEqual(h.reads, [key]);
	gate.release(); await start;
	await new Promise(resolve => setImmediate(resolve));
	const draft = h.docs.get(key); draft.notes = "unsaved";
	h.api.formReady({ wrapper: h.frappe.container.page, doctype: "Purchase Order", doc: draft });
	assert.equal(h.api.pending(), false);
	await h.go("purchase-order/DRAFT");
	assert.deepEqual(h.reads, [key]);
	assert.equal(h.docs.get(key).notes, "unsaved");
	const missing = "Sales Order:GONE", late = h.hold(missing);
	h.absent.add(missing);
	const departed = h.go("sales-order/GONE");
	await h.go("sales-order/NEXT");
	late.release(); await departed;
	assert.deepEqual(h.paint.slice(-1), ["Form/Sales Order/NEXT"]);
	h.api.formReady({ wrapper: h.frappe.container.page, doctype: "Sales Order", doc: { name: "NEXT" } });
	assert.equal(h.api.pending(), false);
	await h.go("sales-order/GONE");
	assert.equal(h.status(), "找不到这张单据。");
	assert.ok(h.retryVisible());
});

test("keyboard and pointer intent can warm a menu's metadata without fetching order records", async () => {
	const h = desk(), gate = h.hold("Purchase Receipt");
	h.hover("purchase-order/PO-NOT-OPENED");
	h.hover("purchase-receipt"); h.hover("purchase-receipt");
	const mounted = h.go("purchase-receipt");
	assert.deepEqual(h.reads, []);
	assert.equal(h.metadata.filter(value => value === "Purchase Receipt").length, 1);
	gate.release(); await mounted;
	h.api.track("Purchase Receipt").ready();
});
