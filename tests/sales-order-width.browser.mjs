import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sales from '../deeplinkerp_branding/public/js/sales_order_list.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assets = new URL('../deeplinkerp_branding/', import.meta.url);
const spanish = new Map(readFileSync(new URL('translations/es.csv', assets), 'utf8')
	.split(/\r?\n/).map(line => line.split(',', 2)));
const docs = ['ORD20261207004', 'MX-PED-ECF1F98FCD8DA2D5'].map((name, index) => ({
	name, customer_name: index ? 'Luis Alejandro Gómez Cerda' : 'YAAVS', currency: 'MXN',
	dlp_product: 'Titanio', grand_total: 629, delivery_date: '2026-12-14',
}));
const detail = {
	header: docs[0], item_fields: ['idx','item_code','item_name','custom_specifications','qty','uom','rate','amount'],
	items: [6, 5, 6].map((qty, i) => ({idx: i+1, item_code: 'NFB40201152'+i, item_name: 'Apple iPhone 17',
		custom_specifications: ['azul real','Rojo','Negro'][i], qty, uom: 'pieza', rate: 37, amount: qty*37})),
};

function resultHTML(lang, finance) {
	globalThis.__ = label => lang === 'es' ? spanish.get(label) || label : label;
	const list = {doctype:'Sales Order', view:'List', view_name:'List', page:{}, meta:{fields:sales.COLUMNS.map(({fieldname}) => ({fieldname,permlevel:0}))},
		fields:[], data:docs, settings:{}, get_form_link:doc => '/desk/sales-order/'+doc.name, get_args:() => ({}),
		get_checked_items:() => [], refresh() {}, render_header() {}, get_call_args() {return {};}};
	const controller = sales.mount(list, {__:globalThis.__, frappe:{get_route:() => ['List','Sales Order','List'],
		model:{std_fields_list:['name']}, perm:{has_perm:() => true}, session:{user:'qa'}, boot:{sitename:'qa'}}});
	controller.salesView = finance ? 'finance' : 'all';
	controller.preferences.columns = sales.presets[finance ? 'finance' : 'main'];
	controller.salesExpanded = new Map([[docs[0].name, detail]]);
	return list.get_header_html() + docs.map(doc => list.get_list_row_html(doc)).join('');
}

const browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH});
try {
	const page = await browser.newPage();
	for (const lang of ['zh','es']) for (const finance of [false, true]) {
		const html = resultHTML(lang, finance);
		await page.setContent('<html lang="'+lang+'"><style>*{box-sizing:border-box}body{margin:0;font:13px Arial,sans-serif}button{white-space:nowrap}</style>'+
			'<body class="dlp-grid-active dlp-sales-order-grid-active"><main class="frappe-list dlp-po-grid '+(finance?'dlp-sales-finance':'')+'">'+
			'<div class="result-container"><div class="result">'+html+'</div></div></main></body></html>');
		for (const file of ['list_chrome','sales_order_list']) {
			await page.addStyleTag({path:fileURLToPath(new URL('public/css/'+file+'.css',assets))});
		}
		for (const width of [1593,1050,640,390]) {
			await page.setViewportSize({width,height:850});
			const m = await page.evaluate(() => {
				const q = s => document.querySelector(s), rect = e => e.getBoundingClientRect();
				const box=q('.result-container'), row=q('.dlp-po-grid-row'), table=q('.dlp-sales-items-inline');
				const action=row.querySelector('.dlp-sales-detail'), cells=r=>[...r.children].map(c=>rect(c).left);
				const header=cells(q('.dlp-po-grid-header-columns')), scroll=q('.dlp-sales-items-scroll');
				const td=table.querySelector('tbody tr td:last-child'), sum=table.querySelector('tfoot td:last-child');
				const metric = { actionGap:rect(box).right-rect(action).right, actionFits:rect(action).width<=rect(action.parentElement).width,
					text:action.textContent, orderWidth:rect(row.querySelector('[data-fieldname=name]')).width,
					detailGap:rect(box).right-rect(scroll).right, tableWidth:rect(table).width,
					innerWidth:scroll.clientWidth, selectedWidth:rect(row.firstElementChild).width,
					align:Math.max(...[...document.querySelectorAll('.dlp-po-grid-row')].flatMap(r=>cells(r).map((x,i)=>Math.abs(x-header[i])))),
					totalAlign:Math.abs(rect(td).right-rect(sum).right), total:sum.textContent, pageWidth:document.documentElement.scrollWidth};
				box.scrollLeft=box.scrollWidth;
				metric.scrolled=box.scrollLeft; metric.stickyGap=rect(box).right-rect(action).right;
				box.scrollLeft=0;
				return metric;
			});
			const where = JSON.stringify({lang,finance,width,...m});
			assert.ok(m.actionGap>=0 && m.actionGap<=12 && m.actionFits && m.stickyGap<=12,where);
			assert.ok(m.detailGap>=0 && m.detailGap<=14 && m.tableWidth>=m.innerWidth-1,where);
			assert.ok(m.align<=1 && m.totalAlign<=1 && m.total.includes('629.00'),where);
			assert.equal(m.selectedWidth,finance?36:0,where);
			assert.equal(m.pageWidth,width,where);
			assert.ok(finance || width<1593 || m.orderWidth>250,where);
			assert.ok(width>=1000 || m.scrolled>0,where);
			assert.equal(m.text,lang==='es'?'Cobro y Pago Anticipado':'收款与预付',where);
		}
	}
	console.log('16 sales order layouts passed (zh/es, all/finance, 390–1593 px).');
} finally { await browser.close(); }
