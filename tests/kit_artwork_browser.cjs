// Run against the disposable, single-site kit.localhost proxy. No business data is written.
// Pass a signed-in Playwright page and the exact PNGs supplied to the Shop upload form.
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {readFile} = require("node:fs/promises");

const title = /组合明细与原图|Componentes y diseños|Components & artwork/;
const production = /允许生产|Autorizar producción|Allow production/;

async function checkOrder(page, {name, originals, lines, plates, touch, screenshot}) {
	const site = new URL(page.url());
	assert.ok(["127.0.0.1", "localhost", "kit.localhost"].includes(site.hostname));
	const ctx = page.context();
	const press = touch ? "tap" : "click";
	await page.goto(new URL("/desk/sales-order/" + encodeURIComponent(name), site).href, {
		waitUntil: "domcontentloaded",
	});
	await page.getByText(name, {exact: true}).first().waitFor();
	const button = page.getByRole("button", {name: title});
	if (!originals.length) {
		// Ordinary control is a submitted order awaiting financial release.
		await page.getByText(production).first().waitFor({state: "attached"});
		assert.equal(await page.getByText(title).count(), 0);
		return [];
	}
	await button.first().waitFor();
	assert.equal(await button.count(), 1);
	assert.equal(await page.locator("[data-fieldname=custom_kit_receipt]:visible").count(), 0);
	assert.ok(!await page.getByText(production).first().isVisible());
	await button[press]();
	const dialog = page.locator(".modal:visible").last();
	await dialog.waitFor();
	const downloads = dialog.locator("a[download]");
	const views = dialog.locator('a[target="_blank"]').filter({hasText: /查看原图|Ver original|View original/});
	assert.equal(await downloads.count(), originals.length);
	assert.equal(await views.count(), originals.length);
	assert.ok((await dialog.innerText()).includes("PC × " + plates));
	const previews = dialog.locator("img");
	assert.equal(await previews.count(), originals.length);
	for (const img of await previews.all()) {
		await img.scrollIntoViewIfNeeded();
		await img.evaluate(el => el.decode());
	}
	assert.ok(await dialog.locator(".modal-body").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	if (screenshot) await page.screenshot({path: screenshot, scale: "css"});
	const summary = dialog.locator("details summary").first();
	await summary[press]();
	const last = dialog.locator("b").filter({hasText: "#" + lines + " ·"}).last();
	await last.scrollIntoViewIfNeeded();
	assert.ok(await last.isVisible());
	await summary[press]();

	const expected = await Promise.all(originals.map(path => readFile(path)));
	const results = [];
	for (let i = 0; i < originals.length; i++) {
		const view = views.nth(i);
		const link = downloads.nth(i);
		const src = new URL(await view.getAttribute("href"), site);
		const save = new URL(await link.getAttribute("href"), site);
		assert.equal(src.origin, site.origin);
		assert.equal(src.searchParams.get("order"), name);
		assert.equal(save.searchParams.get("download"), "1");
		save.searchParams.delete("download");
		assert.equal(src.href, save.href);
		const [tab] = await Promise.all([ctx.waitForEvent("page"), view[press]()]);
		await tab.waitForLoadState("load");
		const size = await tab.locator("img").first().evaluate(async img => {
			await img.decode();
			return [img.naturalWidth, img.naturalHeight];
		});
		assert.equal(tab.url(), src.href);
		await tab.close();
		const [file] = await Promise.all([page.waitForEvent("download"), link[press]()]);
		const bytes = await readFile(await file.path());
		const index = expected.findIndex(original => original.equals(bytes));
		assert.notEqual(index, -1, "Original missing, modified or downloaded twice");
		expected.splice(index, 1);
		assert.deepEqual(size, [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]);
		results.push({name, size, bytes: bytes.length, file: file.suggestedFilename(),
			sha256: createHash("sha256").update(bytes).digest("hex")});
	}
	assert.equal(expected.length, 0);
	return results;
}

module.exports = {checkOrder};
