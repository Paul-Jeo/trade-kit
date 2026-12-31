import type {Language} from './domain.ts';

export type ContractClauseView = {
  heading: string;
  body: string;
  zhHeading: string;
  zhBody: string;
};

type ClauseParams = {
  currency: string;
  prepayment: string;
  balance: string;
  inspectionDays: string;
  latePolicy: string;
  law: string;
  forum: string;
  supplement: string;
  languageNameZh: string;
};

const languageNameZhMap: Record<Language, string> = {
  zh: '中文',
  vi: '越南文',
  en: '英文',
  es: '西班牙文',
  de: '德文',
  fr: '法文',
};

function zhClauses(p: ClauseParams): {heading: string; body: string}[] {
  const base = [
    {
      heading: '一、产品、数量及价格',
      body: `产品名称、型号、规格、数量、单价及总金额以双方确认的订单/报价单为准。订单及确认的产品图纸、样品可作为本合同附件。结算币种：${p.currency}。`,
    },
    {
      heading: '二、付款方式',
      body: `乙方支付订单总金额的 ${p.prepayment || '—'}% 作为预付款；余款 ${p.balance || '—'}% 应在发货前付清。甲方在收到约定款项后按订单安排备货或发货。收款账户以甲方书面提供的信息为准。`,
    },
    {
      heading: '三、交货方式及费用',
      body: '每笔订单应明确贸易术语（注明指定地点及 Incoterms 版本）、预计交期及运输费用承担方。出口/进口清关、税费、运输及保险责任按所选贸易术语和订单约定执行。',
    },
    {
      heading: '四、质量及验收',
      body: `产品应符合双方确认的规格、样品及质量要求。乙方应在收货后 ${p.inspectionDays || '—'} 个工作日内检查数量、型号、包装及明显外观问题；隐蔽质量问题应在发现后及时书面通知并提供合理证据。`,
    },
    {
      heading: '五、违约及不可抗力',
      body: `任何一方违约并造成损失的，应依本合同及适用法律承担相应责任。逾期付款、逾期交货的处理方式：${p.latePolicy || '双方协商解决'}。因不可抗力无法履约的，受影响方应及时通知另一方并提供合理证明。`,
    },
    {
      heading: '六、适用法律及争议解决',
      body: `适用法律：${p.law || '—'}。争议应先友好协商；协商不成，提交以下机构/法院处理：${p.forum || '—'}。`,
    },
    {
      heading: '七、合同生效及语言',
      body: `本合同自双方授权代表签字并按约定盖章之日起生效。本合同以中文${p.languageNameZh === '中文' ? '' : `和${p.languageNameZh}`}书就，两种文本如有不一致，以中文文本为准。`,
    },
  ];
  if (p.supplement.trim()) {
    base.push({heading: '八、补充条款', body: p.supplement.trim()});
  }
  return base;
}

function foreignClauses(language: Exclude<Language, 'zh'>, p: ClauseParams): {heading: string; body: string}[] {
  const templates: Record<Exclude<Language, 'zh'>, {heading: string; body: string}[]> = {
    en: [
      {heading: '1. Products, Quantity and Price', body: `Product names, models, specifications, quantities, unit prices and total amount shall follow the confirmed order/quotation. Settlement currency: ${p.currency}.`},
      {heading: '2. Payment Terms', body: `Party B shall pay ${p.prepayment || '—'}% of the total order value in advance; the remaining ${p.balance || '—'}% shall be paid in full prior to shipment to the bank account designated by Party A.`},
      {heading: '3. Delivery and Costs', body: 'Trade terms (Incoterms), estimated delivery time, customs clearance, duties, freight and insurance responsibilities shall be executed per the confirmed order.'},
      {heading: '4. Quality and Inspection', body: `Goods shall conform to agreed specifications and samples. Party B shall inspect quantity, models, packaging and visible defects within ${p.inspectionDays || '—'} working days upon receipt.`},
      {heading: '5. Breach and Force Majeure', body: `Late payment / late delivery remedy: ${p.latePolicy || 'Resolved by mutual consultation'}. Neither party shall be liable for delays caused by documented Force Majeure events.`},
      {heading: '6. Governing Law and Dispute Resolution', body: `Governing law: ${p.law || '—'}. Unresolved disputes shall be submitted to: ${p.forum || '—'}.`},
      {heading: '7. Effectiveness and Language', body: 'This Contract enters into force upon signature and/or seal by both authorised representatives. In case of any discrepancy between Chinese and English texts, the Chinese text shall prevail.'},
    ],
    vi: [
      {heading: '1. Sản phẩm, số lượng và giá', body: `Tên sản phẩm, mã hàng, quy cách, số lượng, đơn giá và tổng giá trị căn cứ vào đơn đặt hàng/báo giá được hai bên xác nhận. Đồng tiền thanh toán: ${p.currency}.`},
      {heading: '2. Phương thức thanh toán', body: `Bên B thanh toán trước ${p.prepayment || '—'}% tổng giá trị đơn hàng; phần còn lại ${p.balance || '—'}% thanh toán đầy đủ trước khi giao hàng vào tài khoản Bên A chỉ định.`},
      {heading: '3. Giao hàng và chi phí', body: 'Điều kiện thương mại (Incoterms), thời hạn giao hàng dự kiến, thủ tục thông quan, thuế phí, vận chuyển và bảo hiểm thực hiện theo đơn hàng xác nhận.'},
      {heading: '4. Chất lượng và nghiệm thu', body: `Hàng hóa phù hợp quy cách và mẫu xác nhận. Bên B kiểm tra số lượng, mã hàng, đóng gói trong vòng ${p.inspectionDays || '—'} ngày làm việc kể từ khi nhận hàng.`},
      {heading: '5. Vi phạm và bất khả kháng', body: `Xử lý chậm thanh toán / chậm giao hàng: ${p.latePolicy || 'Hai bên thương lượng giải quyết'}. Trường hợp bất khả kháng cần thông báo kịp thời kèm chứng từ hợp lý.`},
      {heading: '6. Luật áp dụng và giải quyết tranh chấp', body: `Luật áp dụng: ${p.law || '—'}. Tranh chấp không thương lượng được đưa ra: ${p.forum || '—'}.`},
      {heading: '7. Hiệu lực và ngôn ngữ', body: 'Hợp đồng có hiệu lực kể từ ngày đại diện có thẩm quyền hai bên ký tên và đóng dấu. Trường hợp có sai khác giữa bản tiếng Trung và tiếng Việt, bản tiếng Trung được ưu tiên áp dụng.'},
    ],
    es: [
      {heading: '1. Productos, cantidad y precio', body: `Las descripciones, modelos, cantidades, precios unitarios e importe total se regirán por el pedido confirmado. Moneda de pago: ${p.currency}.`},
      {heading: '2. Forma de pago', body: `La Parte B abonará un anticipo del ${p.prepayment || '—'}% y el saldo del ${p.balance || '—'}% antes del embarque en la cuenta designada por la Parte A.`},
      {heading: '3. Entrega y gastos', body: 'Los términos comerciales (Incoterms), plazo de entrega, despacho aduanero, transporte y seguro seguirán el pedido confirmado.'},
      {heading: '4. Calidad e inspección', body: `La Parte B inspeccionará la mercancía dentro de los ${p.inspectionDays || '—'} días hábiles posteriores a la recepción.`},
      {heading: '5. Incumplimiento y fuerza mayor', body: `Retraso en pago o entrega: ${p.latePolicy || 'Acuerdo mutuo'}. Los eventos de fuerza mayor deberán notificarse con respaldo documental.`},
      {heading: '6. Ley aplicable y controversias', body: `Ley aplicable: ${p.law || '—'}. Jurisdicción / arbitraje: ${p.forum || '—'}.`},
      {heading: '7. Vigencia e idioma', body: 'El contrato entra en vigor con la firma y sello de ambas partes. En caso de discrepancia prevalecerá la versión en chino.'},
    ],
    de: [
      {heading: '1. Produkte, Menge und Preis', body: `Produktbezeichnungen, Modelle, Mengen, Stückpreise und Gesamtbetrag richten sich nach der bestätigten Bestellung. Währung: ${p.currency}.`},
      {heading: '2. Zahlungsbedingungen', body: `Partei B leistet ${p.prepayment || '—'}% Anzahlung; der Restbetrag von ${p.balance || '—'}% ist vor Versand auf das Konto von Partei A fällig.`},
      {heading: '3. Lieferung und Kosten', body: 'Handelsklauseln (Incoterms), Lieferzeit, Zollabfertigung, Fracht und Versicherung richten sich nach der bestätigten Bestellung.'},
      {heading: '4. Qualität und Prüfung', body: `Partei B prüft die Ware innerhalb von ${p.inspectionDays || '—'} Werktagen nach Erhalt.`},
      {heading: '5. Vertragsverletzung und höhere Gewalt', body: `Zahlungs- und Lieferverzug: ${p.latePolicy || 'Einvernehmliche Klärung'}. Höhere Gewalt ist unverzüglich nachzuweisen.`},
      {heading: '6. Anwendbares Recht und Streitbeilegung', body: `Anwendbares Recht: ${p.law || '—'}. Zuständige Stelle/Gericht: ${p.forum || '—'}.`},
      {heading: '7. Inkrafttreten und Sprache', body: 'Dieser Vertrag tritt mit Unterzeichnung und Siegelung beider Parteien in Kraft. Bei Abweichungen gilt die chinesische Fassung.'},
    ],
    fr: [
      {heading: '1. Produits, quantités et prix', body: `Les désignations, modèles, quantités, prix unitaires et montant total sont fixés par la commande confirmée. Devise : ${p.currency}.`},
      {heading: '2. Modalités de paiement', body: `La Partie B verse un acompte de ${p.prepayment || '—'}% et le solde de ${p.balance || '—'}% avant expédition sur le compte désigné par la Partie A.`},
      {heading: '3. Livraison et frais', body: 'Les Incoterms, délais de livraison, formalités douanières, transport et assurance suivent la commande confirmée.'},
      {heading: '4. Qualité et réception', body: `La Partie B vérifie les marchandises dans les ${p.inspectionDays || '—'} jours ouvrés suivant la réception.`},
      {heading: '5. Inexécution et force majeure', body: `Retard de paiement ou de livraison : ${p.latePolicy || 'Règlement amiable'}. Tout cas de force majeure doit être notifié avec justificatifs.`},
      {heading: '6. Droit applicable et litiges', body: `Droit applicable : ${p.law || '—'}. Instance compétente : ${p.forum || '—'}.`},
      {heading: '7. Entrée en vigueur et langue', body: 'Le présent contrat prend effet dès signature et cachet des deux parties. En cas de divergence, la version chinoise prévaut.'},
    ],
  };
  const supplementHeading: Record<Exclude<Language, 'zh'>, string> = {
    en: '8. Supplementary Terms',
    vi: '8. Điều khoản bổ sung',
    es: '8. Cláusulas adicionales',
    de: '8. Zusätzliche Bestimmungen',
    fr: '8. Clauses complémentaires',
  };
  const list = [...templates[language]];
  if (p.supplement.trim()) {
    list.push({heading: supplementHeading[language], body: p.supplement.trim()});
  }
  return list;
}

export function buildContractClauses(
  language: Language,
  current: Omit<ClauseParams, 'languageNameZh'>,
  zhSource?: Omit<ClauseParams, 'languageNameZh'>,
): ContractClauseView[] {
  const languageNameZh = languageNameZhMap[language] ?? '外文';
  const zh = zhClauses({...(zhSource ?? current), languageNameZh});
  if (language === 'zh') {
    return zh.map(c => ({heading: c.heading, body: c.body, zhHeading: '', zhBody: ''}));
  }
  const foreign = foreignClauses(language, {...current, languageNameZh});
  return foreign.map((c, idx) => ({
    heading: c.heading,
    body: c.body,
    zhHeading: zh[idx]?.heading ?? '',
    zhBody: zh[idx]?.body ?? '',
  }));
}
