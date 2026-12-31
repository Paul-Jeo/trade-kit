import {currencySymbol, docTypeNames, lineAmount, money, quoteIssues, totals, validDecimal, type BankInfo, type DocType, type Quote, type QuoteIssue, type TemplateDensity} from './domain.ts';
import {customTemplateFor} from './company-templates.ts';
import {documentTemplate, documentView} from './documents.ts';
import {rasterImage} from './template-validation.ts';

export type PublicOrderLine = {
  index: number;
  name: string;
  model?: string;
  spec?: string;
  quantity?: string;
  unit?: string;
  unitPrice?: string;
  amount?: string;
};

export type PublicShareLayout = 'linear' | 'sidebar' | 'bold-header' | 'catalog' | 'bordered' | 'standard';

export type PublicShareTheme = {
  layout: PublicShareLayout;
  accent: string;
  density: TemplateDensity;
  fontSize: 'compact' | 'standard' | 'large';
  showLogo: boolean;
  showSeal: boolean;
  showBank: boolean;
  showDeclaration: boolean;
  highlightWarningTerms: boolean;
};

export type PublicOrderShare = {
  docType: DocType;
  docTitle: string;
  docTitleEn: string;
  number: string;
  date: string;
  validUntil: string;
  currency: string;
  currencySymbol?: string;
  incoterm: string;
  payment: string;
  leadTime: string;
  showQuantity: boolean;
  showUnitPrice: boolean;
  showAmount: boolean;
  hideTotal: boolean;
  theme?: PublicShareTheme;
  logo?: string;
  declaration?: string;
  bank?: BankInfo;
  seller: {
    name: string;
    nameEn: string;
    address: string;
    addressEn: string;
    contact: string;
    phone: string;
    email: string;
    whatsapp?: string;
  };
  buyer: {
    name: string;
    address: string;
    contact: string;
    phone: string;
  };
  lines: PublicOrderLine[];
  fees: {name: string; amount: string}[];
  discount: string;
  total?: string;
  terms: string[];
  termImportant?: boolean[];
  createdAt: string;
};

const EN_TITLES: Record<DocType, string> = {
  quotation: 'QUOTATION',
  proforma: 'PROFORMA INVOICE',
  contract: 'SALES CONTRACT',
  commercial: 'COMMERCIAL INVOICE',
  packing: 'PACKING LIST',
};

const BUILTIN_TO_SHARE_LAYOUT: Record<string, PublicShareLayout> = {
  'modern-linear': 'linear',
  'modern-sidebar': 'sidebar',
  'modern-bold-header': 'bold-header',
  'modern-catalog': 'catalog',
  'modern-bordered': 'bordered',
};

const IMPORTANT_TERM_RE = /^\s*(?:!|【重要】|\[IMPORTANT\])\s*/i;

/**
 * Reuse the exact formal document issue checker before publishing an external share link.
 */
export function publicShareIssues(q: Quote, docType: DocType = 'quotation'): QuoteIssue[] {
  return quoteIssues(documentView(q, docType));
}

function resolvePublicShareTheme(q: Quote, docType: DocType): {theme: PublicShareTheme; logo?: string} {
  const template = documentTemplate(q, docType);
  const custom = customTemplateFor(template, docType);
  const cfg = template?.themeConfig;
  const layout: PublicShareLayout =
    (custom?.builtinId && BUILTIN_TO_SHARE_LAYOUT[custom.builtinId]) || 'standard';
  const rawAccent = cfg?.accent ?? template?.accent ?? q.template.accent ?? '#194D85';
  const accent = /^#[0-9a-f]{6}$/i.test(rawAccent) ? rawAccent : '#194D85';
  const showLogo = cfg?.showLogo !== false;
  const showSeal = cfg?.showSeal !== false;
  const defaultShowBank = (docType === 'proforma' || docType === 'commercial') ||
    (docType === 'quotation' && Boolean(custom?.showBankOnQuotation));
  const showBank = (cfg?.showBank !== undefined ? cfg.showBank : defaultShowBank) && docType !== 'packing';
  const showDeclaration = cfg?.showDeclaration !== false;
  const highlightWarningTerms = cfg?.highlightWarningTerms !== false;
  const rawLogo = template?.logo || q.template.logo || '';
  const logo = showLogo && rasterImage.test(rawLogo) ? rawLogo : undefined;
  return {
    theme: {
      layout,
      accent,
      density: cfg?.density ?? 'standard',
      fontSize: cfg?.fontSize ?? template?.layoutOptions?.fontSize ?? 'standard',
      showLogo,
      showSeal,
      showBank,
      showDeclaration,
      highlightWarningTerms,
    },
    logo,
  };
}

/**
 * Build a strictly sanitized public snapshot for external customer viewing.
 * - Physically strips internal labels (`doc.label`), customer notes, CRM history, and cost/margin data.
 * - Strictly honors template column visibility (including hiding `model`, `spec`, `quantity`, `unit`, `price`, `amount`).
 * - Syncs selected modern layout & safe `themeConfig` flags while keeping strict redaction boundaries.
 * - Reconciles `total` with line amounts + rounded fees + freight + insurance - discount using `totals()`.
 */
export function buildPublicOrderShare(q: Quote, docType: DocType = 'quotation'): PublicOrderShare {
  const view = documentView(q, docType);
  const scheme = view.schemes[0];
  const cur = view.currency || 'USD';
  const computed = totals(scheme, cur);
  const cols = scheme.productColumns;
  const hasCol = (key: string) => !cols || cols.some(c => c.key === key);
  const showModel = hasCol('model');
  const showSpec = hasCol('spec');
  const showQuantity = hasCol('quantity');
  const showUnit = hasCol('unit');
  const showUnitPrice = hasCol('price');
  const showAmount = hasCol('amount');
  const hideTotal = Boolean(scheme.hideTotal);
  const {theme, logo} = resolvePublicShareTheme(q, docType);

  const parsedTerms = (view.sharedTerms ?? [])
    .map(t => t.text.trim())
    .filter(Boolean)
    .map(raw => ({
      text: raw.replace(IMPORTANT_TERM_RE, '').trim(),
      important: theme.highlightWarningTerms && IMPORTANT_TERM_RE.test(raw),
    }))
    .filter(entry => entry.text.length > 0);
  const terms = parsedTerms.map(entry => entry.text);
  const termImportant = parsedTerms.map(entry => entry.important);
  const omitTradeSummary = docType === 'quotation' && terms.length > 0;

  const lines: PublicOrderLine[] = scheme.products.map((p, idx) => {
    const model = p.model.trim();
    const spec = p.spec.trim();
    const quantity = p.quantity.trim();
    const unit = p.unit.trim();
    return {
      index: idx + 1,
      name: p.name.trim(),
      ...(showModel && model ? {model} : {}),
      ...(showSpec && spec ? {spec} : {}),
      ...(showQuantity ? {quantity} : {}),
      ...(showUnit ? {unit} : {}),
      ...(showUnitPrice ? {unitPrice: validDecimal(p.price) ? money(p.price, cur) : p.price.trim()} : {}),
      ...(showAmount ? {amount: money(lineAmount(p, cur), cur)} : {}),
    };
  });

  const fees: {name: string; amount: string}[] = [];
  const discount = !hideTotal && computed.discount.gt(0) ? money(computed.discount, cur) : '';
  if (!hideTotal) {
    for (const f of scheme.fees) {
      if (!f.name.trim() && !f.amount.trim()) continue;
      fees.push({
        name: f.name.trim() || 'Additional Fee',
        amount: validDecimal(f.amount) ? money(f.amount, cur) : f.amount.trim(),
      });
    }
    if (computed.freight.gt(0)) {
      fees.push({name: 'Freight', amount: money(computed.freight, cur)});
    }
    if (computed.insurance.gt(0)) {
      fees.push({name: 'Insurance', amount: money(computed.insurance, cur)});
    }
    if (discount) fees.push({name: 'Discount', amount: `-${discount}`});
  }

  const rawBank = view.doc?.bank;
  const hasBank = Boolean(rawBank && Object.values(rawBank).some(v => typeof v === 'string' && v.trim() !== ''));
  const bank: BankInfo | undefined = theme.showBank && hasBank && rawBank
    ? {
      beneficiary: rawBank.beneficiary || '',
      account: rawBank.account || '',
      bank: rawBank.bank || '',
      swift: rawBank.swift || '',
      bankAddress: rawBank.bankAddress || '',
      ...(rawBank.beneficiaryAddress ? {beneficiaryAddress: rawBank.beneficiaryAddress} : {}),
    }
    : undefined;
  const declaration = theme.showDeclaration && view.doc?.declaration?.trim()
    ? view.doc.declaration.trim()
    : undefined;

  return {
    docType,
    docTitle: view.doc?.title || docTypeNames[docType],
    docTitleEn: EN_TITLES[docType],
    number: view.number || '',
    date: view.date || '',
    validUntil: view.doc?.validUntil || '',
    currency: cur,
    currencySymbol: currencySymbol(cur),
    incoterm: omitTradeSummary ? '' : (view.doc?.incoterm || ''),
    payment: omitTradeSummary ? '' : (view.doc?.payment || ''),
    leadTime: omitTradeSummary ? '' : (view.doc?.leadTime || ''),
    showQuantity,
    showUnitPrice,
    showAmount,
    hideTotal,
    theme,
    ...(logo ? {logo} : {}),
    ...(declaration ? {declaration} : {}),
    ...(bank ? {bank} : {}),
    seller: {
      name: view.company.name || '',
      nameEn: view.company.nameEn || '',
      address: view.company.address || '',
      addressEn: view.company.addressEn || '',
      contact: view.company.contact || '',
      phone: view.company.phone || '',
      email: view.company.email || '',
      ...(view.company.whatsapp?.trim() ? {whatsapp: view.company.whatsapp.trim()} : {}),
    },
    buyer: {
      name: view.customer || '',
      address: view.doc?.buyerAddress || '',
      contact: view.customerContact || '',
      phone: view.phone || '',
    },
    lines,
    fees,
    discount,
    ...(hideTotal
      ? {}
      : {total: !computed.invalid && computed.total.isFinite() ? `${cur} ${money(computed.total, cur)}` : '—'}),
    terms,
    ...(termImportant.some(Boolean) ? {termImportant} : {}),
    createdAt: new Date().toISOString(),
  };
}
