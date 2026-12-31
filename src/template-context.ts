import Decimal from 'decimal.js';
import {currencyInfo, digits, fieldDisplayValue, formatQuantity, lineAmount, money, prepaymentBalance, totals, validDecimal, type Company, type CompanyTemplate, type DocType, type Language, type Quote, type TradeDocument} from './domain.ts';
import {emptyBank, packingSummary} from './documents.ts';
import {buildContractClauses} from './template-contract-clauses.ts';
import {rasterImage} from './template-validation.ts';

const captions: Record<string, [string, string, string, string, string, string]> = {
  quotation: ['报价单','QUOTATION','BÁO GIÁ','COTIZACIÓN','ANGEBOT','DEVIS'],
  proforma: ['形式发票','PROFORMA INVOICE','HÓA ĐƠN CHIẾU LỆ','FACTURA PROFORMA','PROFORMARECHNUNG','FACTURE PRO FORMA'],
  contract: ['销售合同','SALES CONTRACT','HỢP ĐỒNG MUA BÁN','CONTRATO DE COMPRAVENTA','KAUFVERTRAG','CONTRAT DE VENTE'],
  commercial: ['商业发票','COMMERCIAL INVOICE','HÓA ĐƠN THƯƠNG MẠI','FACTURA COMERCIAL','HANDELSRECHNUNG','FACTURE COMMERCIALE'],
  packing: ['装箱单','PACKING LIST','PHIẾU ĐÓNG GÓI','LISTA DE EMPAQUE','PACKLISTE','LISTE DE COLISAGE'],
  seller: ['卖方','SELLER','BÊN BÁN','VENDEDOR','VERKÄUFER','VENDEUR'],
  buyer: ['买方','BUYER','BÊN MUA','COMPRADOR','KÄUFER','ACHETEUR'],
  to: ['致','TO','KÍNH GỬI','PARA','AN','À'],
  shipper: ['发货人','SHIPPER','NGƯỜI GỬI HÀNG','EXPEDIDOR','VERSENDER','EXPÉDITEUR'],
  consignee: ['收货人','CONSIGNEE','NGƯỜI NHẬN HÀNG','DESTINATARIO','EMPFÄNGER','DESTINATAIRE'],
  notify: ['通知人','NOTIFY PARTY','BÊN ĐƯỢC THÔNG BÁO','PARTE A NOTIFICAR','BENACHRICHTIGTE PARTEI','PARTIE À NOTIFIER'],
  date: ['日期','DATE','NGÀY','FECHA','DATUM','DATE'],
  number: ['编号','NO.','SỐ','N.º','NR.','N°'],
  place: ['签订地点','PLACE OF SIGNING','ĐỊA ĐIỂM KÝ','LUGAR DE FIRMA','ORT DER UNTERZEICHNUNG','LIEU DE SIGNATURE'],
  prepayment: ['预付 / 余款','ADVANCE / BALANCE','TẠM ỨNG / CÒN LẠI','ANTICIPO / SALDO','ANZAHLUNG / REST','ACOMPTE / SOLDE'],
  inspectionDays: ['验收工作日','INSPECTION DAYS','NGÀY NGHIỆM THU','DÍAS DE INSPECCIÓN','PRÜFTAGE','JOURS D’INSPECTION'],
  contact: ['联系人','Contact','Liên hệ','Contacto','Kontakt','Contact'],
  phone: ['电话','Tel.','Điện thoại','Tel.','Tel.','Tél.'],
  mobile: ['手机','Mobile','Di động','Móvil','Mobil','Mobile'],
  whatsapp: ['WhatsApp','WhatsApp','WhatsApp','WhatsApp','WhatsApp','WhatsApp'],
  zalo: ['Zalo','Zalo','Zalo','Zalo','Zalo','Zalo'],
  partner: ['当地联系方','LOCAL PARTNER','ĐỐI TÁC ĐỊA PHƯƠNG','SOCIO LOCAL','LOKALER PARTNER','PARTENAIRE LOCAL'],
  email: ['邮箱','Email','Email','Correo','E-Mail','Courriel'],
  buyerEmail: ['买方邮箱','Email','Email','Correo','E-Mail','Courriel'],
  registration: ['税号 / 注册号','TAX / REG. NO.','MÃ SỐ THUẾ','NIF / REGISTRO','STEUER-NR.','N° FISCAL'],
  incoterm: ['价格条款','PRICE TERM','ĐIỀU KIỆN GIÁ','INCOTERM','INCOTERM','INCOTERM'],
  currency: ['币种','CURRENCY','TIỀN TỆ','MONEDA','WÄHRUNG','DEVISE'],
  payment: ['付款方式','PAYMENT TERM','THANH TOÁN','PAGO','ZAHLUNG','PAIEMENT'],
  paymentMethods: ['付款渠道','Payment methods','Phương thức thanh toán','Métodos de pago','Zahlungsarten','Modes de paiement'],
  declaration: ['交易声明','DECLARATION','TUYÊN BỐ','DECLARACIÓN','ERKLÄRUNG','DÉCLARATION'],
  index: ['序号','NO.','STT','N.º','POS.','N°'],
  name: ['品名','DESCRIPTION','TÊN HÀNG','DESCRIPCIÓN','BEZEICHNUNG','DÉSIGNATION'],
  model: ['型号','MODEL','MẪU','MODELO','MODELL','MODÈLE'],
  spec: ['规格','SPECIFICATION','QUY CÁCH','ESPECIFICACIÓN','SPEZIFIKATION','SPÉCIFICATION'],
  hsCode: ['海关编码','HS CODE','MÃ HS','CÓDIGO SA','HS-CODE','CODE SH'],
  quantity: ['数量','QTY','SỐ LƯỢNG','CANT.','MENGE','QTÉ'],
  unit: ['单位','UNIT','ĐƠN VỊ','UNIDAD','EINHEIT','UNITÉ'],
  price: ['单价','UNIT PRICE','ĐƠN GIÁ','PRECIO UNITARIO','STÜCKPREIS','PRIX UNITAIRE'],
  amount: ['金额','AMOUNT','THÀNH TIỀN','IMPORTE','BETRAG','MONTANT'],
  subtotal: ['货值小计','GOODS SUBTOTAL','TẠM TÍNH','SUBTOTAL','ZWISCHENSUMME','SOUS-TOTAL'],
  discount: ['折扣','DISCOUNT','CHIẾT KHẤU','DESCUENTO','RABATT','REMISE'],
  fees: ['附加费用','OTHER CHARGES','PHÍ KHÁC','OTROS CARGOS','SONSTIGE KOSTEN','AUTRES FRAIS'],
  total: ['合计','TOTAL','TỔNG CỘNG','TOTAL','GESAMT','TOTAL'],
  amountInWords: ['大写金额','IN WORDS','BẰNG CHỮ','EN LETRAS','IN WORTEN','EN LETTRES'],
  loadingPlace: ['起运港','PORT OF LOADING','CẢNG XẾP HÀNG','PUERTO DE CARGA','LADEHAFEN','PORT DE CHARGEMENT'],
  destination: ['目的港','DESTINATION','NƠI ĐẾN','DESTINO','BESTIMMUNGSORT','DESTINATION'],
  transport: ['运输方式','TRANSPORT','PHƯƠNG THỨC VẬN CHUYỂN','TRANSPORTE','TRANSPORTART','TRANSPORT'],
  vehicle: ['车牌／船名航次','VEHICLE / VESSEL & VOYAGE','XE / TÀU VÀ CHUYẾN','VEHÍCULO / BUQUE Y VIAJE','FAHRZEUG / SCHIFF UND REISE','VÉHICULE / NAVIRE ET VOYAGE'],
  shipDate: ['发货日期','SHIPMENT DATE','NGÀY GỬI HÀNG','FECHA DE ENVÍO','VERSANDDATUM','DATE D’EXPÉDITION'],
  marks: ['唛头','SHIPPING MARKS','KÝ MÃ HIỆU','MARCAS DE ENVÍO','VERSANDMARKIERUNG','MARQUES D’EXPÉDITION'],
  piNumber: ['形式发票号','PI NO.','SỐ PI','N.º PI','PI-NR.','N° PI'],
  contractNumber: ['合同号','CONTRACT NO.','SỐ HỢP ĐỒNG','N.º DE CONTRATO','VERTRAGSNR.','N° DE CONTRAT'],
  ciNumber: ['商业发票号','CI NO.','SỐ CI','N.º CI','CI-NR.','N° CI'],
  leadTime: ['交货期','LEAD TIME','THỜI GIAN GIAO','PLAZO DE ENTREGA','LIEFERZEIT','DÉLAI DE LIVRAISON'],
  productionTime: ['生产周期','Production time','Thời gian sản xuất','Tiempo de producción','Produktionszeit','Délai de production'],
  packaging: ['包装','PACKING','ĐÓNG GÓI','EMBALAJE','VERPACKUNG','EMBALLAGE'],
  perCarton: ['每箱数量','PCS/CTN','SL/THÙNG','UDS/CAJA','STK/KARTON','PCS/CARTON'],
  cartonSize: ['纸箱尺寸','CARTON SIZE','KÍCH THƯỚC THÙNG','MEDIDA CAJA','KARTONGRÖSSE','DIMENSIONS'],
  cartons: ['箱数','CARTONS','SỐ THÙNG','CAJAS','KARTONS','CARTONS'],
  netWeight: ['净重（kg）','NET WT (kg)','TỊNH (kg)','PESO NETO (kg)','NETTO (kg)','POIDS NET (kg)'],
  grossWeight: ['毛重（kg）','GROSS WT (kg)','CẢ BÌ (kg)','PESO BRUTO (kg)','BRUTTO (kg)','POIDS BRUT (kg)'],
  volume: ['体积（m³）','VOL (m³)','THỂ TÍCH (m³)','VOL (m³)','VOL (m³)','VOL (m³)'],
  freight: ['运费','FREIGHT','CƯỚC','FLETE','FRACHT','FRET'],
  insurance: ['保险费','INSURANCE','BẢO HIỂM','SEGURO','VERSICHERUNG','ASSURANCE'],
  validUntil: ['有效期','VALID UNTIL','HIỆU LỰC ĐẾN','VÁLIDO HASTA','GÜLTIG BIS','VALABLE JUSQU’AU'],
  origin: ['原产地','ORIGIN','XUẤT XỨ','ORIGEN','URSPRUNG','ORIGINE'],
  terms: ['交易条款','TERMS AND CONDITIONS','ĐIỀU KHOẢN','CONDICIONES','BEDINGUNGEN','CONDITIONS'],
  bank: ['收款银行信息','BANK DETAILS','THÔNG TIN NGÂN HÀNG','DATOS BANCARIOS','BANKVERBINDUNG','COORDONNÉES BANCAIRES'],
  beneficiary: ['收款人','BENEFICIARY','NGƯỜI THỤ HƯỞNG','BENEFICIARIO','BEGÜNSTIGTER','BÉNÉFICIAIRE'],
  account: ['银行账号','ACCOUNT NO.','SỐ TÀI KHOẢN','N.º DE CUENTA','KONTONUMMER','N° DE COMPTE'],
  bankName: ['开户银行','BANK NAME','TÊN NGÂN HÀNG','BANCO','BANK','BANQUE'],
  swift: ['SWIFT','SWIFT','SWIFT','SWIFT','SWIFT','SWIFT'],
  bankAddress: ['银行地址','BANK ADDRESS','ĐỊA CHỈ NGÂN HÀNG','DIRECCIÓN DEL BANCO','BANKADRESSE','ADRESSE DE LA BANQUE'],
  beneficiaryAddress: ['收款人地址','BENEFICIARY ADDRESS','ĐỊA CHỈ NGƯỜI THỤ HƯỞNG','DIRECCIÓN DEL BENEFICIARIO','ADRESSE DES BEGÜNSTIGTEN','ADRESSE DU BÉNÉFICIAIRE'],
  forSeller: ['卖方签章','For Seller','Đại diện bên bán','Por el vendedor','Für den Verkäufer','Pour le vendeur'],
  forBuyer: ['买方签章','For Buyer','Đại diện bên mua','Por el comprador','Für den Käufer','Pour l’acheteur'],
  authorized: ['授权签署','AUTHORIZED SIGNATURE','KÝ XÁC NHẬN','FIRMA AUTORIZADA','UNTERSCHRIFT','SIGNATURE AUTORISÉE'],
  trade: ['交易与交付','TRADE & DELIVERY','GIAO DỊCH VÀ GIAO HÀNG','VENTA Y ENTREGA','VERKAUF UND LIEFERUNG','VENTE ET LIVRAISON'],
  parameters: ['技术参数','TECHNICAL SPECIFICATIONS','THÔNG SỐ KỸ THUẬT','ESPECIFICACIONES TÉCNICAS','TECHNISCHE DATEN','CARACTÉRISTIQUES TECHNIQUES'],
};
const captionLanguages: Language[] = ['zh', 'en', 'vi', 'es', 'de', 'fr'];
const small = 'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(' ');
const tens = 'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ');
const scales = ['','THOUSAND','MILLION','BILLION','TRILLION','QUADRILLION','QUINTILLION','SEXTILLION','SEPTILLION','OCTILLION','NONILLION','DECILLION'];
function underThousand(n: number): string {
  if (n < 20) return small[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + small[n % 10] : '');
  return small[Math.floor(n / 100)] + ' HUNDRED' + (n % 100 ? ' AND ' + underThousand(n % 100) : '');
}
export function amountInWords(amount: string, currency: string) {
  const wordsName = currencyInfo(currency)?.wordsName ?? currency;
  const [whole, fraction] = amount.replace(/[-,]/g, '').split('.');
  const groups = whole.match(/\d{1,3}(?=(?:\d{3})*$)/g) ?? [];
  const words = groups.flatMap((group, i) => {
    const scale = groups.length - i - 1;
    return Number(group) ? [underThousand(Number(group)), scales[scale] ?? `TIMES TEN TO THE POWER ${scale * 3}`] : [];
  }).filter(Boolean).join(' ');
  return `SAY ${wordsName} ${amount.startsWith('-') ? 'MINUS ' : ''}${words || 'ZERO'}${Number(fraction) ? ' AND CENTS ' + underThousand(Number(fraction)) : ''} ONLY.`;
}
const dataImage = (value?: string) => value && rasterImage.test(value) ? value : '';
const labelPairs = (language: Language, template: CompanyTemplate) => Object.fromEntries(Object.entries(captions).map(([key, words]) => {
  const translated = (language !== 'zh' ? template.labels[words[0]]?.[language]?.text : undefined) || words[captionLanguages.indexOf(language)];
  const primary = language === 'zh' && template.customTemplate?.bilingualLabels ? words[1] : translated;
  return [key, template.customTemplate?.bilingualLabels && primary !== words[0] ? primary + ' / ' + words[0] : primary];
}));

const columnCaptionKey: Record<string, string> = {
  index: 'index', name: 'name', model: 'model', spec: 'spec', hs: 'hsCode', quantity: 'quantity',
  price: 'price', amount: 'amount', pack: 'packaging', perCarton: 'perCarton', size: 'cartonSize',
  cartons: 'cartons', volume: 'volume', grossWeight: 'grossWeight', netWeight: 'netWeight',
};
const originEnglish: Record<string, string> = {
  '中国': 'China', 'Trung Quốc': 'China', '越南': 'Vietnam', 'Việt Nam': 'Vietnam',
};
const originLocalTemplate: Record<Language, (origin: string) => string> = {
  zh: origin => `兹证明上述货物原产于${origin}，发票内容真实无误。`,
  en: origin => `We hereby certify that the goods described above originate in ${origin} and that this invoice is true and correct.`,
  vi: origin => `Chúng tôi xác nhận hàng hóa nêu trên có xuất xứ từ ${origin} và nội dung hóa đơn là đúng sự thật.`,
  es: origin => `Certificamos que la mercancía arriba descrita es originaria de ${origin} y que esta factura es veraz y correcta.`,
  de: origin => `Wir bestätigen, dass die oben beschriebenen Waren ihren Ursprung in ${origin} haben und diese Rechnung wahr und richtig ist.`,
  fr: origin => `Nous certifions que les marchandises décrites ci-dessus sont originaires de ${origin} et que la présente facture est sincère et exacte.`,
};
function formatOriginStatement(origin: string | undefined, language: Language): string {
  const clean = origin?.trim();
  if (!clean) return '';
  const enOrigin = originEnglish[clean] ?? clean;
  const english = originLocalTemplate.en(enOrigin);
  if (language === 'en') return english;
  return `${originLocalTemplate[language](clean)}\n${english}`;
}
function formatCartonSize(packing?: {length?: string; width?: string; height?: string}): string {
  if (!packing) return '';
  const dims = [packing.length, packing.width, packing.height].map(v => v?.trim() ?? '');
  return dims.every(Boolean) ? dims.join('×') : '';
}

export type CustomTemplateRenderInput = Quote & {
  seal?: string;
  _language?: Language;
  _companyZh?: Company;
  _contractZh?: TradeDocument;
};

export function buildCustomTemplateContext(input: CustomTemplateRenderInput, view: DocType, template: CompanyTemplate) {
  const d = input.doc!;
  const language = input._language ?? 'zh';
  const zh = input._companyZh ?? input.company;
  const theme = template.themeConfig;
  const showLogo = theme?.showLogo !== false;
  const showSeal = theme?.showSeal !== false;
  const showDeclaration = theme?.showDeclaration !== false;
  const highlightWarningTerms = theme?.highlightWarningTerms !== false;
  const accentColor = theme?.accent && /^#[0-9a-f]{6}$/i.test(theme.accent)
    ? theme.accent
    : (/^#[0-9a-f]{6}$/i.test(template.accent) ? template.accent : '#194D85');
  const labels = labelPairs(language, template);
  const s = input.schemes[0];
  const calculated = totals(s, input.currency);
  const formatted = (value: Parameters<typeof money>[0]) => money(value, input.currency);
  const packing = packingSummary(input);
  const isPacking = view === 'packing', isContract = view === 'contract', isShipment = isPacking || view === 'commercial';
  const hasBankValue = Object.values(d.bank ?? {}).some(v => typeof v === 'string' && v.trim() !== '');
  const defaultShowBank = (view === 'proforma' || view === 'commercial') ||
    (view === 'quotation' && Boolean(template.customTemplate?.showBankOnQuotation));
  const showBank = (theme?.showBank !== undefined ? theme.showBank : defaultShowBank) && !isPacking && hasBankValue;
  const bank = showBank ? d.bank! : emptyBank();
  const seller = {
    ...input.company,
    contact: input.company.contact ?? '',
    phone: input.company.phone ?? '',
    whatsapp: input.company.whatsapp ?? '',
    zalo: input.company.zalo ?? '',
    partner: view === 'quotation' ? input.company.partner ?? '' : '',
    partnerAddress: view === 'quotation' ? input.company.partnerAddress ?? '' : '',
    nameZh: zh.name,
    nameEn: zh.nameEn ?? '',
    registration: d.sellerRegistration,
  };
  const parties = {seller: labels[isShipment ? 'shipper' : 'seller'], buyer: labels[isShipment ? 'consignee' : 'buyer']};
  const title = d.title || labels[view];
  const [titlePrimary, titleSecondary] = d.title ? [title, ''] : title.split(' / ');
  const total = formatted(calculated.total);
  const terms = (input.sharedTerms ?? []).map(({text}) => ({
    text: text.replace(/^\s*(?:!|【重要】|\[IMPORTANT\])\s*/i, '').trim(),
    important: highlightWarningTerms && /^\s*(?:!|【重要】|\[IMPORTANT\])/i.test(text),
  })).filter(term => term.text);
  const quantityByUnit = new Map<string, Decimal>();
  for (const {quantity, unit} of s.products) {
    if (!validDecimal(quantity, true)) continue;
    const key = unit.trim();
    quantityByUnit.set(key, (quantityByUnit.get(key) ?? new Decimal(0)).plus(quantity));
  }
  const quantitySummary = [...quantityByUnit].map(([unit, count]) =>
    [formatQuantity(count), unit].filter(Boolean).join(' ')).join(' / ');
  const productColumnLabels = new Map((s.productColumns ?? []).map(col => [col.key, col.label]));
  const items = s.products.map((item, index) => {
    const images = d.showImages === false ? [] : (item.printImages ?? []).map(dataImage).filter(Boolean);
    const fallback = d.showImages === false || (item.block?.id && s.products[index - 1]?.block?.id === item.block.id) ? '' : dataImage(item.image);
    const imageTag = images.length ? images : fallback ? [fallback] : [];
    const watt = item.extras.find(extra => /^(?:wattPrice|watt price|每瓦单价|瓦价)$/i.test(extra.columnKey || extra.label));
    const extras = item.extras
      .filter(extra => extra.showInPdf !== false)
      .map(extra => ({
        key: extra.columnKey || extra.id,
        label: (extra.columnKey ? productColumnLabels.get(extra.columnKey) : undefined) || extra.label,
        value: fieldDisplayValue(extra).trim(),
      }))
      .filter(extra => extra.value !== '');
    const extrasMap: Record<string, string> = Object.create(null);
    for (const extra of extras) {
      if (extra.key && extra.key !== '__proto__' && extra.key !== 'constructor' && extra.key !== 'prototype')
        extrasMap[extra.key] = extra.value;
    }
    const extraParams = (item.params ?? []).filter(row => row.value?.trim());
    const hasParam = (pattern: RegExp) => extraParams.some(row => pattern.test(row.name.trim()));
    const params = [
      ...(hasParam(/^(?:型号|model)(?:$|[\s/：:(（-])/i) ? [] : [{name: labels.model, value: item.model}]),
      ...(hasParam(/^(?:规格|spec|specification)(?:$|[\s/：:(（-])/i) ? [] : [{name: labels.spec, value: item.spec}]),
      ...extraParams,
      ...(hasParam(/^(?:包装|pack|packing)(?:$|[\s/：:(（-])/i) ? [] : [{name: labels.packaging, value: item.packing?.packing ?? ''}]),
    ].filter(row => row.value?.trim());
    const amount = lineAmount(item, input.currency);
    return {index: index + 1, name: item.name, model: item.model, spec: item.spec, hsCode: item.hsCode,
      quantity: item.quantity, unit: item.unit, price: isPacking ? '' : (validDecimal(item.price) ? formatted(item.price) : ''),
      amount: isPacking || !amount ? '' : formatted(amount), imageTag, params,
      extras, extrasMap,
      packing: {...item.packing, ...packing.rows[index], perCarton: item.packing?.perCarton ?? '', size: formatCartonSize(item.packing)},
      wattPrice: isPacking ? '' : watt?.value ?? ''};
  });
  const feeItems = isPacking || isContract ? [] : s.fees
    .filter(fee => fee.name.trim() || validDecimal(fee.amount))
    .map(fee => ({name: fee.name.trim(), amount: validDecimal(fee.amount) ? formatted(fee.amount) : ''}));
  const columns = (template.docs[view]?.columns ?? []).map(column => {
    const mappedKey = columnCaptionKey[column.key];
    const customLabel = language !== 'zh' ? template.labels[column.label]?.[language]?.text : undefined;
    const localized = customLabel
      ? (template.customTemplate?.bilingualLabels && customLabel !== column.label ? `${customLabel} / ${column.label}` : customLabel)
      : mappedKey && captions[mappedKey] && column.label.trim() === captions[mappedKey][0]
        ? labels[mappedKey]
        : column.label;
    return {key: column.key, label: localized, visible: column.visible};
  });
  const visibleColumns: Record<string, boolean> = Object.fromEntries(columns.map(column => [column.key, column.visible]));
  const rawDeclaration = d.declaration?.trim() || template.docs[view]?.declaration?.trim() || template.trade.declaration?.trim() || '';
  const declaration = showDeclaration ? rawDeclaration : '';
  const paymentMethods = d.paymentMethods?.trim() || template.trade.paymentMethods?.trim() || '';
  const originStatement = view === 'commercial' ? formatOriginStatement(d.origin, language) : '';
  const balance = d.balance ?? prepaymentBalance(d.prepayment);
  const zhDoc = input._contractZh;
  const contractClauses = isContract ? buildContractClauses(
    language,
    {
      currency: input.currency,
      prepayment: d.prepayment ?? '',
      balance,
      inspectionDays: d.inspectionDays ?? '',
      latePolicy: d.latePolicy ?? '',
      law: d.law ?? '',
      forum: d.forum ?? '',
      supplement: d.supplement ?? '',
    },
    zhDoc ? {
      currency: input.currency,
      prepayment: zhDoc.prepayment ?? '',
      balance: zhDoc.balance ?? prepaymentBalance(zhDoc.prepayment),
      inspectionDays: zhDoc.inspectionDays ?? '',
      latePolicy: zhDoc.latePolicy ?? '',
      law: zhDoc.law ?? '',
      forum: zhDoc.forum ?? '',
      supplement: zhDoc.supplement ?? '',
    } : undefined,
  ) : [];
  return {
    seller, buyer: {name: input.customer, address: d.buyerAddress, contact: input.customerContact, phone: input.phone,
      email: d.buyerEmail ?? '', registration: d.buyerRegistration},
    doc: {title, titlePrimary, titleSecondary, number: input.number, date: input.date, type: view, isPacking, isContract, isShipment, showBank,
      showStampDesign: showSeal && d.stamp !== false, hideTotal: Boolean(s.hideTotal), declaration,
      isQuotation: view === 'quotation', isProforma: view === 'proforma', isCommercial: view === 'commercial', reference: d.reference, ...d.refs},
    parties, trade: {incoterm: d.incoterm, currency: input.currency, payment: d.payment, paymentMethods, leadTime: d.leadTime,
      validUntil: d.validUntil, packaging: [...new Set(s.products.map(p => p.packing?.packing).filter(Boolean))].join(' / '), origin: d.origin},
    shipping: {loadingPlace: d.loadingPlace, destination: d.destination, transport: d.transport, vehicle: d.vehicle, shipDate: d.shipDate,
      marks: d.marks, originStatement},
    contract: {
      place: d.place ?? '',
      prepayment: d.prepayment ?? '',
      balance,
      inspectionDays: d.inspectionDays ?? '',
      latePolicy: d.latePolicy ?? '',
      law: d.law ?? '',
      forum: d.forum ?? '',
      supplement: d.supplement ?? '',
      clauses: contractClauses,
    },
    bank: {...bank, bankName: bank.bank, bankAddress: bank.bankAddress, beneficiaryAddress: bank.beneficiaryAddress ?? ''},
    items, columns, visibleColumns,
    staticLabels: template.customTemplate?.staticLabels ?? {},
    totals: {subtotal: isPacking || isContract ? '' : formatted(calculated.subtotal),
      discount: isPacking || isContract || calculated.discount.isZero() ? '' : formatted(calculated.discount),
      freight: isPacking || isContract || calculated.freight.isZero() ? '' : formatted(calculated.freight),
      insurance: isPacking || isContract || calculated.insurance.isZero() ? '' : formatted(calculated.insurance),
      fees: isPacking || isContract || calculated.fees.isZero() ? '' : formatted(calculated.fees),
      feeItems,
      total: isPacking || isContract ? '' : total, currency: input.currency, quantitySummary,
      amountInWords: isPacking || isContract ? '' : amountInWords(total, input.currency)},
    packing: {totalCartons: packing.totals.cartons, totalNetWeight: packing.totals.netWeight, totalGrossWeight: packing.totals.grossWeight,
      totalVolume: packing.totals.volume, quantity: quantitySummary},
    terms, termsText: terms.map(({text}, index) => `${index + 1}. ${text}`).join('\n'),
    labels,
    logoImg: showLogo ? dataImage(template.logo) : '',
    sealImg: showSeal ? dataImage(input.seal) : '',
    accentColor,
    currencyDigits: digits(input.currency),
  };
}
