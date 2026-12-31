import type {ModernTemplateId} from './company-templates.ts';

const baseCss = `
  * { box-sizing: border-box; }
  body { margin: 0; color: #111827; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", Arial, sans-serif; line-height: var(--line-height, 1.42); font-size: var(--font-size, 9.5pt); print-color-adjust: exact; -webkit-print-color-adjust: exact; background: #ffffff; }
  h1, h2, h3, h4, p { margin: 0; }
  table { border-collapse: collapse; table-layout: fixed; width: 100%; }
  thead { display: table-header-group; }
  tr, .keep { break-inside: avoid; }
  th, td { padding: var(--pad-y, 6px) var(--pad-x, 8px); vertical-align: top; overflow-wrap: anywhere; white-space: pre-line; }
  th { text-align: left; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
  .muted { color: #52525b; }
  .micro { font-size: 0.78em; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: #64748b; }
  .logo { max-width: 148px; max-height: 48px; object-fit: contain; display: block; }
  .seal { max-width: 136px; max-height: 68px; object-fit: contain; display: block; }
  .product-image { display: block; max-width: 100%; max-height: 58px; object-fit: contain; margin-top: 4px; border-radius: 2px; }
  .important { color: #b91c1c; font-weight: 600; }
  .extras-list { margin-top: 3px; font-size: 0.86em; color: #475569; }
  .extra-chip { display: inline-block; margin-right: 8px; }
  .extra-chip b { color: #1e293b; font-weight: 600; }
  .declaration-box { margin-top: var(--block-gap, 14px); padding: 8px 10px; border-left: 2.5px solid var(--accent); background: #f8fafc; font-size: 0.9em; color: #334155; }
  .origin-box { margin-top: var(--block-gap, 14px); padding: 8px 10px; border: 1px solid #e2e8f0; font-size: 0.88em; color: #334155; }
  .terms-block { margin-top: var(--block-gap, 14px); }
  .terms-block ol { margin: 6px 0 0; padding-left: 18px; }
  .terms-block li { margin-bottom: 3px; }
  .sign-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: var(--block-gap, 16px); }
  .sign-col { border-top: 1px solid #cbd5e1; padding-top: 8px; }
  .sign-area { min-height: 66px; display: flex; align-items: flex-end; padding: 6px 0; }
  .sign-line { width: 100%; border-bottom: 1px solid #475569; height: 28px; }
  .stamp-badge { border: 1.5px solid #991b1b; color: #991b1b; padding: 5px 10px; font-size: 0.82em; font-weight: 600; text-align: center; display: inline-block; }
  .contract-clauses { margin-top: var(--block-gap, 14px); }
  .contract-clause { padding: 7px 0; border-bottom: 1px solid #e5e7eb; }
  .contract-clause:last-child { border-bottom: 0; }
  .contract-clause h4 { font-size: 0.95em; font-weight: 600; color: #0f172a; margin-bottom: 3px; }
  .contract-clause p { font-size: 0.9em; color: #334155; }
  .contract-clause .zh-sub { margin-top: 4px; color: #52525b; font-size: 0.86em; }
  .bank-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 14px; margin-top: 6px; font-size: 0.9em; }
  .bank-full { grid-column: 1 / -1; }
  .bank-field b { display: block; font-size: 0.8em; color: #64748b; font-weight: 600; }
  .doc-ref { white-space: nowrap; }
`;

const sellerContactLines = `
  {{#if seller.contact}}<div>{{labels.contact}}: {{seller.contact}}{{#if seller.phone}} · <span class="doc-ref">{{seller.phone}}</span>{{/if}}</div>{{else}}{{#if seller.phone}}<div>{{labels.phone}}: <span class="doc-ref">{{seller.phone}}</span></div>{{/if}}{{/if}}
  {{#if seller.email}}<div>{{labels.email}}: {{seller.email}}</div>{{/if}}
  {{#if seller.whatsapp}}<div>{{labels.whatsapp}}: <span class="doc-ref">{{seller.whatsapp}}</span>{{#if seller.zalo}} · {{labels.zalo}}: <span class="doc-ref">{{seller.zalo}}</span>{{/if}}</div>{{else}}{{#if seller.zalo}}<div>{{labels.zalo}}: <span class="doc-ref">{{seller.zalo}}</span></div>{{/if}}{{/if}}
  {{#if seller.registration}}<div>{{labels.registration}}: {{seller.registration}}</div>{{/if}}
  {{#if seller.partner}}<div><strong>{{labels.partner}}:</strong> {{seller.partner}}{{#if seller.partnerAddress}} · {{seller.partnerAddress}}{{/if}}</div>{{/if}}
`;

const buyerContactLines = `
  {{#if buyer.address}}<div>{{buyer.address}}</div>{{/if}}
  {{#if buyer.contact}}<div>{{labels.contact}}: {{buyer.contact}}{{#if buyer.phone}} · {{buyer.phone}}{{/if}}</div>{{else}}{{#if buyer.phone}}<div>{{labels.phone}}: {{buyer.phone}}</div>{{/if}}{{/if}}
  {{#if buyer.email}}<div>{{labels.buyerEmail}}: {{buyer.email}}</div>{{/if}}
  {{#if buyer.registration}}<div>{{labels.registration}}: {{buyer.registration}}</div>{{/if}}
  {{#if doc.isShipment}}<div><strong>{{labels.notify}}:</strong> ________________________</div>{{/if}}
`;

const docRefsLines = `
  {{#if doc.isShipment}}{{#if doc.pi}}<div>{{labels.piNumber}}: <span class="mono doc-ref">{{doc.pi}}</span></div>{{/if}}{{#if doc.sc}}<div>{{labels.contractNumber}}: <span class="mono doc-ref">{{doc.sc}}</span></div>{{/if}}{{/if}}
  {{#if doc.isPacking}}{{#if doc.ci}}<div>{{labels.ciNumber}}: <span class="mono doc-ref">{{doc.ci}}</span></div>{{/if}}{{/if}}
  {{#if doc.isContract}}{{#if contract.place}}<div>{{labels.place}}: {{contract.place}}</div>{{/if}}{{/if}}
`;

const tradeMetaItems = `
  {{#if trade.incoterm}}<div><span class="micro">{{labels.incoterm}}</span><div>{{trade.incoterm}}</div></div>{{/if}}
  {{#unless doc.isPacking}}<div><span class="micro">{{labels.currency}}</span><div class="mono">{{trade.currency}}</div></div>{{/unless}}
  {{#if trade.payment}}<div><span class="micro">{{labels.payment}}</span><div>{{trade.payment}}</div></div>{{/if}}
  {{#if trade.paymentMethods}}<div><span class="micro">{{labels.paymentMethods}}</span><div>{{trade.paymentMethods}}</div></div>{{/if}}
  {{#if trade.leadTime}}<div><span class="micro">{{labels.leadTime}}</span><div>{{trade.leadTime}}</div></div>{{/if}}
  {{#if trade.validUntil}}<div><span class="micro">{{labels.validUntil}}</span><div class="mono">{{trade.validUntil}}</div></div>{{/if}}
  {{#if trade.origin}}<div><span class="micro">{{labels.origin}}</span><div>{{trade.origin}}</div></div>{{/if}}
  {{#if shipping.loadingPlace}}<div><span class="micro">{{labels.loadingPlace}}</span><div>{{shipping.loadingPlace}}</div></div>{{/if}}
  {{#if shipping.destination}}<div><span class="micro">{{labels.destination}}</span><div>{{shipping.destination}}</div></div>{{/if}}
  {{#if doc.isShipment}}
    {{#if shipping.transport}}<div><span class="micro">{{labels.transport}}</span><div>{{shipping.transport}}</div></div>{{/if}}
    {{#if shipping.vehicle}}<div><span class="micro">{{labels.vehicle}}</span><div>{{shipping.vehicle}}</div></div>{{/if}}
    {{#if shipping.shipDate}}<div><span class="micro">{{labels.shipDate}}</span><div class="mono">{{shipping.shipDate}}</div></div>{{/if}}
    {{#if shipping.marks}}<div><span class="micro">{{labels.marks}}</span><div>{{shipping.marks}}</div></div>{{/if}}
  {{/if}}
`;

const pricedTable = `
<table class="goods-table">
  <colgroup>
    <col style="width:6%"><col style="width:34%"><col style="width:14%"><col style="width:11%"><col style="width:11%"><col style="width:12%"><col style="width:12%">
  </colgroup>
  <thead>
    <tr>
      <th>{{labels.index}}</th>
      <th>{{labels.name}}</th>
      <th>{{labels.model}}</th>
      <th>{{labels.hsCode}}</th>
      <th class="num">{{labels.quantity}}</th>
      <th class="num">{{labels.price}}</th>
      <th class="num">{{labels.amount}}</th>
    </tr>
  </thead>
  <tbody>
    {{#each items}}
    <tr>
      <td class="mono muted">{{item.index}}</td>
      <td>
        <strong>{{item.name}}</strong>
        {{#if item.spec}}<div class="muted">{{item.spec}}</div>{{/if}}
        {{#if item.extras}}<div class="extras-list">{{#each item.extras}}<span class="extra-chip"><b>{{extra.label}}:</b> {{extra.value}}</span>{{/each}}</div>{{/if}}
        {{{item.imageTag}}}
      </td>
      <td class="mono">{{item.model}}</td>
      <td class="mono muted">{{item.hsCode}}</td>
      <td class="num">{{item.quantity}} {{item.unit}}</td>
      <td class="num">{{item.price}}</td>
      <td class="num"><strong>{{item.amount}}</strong></td>
    </tr>
    {{/each}}
  </tbody>
</table>
`;

const packingTable = `
<table class="goods-table">
  <colgroup>
    <col style="width:24%"><col style="width:13%"><col style="width:11%"><col style="width:11%"><col style="width:10%"><col style="width:10%"><col style="width:10%"><col style="width:11%">
  </colgroup>
  <thead>
    <tr>
      <th>{{labels.name}}</th>
      <th>{{labels.model}}</th>
      <th>{{labels.packaging}}</th>
      <th class="num">{{labels.quantity}}</th>
      <th class="num">{{labels.cartons}}</th>
      <th class="num">{{labels.netWeight}}</th>
      <th class="num">{{labels.grossWeight}}</th>
      <th class="num">{{labels.volume}}</th>
    </tr>
  </thead>
  <tbody>
    {{#each items}}
    <tr>
      <td>
        <strong>{{item.name}}</strong>
        {{#if item.packing.size}}<div class="muted">{{labels.cartonSize}}: {{item.packing.size}} cm</div>{{/if}}
        {{#if item.extras}}<div class="extras-list">{{#each item.extras}}<span class="extra-chip"><b>{{extra.label}}:</b> {{extra.value}}</span>{{/each}}</div>{{/if}}
      </td>
      <td class="mono">{{item.model}}</td>
      <td>{{item.packing.packing}}{{#if item.packing.perCarton}}<div class="muted">{{item.packing.perCarton}}/ctn</div>{{/if}}</td>
      <td class="num">{{item.quantity}} {{item.unit}}</td>
      <td class="num">{{item.packing.cartons}}</td>
      <td class="num">{{item.packing.netWeight}}</td>
      <td class="num">{{item.packing.grossWeight}}</td>
      <td class="num">{{item.packing.volume}}</td>
    </tr>
    {{/each}}
    <tr class="packing-total-row">
      <th colspan="3">{{labels.total}}</th>
      <td class="num"><strong>{{packing.quantity}}</strong></td>
      <td class="num"><strong>{{packing.totalCartons}}</strong></td>
      <td class="num"><strong>{{packing.totalNetWeight}}</strong></td>
      <td class="num"><strong>{{packing.totalGrossWeight}}</strong></td>
      <td class="num"><strong>{{packing.totalVolume}}</strong></td>
    </tr>
  </tbody>
</table>
`;

const contractBody = `
<section class="contract-clauses">
  <div class="contract-meta-bar keep">
    {{#if contract.place}}<span><b>{{labels.place}}:</b> {{contract.place}}</span>{{/if}}
    <span><b>{{labels.currency}}:</b> {{trade.currency}}</span>
    {{#if contract.prepayment}}<span><b>{{labels.prepayment}}:</b> {{contract.prepayment}}% / {{contract.balance}}%</span>{{/if}}
    {{#if contract.inspectionDays}}<span><b>{{labels.inspectionDays}}:</b> {{contract.inspectionDays}}</span>{{/if}}
  </div>
  {{#each contract.clauses}}
  <article class="contract-clause keep">
    <h4>{{clause.heading}}</h4>
    <p>{{clause.body}}</p>
    {{#if clause.zhHeading}}<div class="zh-sub"><strong>{{clause.zhHeading}}</strong> — {{clause.zhBody}}</div>{{/if}}
  </article>
  {{/each}}
</section>
`;

const totalsSummary = `
{{#unless doc.hideTotal}}
<div class="totals-wrap keep">
  <table class="totals-table">
    <tbody>
      <tr><td class="muted">{{labels.subtotal}}</td><td class="num">{{totals.currency}} {{totals.subtotal}}</td></tr>
      {{#if totals.feeItems}}
        {{#each totals.feeItems}}
        <tr><td class="muted">{{fee.name}}</td><td class="num">{{totals.currency}} {{fee.amount}}</td></tr>
        {{/each}}
      {{else}}
        {{#if totals.fees}}<tr><td class="muted">{{labels.fees}}</td><td class="num">{{totals.currency}} {{totals.fees}}</td></tr>{{/if}}
      {{/if}}
      {{#if totals.freight}}<tr><td class="muted">{{labels.freight}}</td><td class="num">{{totals.currency}} {{totals.freight}}</td></tr>{{/if}}
      {{#if totals.insurance}}<tr><td class="muted">{{labels.insurance}}</td><td class="num">{{totals.currency}} {{totals.insurance}}</td></tr>{{/if}}
      {{#if totals.discount}}<tr class="important"><td>{{labels.discount}}</td><td class="num">-{{totals.currency}} {{totals.discount}}</td></tr>{{/if}}
      <tr class="grand-total-row">
        <th>{{labels.total}}{{#if doc.isQuotation}}{{#if totals.quantitySummary}} · {{totals.quantitySummary}}{{/if}}{{/if}}</th>
        <th class="num">{{totals.currency}} {{totals.total}}</th>
      </tr>
    </tbody>
  </table>
  {{#if totals.amountInWords}}<div class="words-line"><span class="micro">{{labels.amountInWords}}:</span> {{totals.amountInWords}}</div>{{/if}}
</div>
{{/unless}}
`;

const declarationAndOrigin = `
{{#if doc.declaration}}<section class="declaration-box keep"><div class="micro">{{labels.declaration}}</div><p>{{doc.declaration}}</p></section>{{/if}}
{{#if shipping.originStatement}}<section class="origin-box keep"><p>{{shipping.originStatement}}</p></section>{{/if}}
`;

const termsSection = `
{{#if terms}}
<section class="terms-block keep">
  <h3 class="section-heading">{{labels.terms}}</h3>
  <ol>
    {{#each terms}}
    <li>{{#if term.important}}<strong class="important">{{term.text}}</strong>{{else}}{{term.text}}{{/if}}</li>
    {{/each}}
  </ol>
</section>
{{/if}}
`;

const bankSection = `
{{#if doc.showBank}}
<section class="bank-section keep">
  <h3 class="section-heading">{{labels.bank}}</h3>
  <div class="bank-grid">
    <div class="bank-field"><b>{{labels.beneficiary}}</b><span>{{bank.beneficiary}}</span></div>
    <div class="bank-field"><b>{{labels.account}}</b><span class="mono">{{bank.account}}</span></div>
    <div class="bank-field"><b>{{labels.bankName}}</b><span>{{bank.bankName}}</span></div>
    <div class="bank-field"><b>{{labels.swift}}</b><span class="mono">{{bank.swift}}</span></div>
    {{#if bank.bankAddress}}<div class="bank-field bank-full"><b>{{labels.bankAddress}}</b><span>{{bank.bankAddress}}</span></div>{{/if}}
    {{#if bank.beneficiaryAddress}}<div class="bank-field bank-full"><b>{{labels.beneficiaryAddress}}</b><span>{{bank.beneficiaryAddress}}</span></div>{{/if}}
  </div>
</section>
{{/if}}
`;

const signatureSection = `
<footer class="sign-grid keep">
  <div class="sign-col">
    <div class="micro">{{labels.forSeller}}</div>
    <div class="sign-area">
      {{#if sealImg}}{{{sealImg}}}{{else}}{{#if doc.showStampDesign}}<span class="stamp-badge">{{seller.nameZh}}{{#if seller.nameEn}}<br>{{seller.nameEn}}{{/if}}<br>{{labels.authorized}}</span>{{else}}<span class="sign-line"></span>{{/if}}{{/if}}
    </div>
    <div class="muted">{{seller.name}}</div>
  </div>
  <div class="sign-col">
    <div class="micro">{{labels.forBuyer}}</div>
    <div class="sign-area"><span class="sign-line"></span></div>
    <div class="muted">{{buyer.name}}</div>
  </div>
</footer>
`;

const documentBodySwitch = `
{{#if doc.isContract}}
  ${contractBody}
{{else}}
  {{#if doc.isPacking}}
    ${packingTable}
  {{else}}
    ${pricedTable}
    ${totalsSummary}
  {{/if}}
{{/if}}
`;

const linearHtml = `
<style>${baseCss}
  .m-linear { border-top: 2px solid var(--accent); padding-top: 14px; }
  .m-linear .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; padding-bottom: 14px; border-bottom: 1px solid #e5e7eb; }
  .m-linear .brand { display: flex; gap: 12px; align-items: flex-start; }
  .m-linear .seller-title { font-size: 1.25em; font-weight: 600; color: #09090b; }
  .m-linear .doc-box { text-align: right; flex-shrink: 0; }
  .m-linear .doc-box h1 { font-size: 1.65em; font-weight: 600; letter-spacing: -0.02em; color: var(--accent); line-height: 1.1; }
  .m-linear .doc-sub { font-size: 0.9em; color: #52525b; margin-top: 2px; }
  .m-linear .doc-kv { margin-top: 6px; font-size: 0.88em; color: #3f3f46; }
  .m-linear .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; padding: 12px 0; border-bottom: 1px solid #e5e7eb; }
  .m-linear .party-name { font-weight: 600; font-size: 1.02em; margin: 3px 0; color: #09090b; }
  .m-linear .meta-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px 14px; padding: 10px 0; border-bottom: 1px solid #e5e7eb; margin-bottom: var(--block-gap, 14px); font-size: 0.88em; }
  .m-linear .goods-table th { border-bottom: 1px solid #18181b; font-size: 0.82em; text-transform: uppercase; letter-spacing: 0.04em; color: #52525b; font-weight: 600; }
  .m-linear .goods-table td { border-bottom: 1px solid #e5e7eb; }
  .m-linear .packing-total-row th, .m-linear .packing-total-row td { border-top: 1.5px solid #18181b; border-bottom: 0; background: #fafafa; }
  .m-linear .totals-wrap { margin-top: 10px; }
  .m-linear .totals-table { width: 48%; margin-left: auto; }
  .m-linear .totals-table td, .m-linear .totals-table th { border-bottom: 1px solid #f1f5f9; }
  .m-linear .grand-total-row th { border-top: 1.5px solid var(--accent); border-bottom: 0; font-size: 1.08em; color: var(--accent); padding-top: 8px; }
  .m-linear .words-line { margin-top: 8px; padding-top: 6px; border-top: 1px solid #f1f5f9; font-size: 0.86em; color: #3f3f46; }
  .m-linear .section-heading { font-size: 0.84em; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; color: #09090b; padding-bottom: 5px; border-bottom: 1px solid #e5e7eb; }
  .m-linear .bank-section { margin-top: var(--block-gap, 14px); }
  .m-linear .contract-meta-bar { display: flex; flex-wrap: wrap; gap: 10px 18px; padding: 8px 0; border-bottom: 1px solid #e5e7eb; font-size: 0.88em; margin-bottom: 6px; }
</style>
<main class="m-linear">
  <header class="head">
    <div class="brand">
      {{{logoImg}}}
      <div>
        <div class="seller-title">{{seller.name}}</div>
        {{#if seller.address}}<div class="muted">{{seller.address}}</div>{{/if}}
      </div>
    </div>
    <div class="doc-box">
      <h1>{{doc.titlePrimary}}</h1>
      {{#if doc.titleSecondary}}<div class="doc-sub">{{doc.titleSecondary}}</div>{{/if}}
      <div class="doc-kv">
        <div>{{labels.number}}: <strong class="mono doc-ref">{{doc.number}}</strong></div>
        <div>{{labels.date}}: <span class="mono doc-ref">{{doc.date}}</span></div>
        ${docRefsLines}
      </div>
    </div>
  </header>
  <section class="parties">
    <div>
      <div class="micro">{{parties.seller}}</div>
      <div class="party-name">{{seller.name}}</div>
      ${sellerContactLines}
    </div>
    <div>
      <div class="micro">{{parties.buyer}}</div>
      <div class="party-name">{{buyer.name}}</div>
      ${buyerContactLines}
    </div>
  </section>
  {{#unless doc.isContract}}
  <section class="meta-strip">${tradeMetaItems}</section>
  {{/unless}}
  ${documentBodySwitch}
  ${declarationAndOrigin}
  ${termsSection}
  ${bankSection}
  ${signatureSection}
</main>
`;

const sidebarHtml = `
<style>${baseCss}
  .m-sidebar { display: grid; grid-template-columns: 30% 70%; gap: 0; border: 1px solid #e2e8f0; min-height: 92vh; }
  .m-sidebar .rail { background: #f8fafc; border-right: 1px solid #e2e8f0; padding: 14px 12px; display: flex; flex-direction: column; gap: 12px; }
  .m-sidebar .rail-accent { height: 4px; background: var(--accent); margin: -14px -12px 4px; }
  .m-sidebar .rail h1 { font-size: 1.38em; font-weight: 700; color: var(--accent); line-height: 1.15; }
  .m-sidebar .rail-block { border-top: 1px solid #e2e8f0; padding-top: 9px; font-size: 0.86em; }
  .m-sidebar .rail-block strong { display: block; margin: 2px 0; color: #0f172a; }
  .m-sidebar .rail-meta { display: flex; flex-direction: column; gap: 6px; font-size: 0.86em; }
  .m-sidebar .workspace { padding: 14px 16px; min-width: 0; }
  .m-sidebar .ws-head { display: flex; justify-content: space-between; align-items: baseline; padding-bottom: 10px; border-bottom: 1.5px solid var(--accent); margin-bottom: 12px; }
  .m-sidebar .ws-head h2 { font-size: 1.18em; font-weight: 600; color: #0f172a; }
  .m-sidebar .goods-table th { background: #f8fafc; border-top: 1px solid #cbd5e1; border-bottom: 1px solid #cbd5e1; font-size: 0.82em; color: #475569; }
  .m-sidebar .goods-table td { border-bottom: 1px solid #e2e8f0; }
  .m-sidebar .packing-total-row th, .m-sidebar .packing-total-row td { background: #f1f5f9; border-top: 1.5px solid #334155; }
  .m-sidebar .totals-wrap { margin-top: 12px; }
  .m-sidebar .totals-table { width: 56%; margin-left: auto; }
  .m-sidebar .grand-total-row th { background: var(--accent); color: #ffffff; padding: 7px 9px; }
  .m-sidebar .words-line { margin-top: 6px; font-size: 0.84em; color: #475569; }
  .m-sidebar .section-heading { font-size: 0.86em; font-weight: 700; color: var(--accent); margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.04em; }
  .m-sidebar .bank-section { margin-top: var(--block-gap, 14px); padding: 9px 10px; border: 1px solid #e2e8f0; background: #f8fafc; }
  .m-sidebar .contract-meta-bar { display: flex; flex-wrap: wrap; gap: 8px 14px; padding: 7px 9px; background: #f8fafc; border: 1px solid #e2e8f0; font-size: 0.86em; margin-bottom: 8px; }
</style>
<main class="m-sidebar">
  <aside class="rail">
    <div class="rail-accent"></div>
    {{{logoImg}}}
    <div>
      <h1>{{doc.titlePrimary}}</h1>
      {{#if doc.titleSecondary}}<div class="muted">{{doc.titleSecondary}}</div>{{/if}}
    </div>
    <div class="rail-block">
      <div class="micro">{{labels.number}}</div>
      <strong class="mono doc-ref">{{doc.number}}</strong>
      <div class="micro" style="margin-top:6px">{{labels.date}}</div>
      <div class="mono doc-ref">{{doc.date}}</div>
      ${docRefsLines}
    </div>
    <div class="rail-block">
      <div class="micro">{{parties.seller}}</div>
      <strong>{{seller.name}}</strong>
      {{#if seller.address}}<div>{{seller.address}}</div>{{/if}}
      ${sellerContactLines}
    </div>
    <div class="rail-block">
      <div class="micro">{{parties.buyer}}</div>
      <strong>{{buyer.name}}</strong>
      ${buyerContactLines}
    </div>
    {{#unless doc.isContract}}
    <div class="rail-block rail-meta">
      ${tradeMetaItems}
    </div>
    {{/unless}}
  </aside>
  <section class="workspace">
    <header class="ws-head">
      <h2>{{seller.name}}</h2>
      <span class="mono muted">{{doc.number}}</span>
    </header>
    ${documentBodySwitch}
    ${declarationAndOrigin}
    ${termsSection}
    ${bankSection}
    ${signatureSection}
  </section>
</main>
`;

const boldHeaderHtml = `
<style>${baseCss}
  .m-bold .banner { background: var(--accent); color: #ffffff; padding: 16px 18px; display: flex; justify-content: space-between; align-items: center; gap: 18px; }
  .m-bold .banner-brand { display: flex; gap: 12px; align-items: center; }
  .m-bold .banner .logo { background: #ffffff; padding: 4px 6px; border-radius: 3px; }
  .m-bold .banner h2 { font-size: 1.3em; font-weight: 700; color: #ffffff; }
  .m-bold .banner p { font-size: 0.86em; opacity: 0.92; margin-top: 2px; }
  .m-bold .banner-doc { text-align: right; flex-shrink: 0; }
  .m-bold .banner-doc h1 { font-size: 1.72em; font-weight: 700; letter-spacing: 0.02em; color: #ffffff; line-height: 1.1; }
  .m-bold .banner-pill { display: inline-block; margin-top: 6px; padding: 3px 9px; background: rgba(255,255,255,0.16); border-radius: 3px; font-size: 0.86em; }
  .m-bold .summary-bar { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; padding: 10px 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-top: 0; }
  .m-bold .body { padding-top: 14px; }
  .m-bold .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: var(--block-gap, 14px); }
  .m-bold .party-card { border: 1px solid #e2e8f0; border-top: 2.5px solid var(--accent); padding: 9px 11px; }
  .m-bold .party-card strong { display: block; font-size: 1.02em; margin: 3px 0; }
  .m-bold .goods-table th { background: #0f172a; color: #ffffff; font-size: 0.83em; font-weight: 600; }
  .m-bold .goods-table td { border-bottom: 1px solid #e2e8f0; }
  .m-bold .packing-total-row th, .m-bold .packing-total-row td { background: #f1f5f9; border-top: 2px solid #0f172a; }
  .m-bold .totals-wrap { margin-top: 12px; }
  .m-bold .totals-table { width: 48%; margin-left: auto; border: 1px solid #e2e8f0; }
  .m-bold .totals-table td, .m-bold .totals-table th { border-bottom: 1px solid #e2e8f0; }
  .m-bold .grand-total-row th { background: var(--accent); color: #ffffff; font-size: 1.06em; border-bottom: 0; }
  .m-bold .words-line { margin-top: 7px; font-size: 0.86em; color: #334155; }
  .m-bold .section-heading { font-size: 0.9em; font-weight: 700; color: #0f172a; border-left: 3px solid var(--accent); padding-left: 8px; margin-bottom: 6px; }
  .m-bold .bank-section { margin-top: var(--block-gap, 14px); padding: 10px 12px; border: 1px solid #e2e8f0; }
  .m-bold .contract-meta-bar { display: flex; flex-wrap: wrap; gap: 10px 18px; padding: 8px 12px; background: #f8fafc; border-left: 3px solid var(--accent); font-size: 0.88em; margin-bottom: 8px; }
</style>
<main class="m-bold">
  <header class="banner">
    <div class="banner-brand">
      {{{logoImg}}}
      <div>
        <h2>{{seller.name}}</h2>
        {{#if seller.address}}<p>{{seller.address}}</p>{{/if}}
      </div>
    </div>
    <div class="banner-doc">
      <h1>{{doc.titlePrimary}}</h1>
      {{#if doc.titleSecondary}}<p>{{doc.titleSecondary}}</p>{{/if}}
      <div class="banner-pill mono">{{doc.number}} · {{doc.date}}</div>
    </div>
  </header>
  <section class="summary-bar">
    <div><span class="micro">{{labels.number}}</span><div class="mono"><strong>{{doc.number}}</strong></div></div>
    <div><span class="micro">{{labels.date}}</span><div class="mono">{{doc.date}}</div></div>
    {{#unless doc.isPacking}}<div><span class="micro">{{labels.currency}}</span><div class="mono"><strong>{{trade.currency}}</strong></div></div>{{/unless}}
    {{#if trade.incoterm}}<div><span class="micro">{{labels.incoterm}}</span><div>{{trade.incoterm}}</div></div>{{/if}}
    {{#if trade.validUntil}}<div><span class="micro">{{labels.validUntil}}</span><div class="mono">{{trade.validUntil}}</div></div>{{/if}}
    {{#if trade.payment}}<div><span class="micro">{{labels.payment}}</span><div>{{trade.payment}}</div></div>{{/if}}
    {{#if trade.leadTime}}<div><span class="micro">{{labels.leadTime}}</span><div>{{trade.leadTime}}</div></div>{{/if}}
    {{#if doc.isShipment}}${docRefsLines}{{/if}}
  </section>
  <div class="body">
    <section class="parties">
      <div class="party-card">
        <div class="micro">{{parties.seller}}</div>
        <strong>{{seller.name}}</strong>
        ${sellerContactLines}
      </div>
      <div class="party-card">
        <div class="micro">{{parties.buyer}}</div>
        <strong>{{buyer.name}}</strong>
        ${buyerContactLines}
      </div>
    </section>
    ${documentBodySwitch}
    ${declarationAndOrigin}
    ${termsSection}
    ${bankSection}
    ${signatureSection}
  </div>
</main>
`;

const catalogGoods = `
<section class="catalog-list">
  {{#each items}}
  <article class="catalog-item keep">
    <div class="catalog-media">
      <span class="catalog-idx mono">#{{item.index}}</span>
      {{{item.imageTag}}}
    </div>
    <div class="catalog-body">
      <div class="catalog-title-row">
        <div>
          <h3>{{item.name}}</h3>
          <div class="catalog-sub mono">{{#if item.model}}{{labels.model}}: {{item.model}}{{/if}}{{#if item.hsCode}} · {{labels.hsCode}}: {{item.hsCode}}{{/if}}</div>
        </div>
        <div class="catalog-price-col num">
          <div class="catalog-amount">{{totals.currency}} {{item.amount}}</div>
          <div class="muted">{{item.quantity}} {{item.unit}} × {{item.price}}</div>
        </div>
      </div>
      {{#if item.spec}}<p class="catalog-spec">{{item.spec}}</p>{{/if}}
      {{#if item.params}}
      <table class="catalog-params">
        <tbody>
          {{#each item.params}}
          <tr><th>{{param.name}}</th><td>{{param.value}}</td></tr>
          {{/each}}
        </tbody>
      </table>
      {{/if}}
      {{#if item.extras}}
      <div class="extras-list">
        {{#each item.extras}}<span class="extra-chip"><b>{{extra.label}}:</b> {{extra.value}}</span>{{/each}}
      </div>
      {{/if}}
    </div>
  </article>
  {{/each}}
</section>
`;

const catalogHtml = `
<style>${baseCss}
  .m-catalog .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding-bottom: 12px; border-bottom: 2px solid var(--accent); margin-bottom: 12px; }
  .m-catalog .head-brand { display: flex; gap: 12px; align-items: center; }
  .m-catalog .head h1 { font-size: 1.58em; font-weight: 700; color: var(--accent); line-height: 1.1; }
  .m-catalog .head-right { text-align: right; flex-shrink: 0; }
  .m-catalog .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 12px; font-size: 0.9em; }
  .m-catalog .party-pane { padding: 9px 11px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 3px; }
  .m-catalog .party-pane strong { display: block; margin: 2px 0; color: #0f172a; }
  .m-catalog .meta-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px 12px; padding: 8px 11px; border: 1px solid #e2e8f0; margin-bottom: var(--block-gap, 14px); font-size: 0.86em; }
  .m-catalog .catalog-list { display: flex; flex-direction: column; gap: 10px; }
  .m-catalog .catalog-item { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 12px; border: 1px solid #cbd5e1; border-radius: 3px; padding: 10px; background: #ffffff; }
  .m-catalog .catalog-media { display: flex; flex-direction: column; align-items: center; justify-content: center; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 2px; padding: 8px; position: relative; min-height: 88px; }
  .m-catalog .catalog-idx { align-self: flex-start; font-size: 0.78em; color: #64748b; margin-bottom: 4px; }
  .m-catalog .catalog-media .product-image { max-height: 112px; max-width: 112px; margin: auto; }
  .m-catalog .catalog-title-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0; }
  .m-catalog .catalog-title-row h3 { font-size: 1.06em; font-weight: 700; color: #0f172a; }
  .m-catalog .catalog-sub { font-size: 0.82em; color: #64748b; margin-top: 2px; }
  .m-catalog .catalog-amount { font-size: 1.08em; font-weight: 700; color: var(--accent); }
  .m-catalog .catalog-spec { margin-top: 5px; font-size: 0.88em; color: #334155; }
  .m-catalog .catalog-params { margin-top: 6px; font-size: 0.84em; }
  .m-catalog .catalog-params th { width: 32%; background: #f8fafc; color: #475569; border: 1px solid #e2e8f0; padding: 3px 6px; font-weight: 600; }
  .m-catalog .catalog-params td { border: 1px solid #e2e8f0; padding: 3px 6px; }
  .m-catalog .goods-table th { background: #f1f5f9; border: 1px solid #cbd5e1; font-size: 0.82em; }
  .m-catalog .goods-table td { border: 1px solid #e2e8f0; }
  .m-catalog .totals-wrap { margin-top: 12px; }
  .m-catalog .totals-table { width: 50%; margin-left: auto; border: 1px solid #cbd5e1; }
  .m-catalog .totals-table td, .m-catalog .totals-table th { border-bottom: 1px solid #e2e8f0; }
  .m-catalog .grand-total-row th { background: #f8fafc; color: var(--accent); font-size: 1.08em; border-top: 2px solid var(--accent); border-bottom: 0; }
  .m-catalog .words-line { margin-top: 7px; font-size: 0.86em; color: #334155; }
  .m-catalog .section-heading { font-size: 0.88em; font-weight: 700; color: var(--accent); padding-bottom: 4px; border-bottom: 1px solid #e2e8f0; margin-bottom: 6px; }
  .m-catalog .bank-section { margin-top: var(--block-gap, 14px); padding: 9px 11px; border: 1px solid #e2e8f0; background: #f8fafc; }
  .m-catalog .contract-meta-bar { display: flex; flex-wrap: wrap; gap: 10px 16px; padding: 8px 10px; background: #f8fafc; border: 1px solid #e2e8f0; font-size: 0.86em; margin-bottom: 8px; }
</style>
<main class="m-catalog">
  <header class="head">
    <div class="head-brand">
      {{{logoImg}}}
      <div>
        <strong>{{seller.name}}</strong>
        {{#if seller.address}}<div class="muted">{{seller.address}}</div>{{/if}}
      </div>
    </div>
    <div class="head-right">
      <h1>{{doc.titlePrimary}}</h1>
      {{#if doc.titleSecondary}}<div class="muted">{{doc.titleSecondary}}</div>{{/if}}
      <div class="mono">{{doc.number}} · {{doc.date}}</div>
      ${docRefsLines}
    </div>
  </header>
  <section class="parties">
    <div class="party-pane"><div class="micro">{{parties.seller}}</div><strong>{{seller.name}}</strong>${sellerContactLines}</div>
    <div class="party-pane"><div class="micro">{{parties.buyer}}</div><strong>{{buyer.name}}</strong>${buyerContactLines}</div>
  </section>
  {{#unless doc.isContract}}
  <section class="meta-row">${tradeMetaItems}</section>
  {{/unless}}
  {{#if doc.isContract}}
    ${contractBody}
  {{else}}
    {{#if doc.isPacking}}
      ${packingTable}
    {{else}}
      ${catalogGoods}
      ${totalsSummary}
    {{/if}}
  {{/if}}
  ${declarationAndOrigin}
  ${termsSection}
  ${bankSection}
  ${signatureSection}
</main>
`;

const borderedHtml = `
<style>${baseCss}
  .m-bordered { border: 1.5px solid #1e293b; }
  .m-bordered .b-table { width: 100%; border-collapse: collapse; }
  .m-bordered .b-table th, .m-bordered .b-table td, .m-bordered .goods-table th, .m-bordered .goods-table td { border: 1px solid #334155; }
  .m-bordered .b-head td { vertical-align: middle; }
  .m-bordered .b-title { text-align: center; }
  .m-bordered .b-title h1 { font-size: 1.58em; font-weight: 700; color: var(--accent); text-transform: uppercase; letter-spacing: 0.03em; }
  .m-bordered .b-band th { background: #e2e8f0; color: #0f172a; font-size: 0.84em; font-weight: 700; text-transform: uppercase; }
  .m-bordered .goods-table th { background: #e2e8f0; color: #0f172a; font-size: 0.82em; font-weight: 700; }
  .m-bordered .b-block { border-top: 1px solid #334155; }
  .m-bordered .b-block-title { background: #e2e8f0; border-bottom: 1px solid #334155; padding: 4px 8px; font-size: 0.84em; font-weight: 700; color: #0f172a; text-transform: uppercase; }
  .m-bordered .b-block-body { padding: 7px 9px; }
  .m-bordered .totals-wrap { margin-top: 0; border-top: 1px solid #334155; }
  .m-bordered .totals-table { width: 100%; }
  .m-bordered .totals-table td, .m-bordered .totals-table th { border-bottom: 1px solid #cbd5e1; padding: 5px 8px; }
  .m-bordered .grand-total-row th { background: #f1f5f9; color: var(--accent); font-size: 1.05em; border-top: 1.5px solid #1e293b; border-bottom: 0; }
  .m-bordered .words-line { border-top: 1px solid #334155; padding: 6px 8px; font-size: 0.88em; background: #f8fafc; }
  .m-bordered .terms-block { margin-top: 0; border-top: 1px solid #334155; }
  .m-bordered .terms-block .section-heading { background: #e2e8f0; border-bottom: 1px solid #334155; padding: 4px 8px; font-size: 0.84em; font-weight: 700; text-transform: uppercase; }
  .m-bordered .terms-block ol { margin: 6px 10px 8px; padding-left: 18px; }
  .m-bordered .bank-section { margin-top: 0; border-top: 1px solid #334155; }
  .m-bordered .bank-section .section-heading { background: #e2e8f0; border-bottom: 1px solid #334155; padding: 4px 8px; font-size: 0.84em; font-weight: 700; text-transform: uppercase; }
  .m-bordered .bank-grid { padding: 7px 9px; margin-top: 0; }
  .m-bordered .declaration-box { margin-top: 0; border-left: 0; border-top: 1px solid #334155; background: #f8fafc; }
  .m-bordered .origin-box { margin-top: 0; border: 0; border-top: 1px solid #334155; }
  .m-bordered .sign-grid { margin-top: 0; gap: 0; border-top: 1px solid #334155; }
  .m-bordered .sign-col { border-top: 0; padding: 8px 10px; }
  .m-bordered .sign-col + .sign-col { border-left: 1px solid #334155; }
  .m-bordered .contract-clauses { margin-top: 0; border-top: 1px solid #334155; padding: 8px 10px; }
  .m-bordered .contract-meta-bar { display: flex; flex-wrap: wrap; gap: 8px 16px; padding-bottom: 6px; border-bottom: 1px solid #cbd5e1; font-size: 0.86em; margin-bottom: 6px; }
  .m-bordered .packing-total-row th, .m-bordered .packing-total-row td { background: #f1f5f9; }
</style>
<main class="m-bordered">
  <table class="b-table b-head">
    <colgroup><col style="width:20%"><col style="width:48%"><col style="width:32%"></colgroup>
    <tr>
      <td>{{{logoImg}}}</td>
      <td class="b-title">
        <h1>{{doc.titlePrimary}}</h1>
        {{#if doc.titleSecondary}}<strong>{{doc.titleSecondary}}</strong>{{/if}}
      </td>
      <td class="mono">
        <div><b>{{labels.number}}:</b> <span class="doc-ref">{{doc.number}}</span></div>
        <div><b>{{labels.date}}:</b> <span class="doc-ref">{{doc.date}}</span></div>
        {{#if trade.validUntil}}<div><b>{{labels.validUntil}}:</b> {{trade.validUntil}}</div>{{/if}}
        ${docRefsLines}
      </td>
    </tr>
  </table>
  <table class="b-table b-band">
    <colgroup><col style="width:50%"><col style="width:50%"></colgroup>
    <tr><th>{{parties.seller}}</th><th>{{parties.buyer}}</th></tr>
    <tr>
      <td><strong>{{seller.name}}</strong>{{#if seller.address}}<div>{{seller.address}}</div>{{/if}}${sellerContactLines}</td>
      <td><strong>{{buyer.name}}</strong>${buyerContactLines}</td>
    </tr>
  </table>
  {{#unless doc.isContract}}
  <table class="b-table b-band">
    <colgroup><col style="width:25%"><col style="width:20%"><col style="width:30%"><col style="width:25%"></colgroup>
    <tr><th>{{labels.incoterm}}</th><th>{{labels.currency}}</th><th>{{labels.payment}}</th><th>{{labels.leadTime}}</th></tr>
    <tr><td>{{trade.incoterm}}</td><td class="mono">{{trade.currency}}</td><td>{{trade.payment}}{{#if trade.paymentMethods}}<div class="muted">{{trade.paymentMethods}}</div>{{/if}}</td><td>{{trade.leadTime}}</td></tr>
  </table>
  {{#if doc.isShipment}}
  <table class="b-table b-band">
    <colgroup><col style="width:25%"><col style="width:25%"><col style="width:25%"><col style="width:25%"></colgroup>
    <tr><th>{{labels.loadingPlace}}</th><th>{{labels.destination}}</th><th>{{labels.transport}}</th><th>{{labels.marks}}</th></tr>
    <tr><td>{{shipping.loadingPlace}}</td><td>{{shipping.destination}}</td><td>{{shipping.transport}}{{#if shipping.vehicle}} · {{shipping.vehicle}}{{/if}}</td><td>{{shipping.marks}}</td></tr>
  </table>
  {{/if}}
  {{/unless}}
  ${documentBodySwitch}
  ${declarationAndOrigin}
  ${termsSection}
  ${bankSection}
  ${signatureSection}
</main>
`;

export const modernBuiltinHtml: Record<ModernTemplateId, string> = {
  'modern-linear': linearHtml,
  'modern-sidebar': sidebarHtml,
  'modern-bold-header': boldHeaderHtml,
  'modern-catalog': catalogHtml,
  'modern-bordered': borderedHtml,
};
