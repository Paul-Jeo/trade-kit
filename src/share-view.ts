import Decimal from 'decimal.js';
import {digits, docTypeNames, lineAmount, money, quoteIssues, totals, validDecimal, type DocType, type Quote, type QuoteIssue} from './domain.ts';
import {documentView} from './documents.ts';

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

export type PublicOrderShare = {
  docType: DocType;
  docTitle: string;
  docTitleEn: string;
  number: string;
  date: string;
  validUntil: string;
  currency: string;
  incoterm: string;
  payment: string;
  leadTime: string;
  showQuantity: boolean;
  showUnitPrice: boolean;
  showAmount: boolean;
  hideTotal: boolean;
  seller: {
    name: string;
    nameEn: string;
    address: string;
    addressEn: string;
    contact: string;
    phone: string;
    email: string;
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
  createdAt: string;
};

const EN_TITLES: Record<DocType, string> = {
  quotation: 'QUOTATION',
  proforma: 'PROFORMA INVOICE',
  contract: 'SALES CONTRACT',
  commercial: 'COMMERCIAL INVOICE',
  packing: 'PACKING LIST',
};

/**
 * Reuse the exact formal document issue checker before publishing an external share link.
 */
export function publicShareIssues(q: Quote, docType: DocType = 'quotation'): QuoteIssue[] {
  return quoteIssues(documentView(q, docType));
}

/**
 * Build a strictly sanitized public snapshot for external customer viewing.
 * - Physically strips internal labels (`doc.label`), customer notes, CRM history, and cost/margin data.
 * - Strictly honors template column visibility (including hiding `model`, `spec`, `quantity`, `unit`, `price`, `amount`).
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
  const terms = (view.sharedTerms ?? []).map(t => t.text.trim()).filter(Boolean);
  const omitTradeSummary = docType === 'quotation' && terms.length > 0;

  const lines: PublicOrderLine[] = scheme.products.map((p, idx) => {
    const amt = showAmount ? lineAmount(p, cur) : null;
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
      ...(showUnitPrice ? {unitPrice: p.price.trim()} : {}),
      ...(showAmount ? {amount: amt !== null ? money(amt, cur) : '—'} : {}),
    };
  });

  const fees: {name: string; amount: string}[] = [];
  if (!hideTotal) {
    const places = digits(cur);
    for (const f of scheme.fees) {
      if (!f.name.trim() && !f.amount.trim()) continue;
      const rounded = validDecimal(f.amount)
        ? new Decimal(f.amount || '0').toDecimalPlaces(places, Decimal.ROUND_HALF_UP)
        : null;
      fees.push({
        name: f.name.trim() || 'Additional Fee',
        amount: rounded !== null ? money(rounded, cur) : f.amount.trim(),
      });
    }
    if (computed.freight.gt(0)) {
      fees.push({name: 'Freight', amount: money(computed.freight, cur)});
    }
    if (computed.insurance.gt(0)) {
      fees.push({name: 'Insurance', amount: money(computed.insurance, cur)});
    }
    if (computed.discount.gt(0)) {
      fees.push({name: 'Discount', amount: `-${money(computed.discount, cur)}`});
    }
  }

  return {
    docType,
    docTitle: view.doc?.title || docTypeNames[docType],
    docTitleEn: EN_TITLES[docType],
    number: view.number || '',
    date: view.date || '',
    validUntil: view.doc?.validUntil || '',
    currency: cur,
    incoterm: omitTradeSummary ? '' : (view.doc?.incoterm || ''),
    payment: omitTradeSummary ? '' : (view.doc?.payment || ''),
    leadTime: omitTradeSummary ? '' : (view.doc?.leadTime || ''),
    showQuantity,
    showUnitPrice,
    showAmount,
    hideTotal,
    seller: {
      name: view.company.name || '',
      nameEn: view.company.nameEn || '',
      address: view.company.address || '',
      addressEn: view.company.addressEn || '',
      contact: view.company.contact || '',
      phone: view.company.phone || '',
      email: view.company.email || '',
    },
    buyer: {
      name: view.customer || '',
      address: view.doc?.buyerAddress || '',
      contact: view.customerContact || '',
      phone: view.phone || '',
    },
    lines,
    fees,
    discount: hideTotal || !computed.discount.gt(0) ? '' : money(computed.discount, cur),
    ...(hideTotal
      ? {}
      : {total: !computed.invalid && computed.total.isFinite() ? `${cur} ${money(computed.total, cur)}` : '—'}),
    terms,
    createdAt: new Date().toISOString(),
  };
}
