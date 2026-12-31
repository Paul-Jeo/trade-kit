import type {BuiltinTemplateId, factoryTemplates} from './company-templates.ts';
import {modernBuiltinHtml} from './template-modern-builtins.ts';

const common = `
  * { box-sizing: border-box; }
  body { margin: 0; color: #111; font-family: Arial, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; line-height: 1.32; print-color-adjust: exact; }
  h1,h2,h3,p { margin: 0; }
  h1 { font-size: 1.85em; line-height: 1.1; }
  table { border-collapse: collapse; table-layout: fixed; width: 100%; }
  thead { display: table-header-group; }
  tr, .keep { break-inside: avoid; }
  th, td { padding: 4px 6px; vertical-align: top; overflow-wrap: anywhere; white-space: pre-line; }
  th { text-align: left; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .label { font-weight: bold; }
  .logo { max-width: 100%; max-height: 56px; object-fit: contain; }
  .seal { max-width: 135px; max-height: 65px; object-fit: contain; }
  .product-image { display: block; margin-top: 4px; max-width: 100%; max-height: 60px; object-fit: contain; }
  .centre { text-align: center; vertical-align: middle; }
  .important { color: #9a201b; font-weight: bold; }
  .section { font-size: 1em; letter-spacing: .03em; }
  .signline { border-bottom: 1px solid; margin: 27px 15px 6px; display: block; }
  .doc-ref { white-space: nowrap; }
`;
const parties = `
<tr><th>{{parties.seller}}</th><th>{{parties.buyer}}</th></tr>
<tr><td><strong>{{seller.name}}</strong><br>{{seller.address}}
{{#if seller.contact}}<br>{{labels.contact}}: {{seller.contact}}{{/if}}{{#if seller.phone}} · {{seller.phone}}{{/if}}{{#if seller.email}}<br>{{seller.email}}{{/if}}{{#if seller.registration}}<br>{{seller.registration}}{{/if}}
</td><td><strong>{{buyer.name}}</strong><br>{{buyer.address}}{{#if buyer.contact}}<br>{{labels.contact}}: {{buyer.contact}}{{/if}}{{#if buyer.phone}} · {{buyer.phone}}{{/if}}{{#if buyer.registration}}<br>{{buyer.registration}}{{/if}}
{{#if doc.isShipment}}<br><strong>{{labels.notify}}</strong> __________________{{/if}}</td></tr>`;
const bankRows = `
<tr><th colspan="2">{{labels.bank}}</th></tr>
<tr><td><b>{{labels.beneficiary}}</b><br>{{bank.beneficiary}}</td><td><b>{{labels.account}}</b><br>{{bank.account}}</td></tr>
<tr><td><b>{{labels.bankName}}</b><br>{{bank.bank}}</td><td><b>{{labels.swift}}</b><br>{{bank.swift}}</td></tr>
<tr><td colspan="2"><b>{{labels.bankAddress}}</b> · {{bank.bankAddress}}</td></tr>`;
const detailRow = (label: string, path: string, className = '') =>
  `{{#if ${path}}}<tr${className ? ` class="${className}"` : ''}><td>{{labels.${label}}}</td><td class="num">{{${path}}}</td></tr>{{/if}}`;
const charges = detailRow('discount', 'totals.discount', 'important') + detailRow('fees', 'totals.fees') +
  detailRow('freight', 'totals.freight') + detailRow('insurance', 'totals.insurance');
const quotationQuantity = '{{#if doc.isQuotation}}{{#if totals.quantitySummary}} · {{totals.quantitySummary}}{{/if}}{{/if}}';
const reference = (label: string, number: string) =>
  '{{#if doc.' + number + '}}<br><b>{{labels.' + label + '}}</b> <span class="doc-ref">{{doc.' + number + '}}</span>{{/if}}';
const references = '{{#if doc.isShipment}}' + reference('piNumber', 'pi') + reference('contractNumber', 'sc') + '{{/if}}' +
  '{{#if doc.isPacking}}' + reference('ciNumber', 'ci') + '{{/if}}';
const logistics = '{{#if doc.isShipment}}' +
  ['transport', 'vehicle', 'shipDate', 'marks'].map(key =>
    '{{#if shipping.' + key + '}}<tr><th>{{labels.' + key + '}}</th><td>{{shipping.' + key + '}}</td></tr>{{/if}}').join('') + '{{/if}}';
const terms = `
{{#if terms}}<section class="terms"><h2 class="section">{{labels.terms}}</h2><ol>
{{#each terms}}<li>{{#if term.important}}<strong class="important">{{term.text}}</strong>{{else}}{{term.text}}{{/if}}</li>{{/each}}
</ol></section>{{/if}}`;

const pricedGoods = `
<table class="goods">
<colgroup><col style="width:6%"><col style="width:30%"><col style="width:14%"><col style="width:12%"><col style="width:10%"><col style="width:14%"><col style="width:14%"></colgroup>
<thead><tr><th>{{labels.index}}</th><th>{{labels.name}}</th><th>{{labels.model}}</th><th>{{labels.hsCode}}</th><th class="num">{{labels.quantity}}</th><th class="num">{{labels.price}}</th><th class="num">{{labels.amount}}</th></tr></thead>
<tbody>{{#each items}}<tr><td>{{item.index}}</td><td><b>{{item.name}}</b>{{#if item.spec}}<br>{{item.spec}}{{/if}}{{{item.imageTag}}}</td>
<td>{{item.model}}</td><td>{{item.hsCode}}</td><td class="num">{{item.quantity}} {{item.unit}}</td><td class="num">{{item.price}}</td><td class="num">{{item.amount}}</td></tr>{{/each}}</tbody></table>`;

const packingGoods = `
<table class="goods"><colgroup><col style="width:22%"><col style="width:12%"><col style="width:12%"><col style="width:11%"><col style="width:10%"><col style="width:11%"><col style="width:11%"><col style="width:11%"></colgroup><thead><tr><th>{{labels.name}}</th><th>{{labels.model}}</th><th>{{labels.packaging}}</th><th class="num">{{labels.quantity}}</th>
<th class="num">{{labels.cartons}}</th><th class="num">{{labels.netWeight}}</th><th class="num">{{labels.grossWeight}}</th><th class="num">{{labels.volume}}</th></tr></thead>
<tbody>{{#each items}}<tr><td>{{item.name}}</td><td>{{item.model}}</td><td>{{item.packing.packing}}</td><td class="num">{{item.quantity}} {{item.unit}}</td>
<td class="num">{{item.packing.cartons}}</td><td class="num">{{item.packing.netWeight}}</td><td class="num">{{item.packing.grossWeight}}</td><td class="num">{{item.packing.volume}}</td></tr>{{/each}}
<tr><th colspan="3">{{labels.total}}</th><td class="num">{{packing.quantity}}</td><td class="num">{{packing.totalCartons}}</td>
<td class="num">{{packing.totalNetWeight}}</td><td class="num">{{packing.totalGrossWeight}}</td><td class="num">{{packing.totalVolume}}</td></tr></tbody></table>`;

const grid = `
<style>${common}
  .grid { border: 1px solid #151515; font-size: 8.5pt; line-height: 1.2; }
  .grid h1 { color: var(--accent); text-transform: uppercase; font-size: 1.55em; }
  .grid .secondary-title { display: block; margin-top: 1px; color: #111; }
  .grid td, .grid th { border: 1px solid #151515; padding: 2.5px 5px; }
  .grid .product-image { max-height: 34px; margin-top: 2px; }
  .grid th, .grid h2 { background: #d9e1f2; color: #111; }
  .grid > table + table, .grid > table + .terms, .grid > .terms + table { margin-top: -1px; }
  .grid > table { margin-left: -1px; width: calc(100% + 2px); }
  .grid .identity { padding: 4px 5px; }
  .grid .identity td { vertical-align: middle; }
  .grid .terms { border-top: 1px solid #151515; border-bottom: 1px solid #151515; }
  .grid .terms h2 { padding: 2.5px 5px; border-bottom: 1px solid #151515; }
  .grid .terms ol { margin: 3px 5px; padding: 0 0 0 18px; columns: 2; column-gap: 18px; }
  .grid .terms li { break-inside: avoid; padding-right: 4px; }
  .grid .signatures td { height: 34px; text-align: center; }
  .grid .signline { margin: 18px 14px 4px; }
</style>
<main class="grid">
<table class="identity"><colgroup><col style="width:18%"><col style="width:50%"><col style="width:32%"></colgroup>
<tr><td class="centre">{{{logoImg}}}</td><td class="centre"><h1>{{doc.titlePrimary}}</h1>{{#if doc.titleSecondary}}<strong class="secondary-title">{{doc.titleSecondary}}</strong>{{/if}}</td>
<td><b>{{labels.number}}</b> <span class="doc-ref">{{doc.number}}</span><br><b>{{labels.date}}</b> <span class="doc-ref">{{doc.date}}</span>${references}</td></tr></table>
<table>${parties}</table>
<table><tr><th>{{labels.incoterm}}</th><th>{{labels.currency}}</th><th>{{labels.payment}}</th></tr>
<tr><td>{{trade.incoterm}}</td><td>{{trade.currency}}</td><td>{{trade.payment}}</td></tr></table>
{{#if doc.isPacking}}${packingGoods}
{{else}}${pricedGoods}
<table class="keep">${detailRow('subtotal', 'totals.subtotal')}${charges}
<tr><th>{{labels.total}}${quotationQuantity}</th><th class="num">{{totals.currency}} {{totals.total}}</th></tr><tr><td colspan="2"><b>{{labels.amountInWords}}</b> · {{totals.amountInWords}}</td></tr></table>
{{/if}}
<table class="keep"><colgroup><col style="width:25%"><col></colgroup>
<tr><th>{{labels.loadingPlace}}</th><td>{{shipping.loadingPlace}}</td></tr>
<tr><th>{{labels.destination}}</th><td>{{shipping.destination}}</td></tr>
${logistics}
<tr><th>{{labels.leadTime}}</th><td>{{trade.leadTime}}</td></tr>
<tr><th>{{labels.packaging}}</th><td>{{trade.packaging}}</td></tr>
{{#unless doc.isPacking}}<tr><th>{{labels.freight}}</th><td>{{totals.freight}}</td></tr>{{/unless}}
<tr><th>{{labels.validUntil}}</th><td>{{trade.validUntil}}</td></tr>
<tr><th>{{labels.origin}}</th><td>{{trade.origin}}</td></tr></table>
${terms}
{{#if doc.showBank}}<table class="keep">${bankRows}</table>{{/if}}
<table class="keep signatures"><tr><th>{{labels.forSeller}}</th><th>{{labels.forBuyer}}</th></tr>
<tr><td>{{#if sealImg}}{{{sealImg}}}{{else}}<span class="signline"></span>{{/if}}</td><td><span class="signline"></span></td></tr></table>
</main>`;

const pi = `
<style>${common}
  .letterhead { display: flex; gap: 16px; align-items: center; padding-bottom: 9px; }
  .letterhead h2 { font-size: 1.65em; color: var(--accent); }
  .letterhead .logo { max-width: 115px; max-height: 76px; }
  .pi-title { border-bottom: 4px double #111; padding: 7px; text-align: center; margin-bottom: 9px; }
  .pi-frame { border: 1.5px solid #171717; }
  .pi-frame th { background: #eee; }
  .pi-frame td, .pi-frame th { border-bottom: 1px solid #a0a0a0; }
  .pi-frame .goods td + td, .pi-frame .goods th + th { border-left: 1px solid #a0a0a0; }
  .pi-frame .terms h2, .pi-frame .trade-line { padding: 5px 7px; border-bottom: 1px solid #171717; background: #eee; }
  .pi-frame .terms ol { margin: 6px 5px; padding-left: 23px; }
  .pi-foot { display: grid; justify-items: end; padding: 12px 8px; }
  .stamp-caption { border: 2px solid #852f25; color: #852f25; text-align: center; font-weight: bold; padding: 6px 14px; max-width: 65%; }
</style>
<header class="letterhead">{{{logoImg}}}<div><h2>{{seller.name}}</h2><p>{{seller.address}}</p>
<p>{{labels.contact}}: {{seller.contact}} · {{labels.email}}: {{seller.email}} · {{labels.phone}}: {{seller.phone}}</p></div></header>
<h1 class="pi-title">{{doc.title}}</h1>
<main class="pi-frame">
<table class="keep"><tr><th>{{labels.number}} · {{doc.number}}${references}</th><th>{{labels.date}} · {{doc.date}}</th></tr>${parties}</table>
{{#if doc.isPacking}}${packingGoods}{{else}}
<p class="trade-line">{{labels.incoterm}}: <strong>{{trade.incoterm}}</strong> &nbsp; | &nbsp; {{labels.currency}}: <strong>{{totals.currency}}</strong></p>
${pricedGoods}
<table class="keep">${detailRow('subtotal', 'totals.subtotal')}${charges}
<tr><th>{{labels.total}}${quotationQuantity}{{#if trade.validUntil}} · {{labels.validUntil}} {{trade.validUntil}}{{/if}}</th><th class="num">{{totals.currency}} {{totals.total}}</th></tr></table>
<p class="trade-line"><strong>{{labels.payment}}</strong> · {{trade.payment}}{{#if trade.leadTime}} · {{labels.leadTime}}: {{trade.leadTime}}{{/if}}</p>
{{/if}}
{{#if doc.isShipment}}<table class="keep">
${detailRow('loadingPlace', 'shipping.loadingPlace')}${detailRow('destination', 'shipping.destination')}${logistics}
</table>{{/if}}
${terms}
{{#if doc.showBank}}<table class="keep">${bankRows}</table>{{/if}}
<footer class="pi-foot keep">{{#if sealImg}}{{{sealImg}}}{{else}}{{#if doc.showStampDesign}}<div class="stamp-caption">{{seller.nameZh}}{{#if seller.nameEn}}<br>{{seller.nameEn}}{{/if}}<br>{{labels.authorized}}</div>{{else}}<span class="signline"></span>{{/if}}{{/if}}</footer>
</main>`;

const spec = `
<style>${common}
  .spec-head { display: flex; gap: 13px; align-items: center; border-bottom: 2px solid var(--accent); padding-bottom: 7px; }
  .spec-head h2 { font-size: 1.6em; }
  .spec-title { padding: 10px 6px; color: var(--accent); text-align: center; }
  .spec-doc { text-align: center; margin-bottom: 10px; }
  .spec-card { margin-bottom: 8px; }
  .spec-card td, .spec-card th, .spec-summary td, .spec-summary th { border: 1px solid #555; }
  .spec-card td.detail { padding: 0; }
  .spec-card .photo { padding: 8px; vertical-align: middle; text-align: center; }
  .spec-card .product-image { max-height: 200px; display: block; margin: auto; }
  .spec-card .detail th, .spec-card .detail td { border: 0; border-bottom: 1px solid #b7b7b7; }
  .spec-card .detail tr:last-child td, .spec-card .detail tr:last-child th { border-bottom: 0; }
  .spec-card thead, .spec-card .subtotal, .spec-summary .subtotal { background: #d9e1f2; }
  .spec-summary .total { background: #fff2cc; }
  .spec-summary { width: 65%; margin-left: auto; }
  .spec-delivery { margin-top: 10px; border-top: 1px solid #555; padding-top: 7px; }
</style>
<header class="spec-head">{{{logoImg}}}<div><h2>{{seller.nameZh}}</h2>{{#if seller.nameEn}}<strong>{{seller.nameEn}}</strong>{{/if}}
<p>{{seller.address}}</p><p>{{labels.contact}}: {{seller.contact}} · {{labels.phone}}: {{seller.phone}} · {{labels.email}}: {{seller.email}}</p></div></header>
<h1 class="spec-title">{{doc.title}}</h1>
<p class="spec-doc">{{labels.number}} {{doc.number}} &nbsp; · &nbsp; {{labels.date}} {{doc.date}} &nbsp; · &nbsp; {{labels.buyer}} {{buyer.name}}</p>
{{#each items}}<table class="spec-card">
<colgroup><col style="width:42%"><col style="width:58%"></colgroup>
<thead><tr><th>{{item.index}}. {{item.name}}</th><th>{{labels.parameters}}</th></tr></thead>
<tbody><tr><td class="photo">{{{item.imageTag}}}</td><td class="detail"><table><colgroup><col style="width:39%"><col></colgroup>
{{#each item.params}}<tr><th>{{param.name}}</th><td>{{param.value}}</td></tr>{{/each}}
<tr><th>{{labels.quantity}}</th><td class="num">{{item.quantity}} {{item.unit}}</td></tr>
<tr><th>{{labels.price}}</th><td class="num">{{totals.currency}} {{item.price}}</td></tr>
<tr class="subtotal"><th>{{labels.subtotal}}</th><th class="num">{{totals.currency}} {{item.amount}}</th></tr>
</table></td></tr></tbody></table>{{/each}}
<table class="spec-summary keep">${detailRow('subtotal', 'totals.subtotal', 'subtotal')}${charges}
<tr class="total"><th>{{labels.total}}${quotationQuantity}</th><th class="num">{{totals.currency}} {{totals.total}}</th></tr></table>
<section class="spec-delivery keep"><h2 class="section">{{labels.trade}}</h2>
<p><b>{{labels.leadTime}}</b> · {{trade.leadTime}}</p><p><b>{{labels.payment}}</b> · {{trade.payment}}</p>
<p><b>{{labels.packaging}}</b> · {{trade.packaging}}</p>${terms}</section>`;

export const factoryBuiltinHtml: Record<keyof typeof factoryTemplates, string> = {
  'factory-grid': grid, 'factory-pi': pi, 'factory-spec': spec,
};

export const builtinHtml: Record<BuiltinTemplateId, string> = {
  ...factoryBuiltinHtml,
  ...modernBuiltinHtml,
};
