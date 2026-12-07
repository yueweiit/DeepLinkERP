const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "deeplinkerp_branding");
const css = name => fs.readFileSync(path.join(root, "public/css", name), "utf8");
const includes = [...fs.readFileSync(path.join(root, "hooks.py"), "utf8")
	.split("app_include_css = [")[1].split("]")[0]
	.matchAll(/css\/([\w.]+\.css)\?v=/g)].map(match => match[1]);

test("shared UI tokens load before every feature stylesheet and the list chrome before its adapters", () => {
	assert.equal(includes[0], "dlp_ui.css");
	const chrome = includes.indexOf("list_chrome.css");
	for (const adapter of ["purchase_order_list.css", "operating_expenses.css", "sales_order_list.css"]) {
		assert.ok(chrome >= 0 && chrome < includes.indexOf(adapter), `${adapter} must load after list_chrome.css`);
	}
});

test("tabs, filter chips and status tones are only styled by the shared primitives", () => {
	const shared = css("dlp_ui.css");
	for (const family of [".dlp-procurement-tabs", ".dlp-mr-kinds", ".dlp-operating-tabs", ".dlp-sales-tabs", ".dlp-mr-views", ".dlp-mv-tabs", ".dlp-operating-list-tabs"]) {
		assert.ok(shared.includes(family), `${family} belongs to dlp_ui.css`);
	}
	const owners = {
		"sales_order_list.css": [/\.dlp-sales-tabs [^{]*\{/, /\.dlp-sales-state[^{]*\{/, /\.dlp-sales-tone-\w+\s*\{/],
		"operating_expenses.css": [/(?:^|\})\s*\.dlp-operating-tabs[^{]*\{/m, /\.dlp-operating-list-tabs \.(?:btn|active)/],
		"stock_movement_workspace.css": [/(?:^|\})\s*\.dlp-mv-tabs[^{]*\{/m],
		"purchase_order_list.css": [/\.dlp-mr-kinds \[role=tab\]/, /\.dlp-mr-views \.btn/],
		"list_chrome.css": [/\.dlp-procurement-tabs/],
	};
	for (const [file, patterns] of Object.entries(owners)) {
		for (const pattern of patterns) assert.doesNotMatch(css(file), pattern, `${file} re-styles a shared primitive`);
	}
});

test("grid lists share one neutral palette and leave the native page head alone", () => {
	const chrome = css("list_chrome.css");
	assert.match(chrome, /body\.dlp-grid-active \{[^}]*--dlp-po-border:\s*var\(--border-color\)/);
	assert.doesNotMatch(chrome, /\.page-head-content|\.page-title h3|\.page-actions \.btn/);
	for (const file of ["sales_order_list.css", "operating_expenses.css"]) {
		assert.doesNotMatch(css(file), /--dlp-po-(?:border|header-bg|row-alt|hover):/, `${file} must not fork the grid palette`);
		assert.doesNotMatch(css(file), /\.dlp-interface-mode-menu/, `${file} must reuse the shared mode-menu rule`);
	}
});
