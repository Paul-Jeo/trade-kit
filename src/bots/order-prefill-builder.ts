import type {BotOrderPrefillItem, BotOrderPrefillPayload, BotOrderPrefillProposal} from '../bot-types.ts';
import {findCompany, upgradeCompanyWorkspace} from '../companies.ts';
import {companyTemplatesFor} from '../company-templates.ts';
import {pickIntoOrder} from '../customers.ts';
import {createOrder, documentView, orderDocumentTypes, orderProduct} from '../documents.ts';
import {
  currencyNames,
  money,
  quoteIssues,
  totals,
  validDecimal,
  type CompanyTemplate,
  type Data,
  type DocType,
  type Product,
  type Quote,
  type QuoteIssue,
  type Template,
} from '../domain.ts';

export type PrefillBlockCode =
  | ''
  | 'proposal_incomplete'
  | 'proposal_expired'
  | 'already_applied'
  | 'currency_conflict'
  | 'unsupported_currency'
  | 'company_unavailable'
  | 'template_unavailable'
  | 'customer_unavailable'
  | 'no_items';

export interface PrefillDocumentIssue {
  view: DocType;
  issue: QuoteIssue;
}

export interface PrefillTotalsSummary {
  currency: string;
  itemCount: number;
  subtotal: string;
  discount: string;
  fees: string;
  freight: string;
  insurance: string;
  total: string;
  invalid: boolean;
}

export interface PrefillPriceConflict {
  itemId: string;
  name: string;
  detail: string;
}

export interface BuildOrderFromPrefillInput {
  proposal: Pick<BotOrderPrefillProposal, 'reservedQuoteId' | 'appliedQuoteId' | 'expired' | 'state' |
    'payload' | 'terminalReason' | 'companyId' | 'customerId' | 'customerName'>;
  workspaceData: Data;
  companyId?: string;
  templateId?: string;
  confirmedItemIds?: readonly string[] | ReadonlySet<string>;
  role?: 'admin' | 'member';
}

export interface BuildOrderFromPrefillResult {
  ok: boolean;
  blockedReason: string;
  blockCode: PrefillBlockCode;
  existingOrderId: string | null;
  order: Quote | null;
  companyName: string;
  templateName: string;
  currency: string;
  confirmedCount: number;
  quoteOnlyCount: number;
  quotationTotals: PrefillTotalsSummary | null;
  proformaTotals: PrefillTotalsSummary | null;
  quotationIssues: QuoteIssue[];
  proformaIssues: QuoteIssue[];
  documentIssues: PrefillDocumentIssue[];
  missingItems: string[];
  unconfirmedFields: string[];
  priceConflicts: PrefillPriceConflict[];
  canFormalExport: boolean;
}

export function isSupportedPrefillCurrency(currency: string): boolean {
  const normalized = currency.trim().toUpperCase();
  return Boolean(normalized) && Object.hasOwn(currencyNames, normalized);
}

export function publishedBaseTemplate(workspaceData: Data): Template | undefined {
  return (
    workspaceData.templates.find(t => t.id === 'dongming' && t.status === 'published') ??
    workspaceData.templates.find(t => t.status === 'published')
  );
}

export function availablePrefillTemplates(
  workspaceData: Data,
  companyId: string,
  role: 'admin' | 'member' = 'admin',
): CompanyTemplate[] {
  const upgraded = upgradeCompanyWorkspace(workspaceData);
  const company = findCompany(upgraded, companyId);
  if (!company || company.disabled) return [];
  return companyTemplatesFor(upgraded, company.id).filter(
    t => !t.disabled && (role === 'admin' || t.id === company.defaultTemplateId),
  );
}

export function resolveExistingPrefillOrderId(
  workspaceData: Data,
  proposal: Pick<BotOrderPrefillProposal, 'reservedQuoteId' | 'appliedQuoteId'>,
): string | null {
  const applied = proposal.appliedQuoteId?.trim();
  if (applied) return applied;
  const reserved = proposal.reservedQuoteId?.trim();
  if (reserved && workspaceData.quotes.some(q => q.id === reserved && q.docType === 'order')) {
    return reserved;
  }
  return null;
}

export function scanPrefillDocumentIssues(order: Quote): PrefillDocumentIssue[] {
  return orderDocumentTypes(order).flatMap(view =>
    quoteIssues(documentView(order, view)).map(issue => ({view, issue})),
  );
}

export function prependPrefillOrder(workspaceData: Data, order: Quote): Data {
  if (workspaceData.quotes.some(q => q.id === order.id)) {
    return workspaceData;
  }
  return {
    ...workspaceData,
    quotes: [order, ...workspaceData.quotes],
  };
}

export function formatPrefillRemainingTtl(
  expiresAt: string | null | undefined,
  expired: boolean,
  nowMs = Date.now(),
): {label: string; isExpired: boolean; isUrgent: boolean} {
  if (expired) {
    return {label: '已过期', isExpired: true, isUrgent: true};
  }
  if (!expiresAt) {
    return {label: '24 小时内有效', isExpired: false, isUrgent: false};
  }
  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresMs)) {
    return {label: '24 小时内有效', isExpired: false, isUrgent: false};
  }
  const diffMs = expiresMs - nowMs;
  if (diffMs <= 0) {
    return {label: '已过期', isExpired: true, isUrgent: true};
  }
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const label = hours > 0 ? `剩余 ${hours} 小时 ${minutes} 分` : `剩余 ${minutes} 分钟`;
  return {
    label,
    isExpired: false,
    isUrgent: totalMinutes <= 120,
  };
}

function summarizeTotals(
  calc: ReturnType<typeof totals>,
  currency: string,
  itemCount: number,
): PrefillTotalsSummary {
  return {
    currency,
    itemCount,
    subtotal: money(calc.subtotal, currency),
    discount: money(calc.discount, currency),
    fees: money(calc.fees, currency),
    freight: money(calc.freight, currency),
    insurance: money(calc.insurance, currency),
    total: money(calc.total, currency),
    invalid: calc.invalid,
  };
}

function blockedResult(
  blockCode: PrefillBlockCode,
  blockedReason: string,
  extra?: Partial<BuildOrderFromPrefillResult>,
): BuildOrderFromPrefillResult {
  return {
    ok: false,
    blockedReason,
    blockCode,
    existingOrderId: null,
    order: null,
    companyName: '',
    templateName: '',
    currency: '',
    confirmedCount: 0,
    quoteOnlyCount: 0,
    quotationTotals: null,
    proformaTotals: null,
    quotationIssues: [],
    proformaIssues: [],
    documentIssues: [],
    missingItems: [],
    unconfirmedFields: [],
    priceConflicts: [],
    canFormalExport: false,
    ...extra,
  };
}

function prefillProduct(item: BotOrderPrefillItem, previous?: Product): Product {
  const row = previous ?? orderProduct();
  return {
    ...row, name: item.name.trim() || row.name, model: item.skuOrModel.trim() || row.model,
    spec: item.spec.trim() || row.spec, quantity: item.quantity.trim() || row.quantity,
    unit: item.unit.trim() || previous?.unit || '', price: item.unitPrice.trim() || row.price, quoteOnly: false,
  };
}

function fillPrefillFields(order: Quote, payload: BotOrderPrefillPayload) {
  const doc = order.doc!;
  if (payload.buyerName) order.customer = payload.buyerName;
  if (payload.buyerContact) order.customerContact = payload.buyerContact;
  if (payload.buyerAddress) doc.buyerAddress = payload.buyerAddress;
  if (payload.currency) order.currency = payload.currency.trim().toUpperCase();
  if (payload.incoterm) doc.incoterm = payload.incoterm;
  if (payload.payment) doc.payment = payload.payment;
  if (payload.leadTime) doc.leadTime = payload.leadTime;
  const note = payload.notes.trim();
  if (note) doc.label = note.slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
}

export function updateOrderFromPrefill(existing: Quote, payload: BotOrderPrefillPayload) {
  const order = structuredClone(existing);
  fillPrefillFields(order, payload);
  const {products} = order.schemes[0];
  const remaining = new Set(products);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  for (const item of payload.items) {
    const rows = [...remaining];
    const byModel = item.skuOrModel ? rows.filter(p => same(p.model, item.skuOrModel)) : [];
    const matches = byModel.length ? byModel : rows.filter(p => same(p.name, item.name)
      && (!item.skuOrModel || !p.model) && (!p.spec || !item.spec || same(p.spec, item.spec)));
    const empty = rows.length === 1 && !rows[0].name && !rows[0].model && !rows[0].spec;
    const match = matches.length === 1 ? matches[0] : empty ? rows[0] : undefined;
    if (match) {
      remaining.delete(match);
      products[products.indexOf(match)] = prefillProduct(item, match);
    } else products.push(prefillProduct(item));
  }
  order.revision++;
  order.updated = new Date().toISOString();
  return order;
}

export function buildOrderFromPrefill({
  proposal,
  workspaceData,
  companyId,
  templateId,
  confirmedItemIds,
  role = 'admin',
}: BuildOrderFromPrefillInput): BuildOrderFromPrefillResult {
  const existingOrderId = resolveExistingPrefillOrderId(workspaceData, proposal);
  if (existingOrderId) {
    return blockedResult(
      'already_applied',
      '该预填提案已生成订单，请直接打开已有订单，无需重复创建。',
      {existingOrderId},
    );
  }

  if (proposal.expired) {
    return blockedResult(
      'proposal_expired',
      '该单证预填提案已超过 24 小时有效期，请返回原单聊重新生成。',
    );
  }

  const readyState = proposal.state === 'completed' || proposal.state === 'needs_review';
  if (!readyState || !proposal.payload) {
    return blockedResult(
      'proposal_incomplete',
      proposal.terminalReason?.trim() || '单证预填尚未完成或结果不可用，暂时不能应用。',
    );
  }

  const payload = proposal.payload;
  const priceConflicts: PrefillPriceConflict[] = payload.items
    .filter(item => Boolean(item.priceConflict && item.priceConflict.trim()))
    .map(item => ({
      itemId: item.id,
      name: item.name.trim() || item.skuOrModel.trim() || '未命名商品',
      detail: item.priceConflict!.trim(),
    }));

  if (payload.currencyConflict && payload.currencyConflict.trim()) {
    return blockedResult(
      'currency_conflict',
      `检测到币种冲突（${payload.currencyConflict.trim()}），无法直接生成订单，请回到原单聊核对唯一币种后重新预填。`,
      {priceConflicts},
    );
  }

  const currency = payload.currency.trim().toUpperCase();
  if (!isSupportedPrefillCurrency(currency)) {
    return blockedResult(
      'unsupported_currency',
      currency
        ? `提取到的币种「${currency}」暂不支持，请确认使用系统支持的结算币种（如 USD、EUR、GBP、CNY、JPY、VND 等）。`
        : '未能从对话中确认明确币种，请补充核对后重新预填。',
      {currency, priceConflicts},
    );
  }

  if (payload.items.length === 0 && !payload.action) {
    return blockedResult('no_items', '该预填提案没有可导入的商品明细，无法创建订单。', {
      currency,
    });
  }

  const upgraded = upgradeCompanyWorkspace(workspaceData);
  const targetCompanyId = (companyId ?? proposal.companyId).trim();
  const companyProfile = findCompany(upgraded, targetCompanyId);
  if (!companyProfile || companyProfile.disabled) {
    return blockedResult(
      'company_unavailable',
      '所选公司资料不存在或已停用，无法按该公司创建订单。',
      {currency, priceConflicts},
    );
  }

  const baseTemplate = publishedBaseTemplate(upgraded);
  if (!baseTemplate) {
    return blockedResult(
      'template_unavailable',
      '工作区缺少已发布的基础单据模板，请联系管理员检查模板配置。',
      {companyName: companyProfile.name, currency, priceConflicts},
    );
  }

  const companyTemplates = companyTemplatesFor(upgraded, companyProfile.id);
  const chosenTemplate = templateId !== undefined
    ? companyTemplates.find(t => t.id === templateId)
    : companyTemplates.find(t => t.id === companyProfile.defaultTemplateId && !t.disabled)
      ?? (role === 'admin' ? companyTemplates.find(t => !t.disabled) : undefined);

  if (!chosenTemplate) {
    return blockedResult(
      'template_unavailable',
      '所选模板不存在或不属于该公司，请选择本公司可用模板。',
      {companyName: companyProfile.name, currency, priceConflicts},
    );
  }

  if (chosenTemplate.disabled) {
    return blockedResult(
      'template_unavailable',
      `模板「${chosenTemplate.name}」已停用，请改选本公司其他可用模板。`,
      {companyName: companyProfile.name, currency, priceConflicts},
    );
  }

  if (role !== 'admin' && chosenTemplate.id !== companyProfile.defaultTemplateId) {
    return blockedResult(
      'template_unavailable',
      '成员新建订单须使用本公司默认模板，请切换回默认模板后再应用。',
      {companyName: companyProfile.name, currency, priceConflicts},
    );
  }

  const customer = proposal.customerId
    ? (upgraded.customers ?? []).find(c => c.id === proposal.customerId)
    : undefined;
  if (customer?.disabled) {
    return blockedResult(
      'customer_unavailable',
      `客户「${customer.name}」已停用，无法直接创建订单，请先在客户库恢复后再试。`,
      {
        companyName: companyProfile.name,
        templateName: chosenTemplate.name,
        currency,
        priceConflicts,
      },
    );
  }

  let order = createOrder(baseTemplate, upgraded, companyProfile.id, chosenTemplate.id);
  order.id = proposal.reservedQuoteId;

  if (customer) {
    order = pickIntoOrder(order, customer, {keepCurrency: true}).order;
  } else if (proposal.customerName.trim()) {
    order.customer = proposal.customerName.trim();
  }

  fillPrefillFields(order, payload);
  const confirmedSet = confirmedItemIds && new Set(confirmedItemIds);
  const products = payload.items.map(item => ({
    ...prefillProduct(item), quoteOnly: confirmedSet ? !confirmedSet.has(item.id) : false,
  }));
  const scheme0 = order.schemes[0];
  if (products.length) scheme0.products = products;
  else scheme0.products[0].quoteOnly = false;

  const unconfirmedFields: string[] = [];

  const rawFreight = payload.freight.trim();
  if (!rawFreight) {
    scheme0.freight = '';
    unconfirmedFields.push('运费未提及，暂留空待确认');
  } else if (validDecimal(rawFreight)) {
    scheme0.freight = rawFreight;
  } else {
    scheme0.freight = '';
    unconfirmedFields.push(`运费（${rawFreight}）非标准金额，暂留空待人工核算`);
  }

  const rawDiscount = payload.discount.trim();
  if (!rawDiscount) {
    scheme0.discount = '';
    unconfirmedFields.push('折扣未提及，暂留空待确认');
  } else if (validDecimal(rawDiscount)) {
    scheme0.discount = rawDiscount;
  } else {
    scheme0.discount = '';
    unconfirmedFields.push(`折扣（${rawDiscount}）非标准金额，暂留空待人工核算`);
  }

  if (!payload.incoterm) unconfirmedFields.push('贸易术语未在对话明确，当前沿用模板默认设置');
  if (!payload.payment) unconfirmedFields.push('付款方式未在对话明确，当前沿用模板默认设置');
  if (!payload.leadTime) unconfirmedFields.push('交期未在对话明确，当前沿用模板默认设置');

  if (products.some(p => !p.unit)) {
    unconfirmedFields.push('部分商品未明确单位，暂留空待补充');
  }

  const confirmedCount = products.filter(p => !p.quoteOnly).length;
  const quoteOnlyCount = products.length - confirmedCount;

  const quotationView = documentView(order, 'quotation');
  const quotationCalc = totals(quotationView.schemes[0], order.currency);
  const quotationIssues = quoteIssues(quotationView);

  const proformaView = documentView(order, 'proforma');
  const hasProformaProducts = proformaView.schemes[0].products.length > 0;
  const proformaCalc = hasProformaProducts ? totals(proformaView.schemes[0], order.currency) : null;
  const proformaIssues = hasProformaProducts ? quoteIssues(proformaView) : [];

  const documentIssues = scanPrefillDocumentIssues(order);

  const missingSet = new Set<string>();
  for (const raw of payload.missingInfo) {
    const clean = raw.trim();
    if (clean) missingSet.add(clean);
  }
  const missingItems = [...missingSet];

  const canFormalExport =
    documentIssues.length === 0 &&
    !quotationCalc.invalid &&
    !(proformaCalc?.invalid ?? false) &&
    missingItems.length === 0 &&
    priceConflicts.length === 0;

  return {
    ok: true,
    blockedReason: '',
    blockCode: '',
    existingOrderId: null,
    order,
    companyName: companyProfile.name,
    templateName: chosenTemplate.name,
    currency: order.currency,
    confirmedCount,
    quoteOnlyCount,
    quotationTotals: summarizeTotals(quotationCalc, order.currency, quotationView.schemes[0].products.length),
    proformaTotals: proformaCalc
      ? summarizeTotals(proformaCalc, order.currency, proformaView.schemes[0].products.length)
      : null,
    quotationIssues,
    proformaIssues,
    documentIssues,
    missingItems,
    unconfirmedFields,
    priceConflicts,
    canFormalExport,
  };
}
