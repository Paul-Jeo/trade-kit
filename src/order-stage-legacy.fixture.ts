// Captured before order stages. Keep these values independent of the implementation.
const common = {
  id: 'order',
  title: '',
  date: '2026-11-25',
  customerContact: '',
  phone: '',
  currency: 'USD',
  mode: 'order',
  extras: [],
  revision: 1,
  previewRevision: 0,
  updated: '2026-11-25T00:00:00.000Z',
  demo: false,
  companyId: 'dongming',
  _companyTemplate: true
};
const company1 = {
  name: 'Seller',
  address: 'Example Road',
  contact: '',
  phone: '',
  email: '',
  zalo: '',
  partner: 'Partner',
  partnerAddress: 'Example Street'
};
const template2 = {
  id: 'dongming',
  name: '东明玻璃 · 产品报价',
  description: '公司双栏抬头 · 图文产品明细 · 多套方案',
  accent: '#194D85',
  status: 'published',
  version: 1,
  fields: [],
  sections: [ '公司抬头', '客户与报价信息', '产品报价方案', '条款与说明', '页脚' ],
  paper: 'portrait',
  layout: 'formal',
  logo: '',
  layoutOptions: {}
};
const schemes3 = [
  {
    id: 'scheme',
    name: '',
    condition: '',
    trade: '',
    terms: '',
    products: [
      {
        id: 'row-1',
        name: '',
        model: '',
        spec: '',
        quantity: '',
        unit: '瓶',
        price: '',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '',
          netPerCarton: '',
          grossPerCarton: '',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        }
      }
    ],
    fees: [],
    discount: '',
    extras: [],
    productColumns: [
      { key: 'index', label: '序号' },
      { key: 'image', label: '图片' },
      { key: 'name', label: '品名' },
      { key: 'model', label: '型号' },
      { key: 'spec', label: '规格与配件' },
      { key: 'hs', label: 'HS 编码' },
      { key: 'quantity', label: '数量' },
      { key: 'price', label: '单价' },
      { key: 'amount', label: '金额' }
    ],
    aggregateTiers: true
  }
];
const doc4 = {
  seller: 'dongming',
  sellerRegistration: '91130582TEST',
  buyerAddress: '',
  buyerRegistration: '',
  refs: { pi: 'PI-2026112501', sc: 'SC-2026112501', ci: 'CI-2026112501' },
  incoterm: 'FOB',
  payment: 'T/T，下单预付 50%，余款 50% 发货前付清',
  leadTime: '收到预付款后 25 天内发货',
  showImages: true,
  validUntil: '',
  title: ''
};
const sharedTerms5 = [
  { id: 'term-1', text: '贸易条款：FOB。以上价格均按 FOB 条款报价，不含海运费和保险费。' },
  { id: 'term-2', text: '有效期：自报价日期起 7 天内有效（含报价当日）。' },
  { id: 'term-3', text: '付款方式：T/T，下单预付 50%，余款 50% 发货前付清。' }
];
const _labels6 = {};
const company7 = {
  name: 'Seller',
  address: 'Example Road',
  contact: '',
  phone: '',
  email: '',
  zalo: '',
  partner: '',
  partnerAddress: ''
};
const doc8 = {
  seller: 'dongming',
  sellerRegistration: '91130582TEST',
  buyerAddress: '',
  buyerRegistration: '',
  refs: { pi: 'PI-2026112501', sc: 'SC-2026112501', ci: 'CI-2026112501' },
  bank: { beneficiary: '', account: '6222', bank: '', swift: '', bankAddress: '' },
  incoterm: 'FOB',
  payment: 'T/T，下单预付 50%，余款 50% 发货前付清',
  leadTime: '收到预付款后 25 天内发货',
  showImages: true,
  validUntil: '',
  title: ''
};
const sharedTerms9 = [
  { id: 'term-1', text: '请在付款时注明 PI 编号。' },
  { id: 'term-2', text: '银行手续费由汇款方承担。' },
  { id: 'term-3', text: '本形式发票经买方签字确认后生效。' }
];
const schemes10 = [
  {
    id: 'scheme',
    name: '',
    condition: '',
    trade: '',
    terms: '',
    products: [],
    fees: [],
    discount: '',
    extras: [],
    productColumns: [
      { key: 'index', label: '序号' },
      { key: 'image', label: '图片' },
      { key: 'name', label: '品名' },
      { key: 'model', label: '型号' },
      { key: 'spec', label: '规格与配件' },
      { key: 'hs', label: 'HS 编码' },
      { key: 'quantity', label: '数量' },
      { key: 'price', label: '单价' },
      { key: 'amount', label: '金额' }
    ],
    aggregateTiers: true
  }
];
const doc11 = {
  seller: 'dongming',
  sellerRegistration: '91130582TEST',
  buyerAddress: '',
  buyerRegistration: '',
  refs: { pi: 'PI-2026112501', sc: 'SC-2026112501', ci: 'CI-2026112501' },
  place: '河北邢台',
  inspectionDays: '7',
  latePolicy: '按日万分之五',
  law: '',
  forum: '',
  supplement: '',
  knownVi: [ { zh: '河北邢台', vi: 'Hình Đài, Hà Bắc' } ],
  prepayment: '30',
  balance: '70',
  title: ''
};
const sharedTerms12: [] = [];
const doc13 = {
  seller: 'dongming',
  sellerRegistration: '91130582TEST',
  buyerAddress: '',
  buyerRegistration: '',
  refs: { pi: 'PI-2026112501', sc: 'SC-2026112501', ci: 'CI-2026112501' },
  bank: { beneficiary: '', account: '6222', bank: '', swift: '', bankAddress: '' },
  incoterm: 'FOB',
  payment: 'T/T，下单预付 50%，余款 50% 发货前付清',
  showImages: true,
  origin: '中国',
  transport: '',
  loadingPlace: '',
  destination: '',
  vehicle: '',
  shipDate: '',
  marks: '',
  title: ''
};
const doc14 = {
  seller: 'dongming',
  sellerRegistration: '91130582TEST',
  buyerAddress: '',
  buyerRegistration: '',
  refs: { pi: 'PI-2026112501', sc: 'SC-2026112501', ci: 'CI-2026112501' },
  transport: '',
  loadingPlace: '',
  destination: '',
  vehicle: '',
  shipDate: '',
  marks: '',
  title: '',
  packingColumns: [
    { key: 'index', label: '序号', visible: true },
    { key: 'name', label: '品名', visible: true },
    { key: 'model', label: '型号', visible: true },
    { key: 'pack', label: '包装', visible: true },
    { key: 'quantity', label: '数量', visible: true },
    { key: 'size', label: '纸箱尺寸', visible: true },
    { key: 'cartons', label: '箱数', visible: true },
    { key: 'volume', label: '体积', visible: true },
    { key: 'grossWeight', label: '毛重', visible: true },
    { key: 'netWeight', label: '净重', visible: true }
  ]
};
const requirements15 = [
  {
    '报价编号': [ 'quotation' ],
    '单据日期': [ 'quotation', 'proforma', 'commercial', 'packing' ],
    '公司名称': [ 'quotation', 'proforma', 'contract', 'commercial', 'packing' ],
    '买方名称': [ 'quotation', 'proforma', 'contract', 'commercial', 'packing' ],
    'row-1/name': [ 'quotation', 'proforma', 'commercial', 'packing' ],
    'row-1/unit': [ 'quotation', 'proforma', 'commercial', 'packing' ],
    'row-1/quantity': [ 'quotation', 'proforma', 'commercial', 'packing' ],
    'row-1/price': [ 'quotation', 'proforma', 'commercial' ],
    'PI 编号': [ 'proforma' ],
    '合同编号': [ 'contract' ],
    '签订日期': [ 'contract' ],
    '签订地点': [ 'contract' ],
    '逾期付款、逾期交货的处理方式': [ 'contract' ],
    '适用法律': [ 'contract' ],
    '争议处理机构 / 法院': [ 'contract' ],
    '预付款比例 %': [ 'contract' ],
    '验收工作日': [ 'contract' ],
    '发票号': [ 'commercial' ],
    '装箱单号': [ 'packing' ]
  },
  {
    '报价编号': [ 'quotation' ],
    '单据日期': [ 'quotation' ],
    '公司名称': [ 'quotation' ],
    '买方名称': [ 'quotation' ],
    'row-1/name': [ 'quotation' ],
    'row-1/unit': [ 'quotation' ],
    'row-1/quantity': [ 'quotation' ],
    'row-1/price': [ 'quotation' ]
  },
  {
    'PI 编号': [ 'proforma' ],
    '单据日期': [ 'proforma' ],
    '公司名称': [ 'proforma' ],
    '买方名称': [ 'proforma' ],
    'row-1/name': [ 'proforma' ],
    'row-1/unit': [ 'proforma' ],
    'row-1/quantity': [ 'proforma' ],
    'row-1/price': [ 'proforma' ]
  },
  {
    '合同编号': [ 'contract' ],
    '签订日期': [ 'contract' ],
    '公司名称': [ 'contract' ],
    '买方名称': [ 'contract' ],
    '签订地点': [ 'contract' ],
    '逾期付款、逾期交货的处理方式': [ 'contract' ],
    '适用法律': [ 'contract' ],
    '争议处理机构 / 法院': [ 'contract' ],
    '预付款比例 %': [ 'contract' ],
    '验收工作日': [ 'contract' ]
  },
  {
    '发票号': [ 'commercial' ],
    '单据日期': [ 'commercial' ],
    '公司名称': [ 'commercial' ],
    '买方名称': [ 'commercial' ],
    'row-1/name': [ 'commercial' ],
    'row-1/unit': [ 'commercial' ],
    'row-1/quantity': [ 'commercial' ],
    'row-1/price': [ 'commercial' ]
  },
  {
    '装箱单号': [ 'packing' ],
    '单据日期': [ 'packing' ],
    '公司名称': [ 'packing' ],
    '买方名称': [ 'packing' ],
    'row-1/name': [ 'packing' ],
    'row-1/unit': [ 'packing' ],
    'row-1/quantity': [ 'packing' ]
  }
];
const schemes16 = [
  {
    id: 'scheme',
    name: '',
    condition: '',
    trade: '',
    terms: '',
    products: [
      {
        id: 'row-1',
        name: '瓶',
        model: '',
        spec: '',
        quantity: '100',
        unit: '瓶',
        price: '1',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '',
          netPerCarton: '',
          grossPerCarton: '',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        }
      },
      {
        id: 'row-2',
        name: '瓶',
        model: '',
        spec: '',
        quantity: '500',
        unit: '瓶',
        price: '0.9',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '',
          netPerCarton: '',
          grossPerCarton: '',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        },
        quoteOnly: true
      }
    ],
    fees: [],
    discount: '',
    extras: [],
    productColumns: [
      { key: 'index', label: '序号' },
      { key: 'image', label: '图片' },
      { key: 'name', label: '品名' },
      { key: 'model', label: '型号' },
      { key: 'spec', label: '规格与配件' },
      { key: 'hs', label: 'HS 编码' },
      { key: 'quantity', label: '数量' },
      { key: 'price', label: '单价' },
      { key: 'amount', label: '金额' }
    ],
    aggregateTiers: true
  }
];
const schemes17 = [
  {
    id: 'scheme',
    name: '',
    condition: '',
    trade: '',
    terms: '',
    products: [
      {
        id: 'row-1',
        name: '瓶',
        model: '',
        spec: '',
        quantity: '100',
        unit: '瓶',
        price: '1',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '',
          netPerCarton: '',
          grossPerCarton: '',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        }
      }
    ],
    fees: [],
    discount: '',
    extras: [],
    productColumns: [
      { key: 'index', label: '序号' },
      { key: 'image', label: '图片' },
      { key: 'name', label: '品名' },
      { key: 'model', label: '型号' },
      { key: 'spec', label: '规格与配件' },
      { key: 'hs', label: 'HS 编码' },
      { key: 'quantity', label: '数量' },
      { key: 'price', label: '单价' },
      { key: 'amount', label: '金额' }
    ],
    aggregateTiers: true
  }
];
const doc18 = {
  seller: 'dongming',
  sellerRegistration: '91130582TEST',
  buyerAddress: '',
  buyerRegistration: '',
  refs: { pi: 'PI-2026112501', sc: 'SC-2026112501', ci: 'CI-2026112501' },
  place: '河北邢台',
  inspectionDays: '7',
  latePolicy: '按日万分之五',
  law: '中国法律',
  forum: '贸仲',
  supplement: '',
  knownVi: [ { zh: '河北邢台', vi: 'Hình Đài, Hà Bắc' } ],
  prepayment: '30',
  balance: '70',
  title: ''
};
const requirements19 = [
  {
    '报价编号': [ 'quotation' ],
    '单据日期': [ 'quotation', 'proforma', 'commercial', 'packing' ],
    '公司名称': [ 'quotation', 'proforma', 'contract', 'commercial', 'packing' ],
    '买方名称': [ 'quotation', 'proforma', 'contract', 'commercial', 'packing' ],
    'row-1/name': [ 'quotation', 'proforma', 'commercial', 'packing' ],
    'row-1/unit': [ 'quotation', 'proforma', 'commercial', 'packing' ],
    'row-1/quantity': [ 'quotation', 'proforma', 'commercial', 'packing' ],
    'row-1/price': [ 'quotation', 'proforma', 'commercial' ],
    'row-2/name': [ 'quotation' ],
    'row-2/unit': [ 'quotation' ],
    'row-2/quantity': [ 'quotation' ],
    'row-2/price': [ 'quotation' ],
    'PI 编号': [ 'proforma' ],
    '合同编号': [ 'contract' ],
    '签订日期': [ 'contract' ],
    '签订地点': [ 'contract' ],
    '逾期付款、逾期交货的处理方式': [ 'contract' ],
    '适用法律': [ 'contract' ],
    '争议处理机构 / 法院': [ 'contract' ],
    '预付款比例 %': [ 'contract' ],
    '验收工作日': [ 'contract' ],
    '发票号': [ 'commercial' ],
    '装箱单号': [ 'packing' ]
  },
  {
    '报价编号': [ 'quotation' ],
    '单据日期': [ 'quotation' ],
    '公司名称': [ 'quotation' ],
    '买方名称': [ 'quotation' ],
    'row-1/name': [ 'quotation' ],
    'row-1/unit': [ 'quotation' ],
    'row-1/quantity': [ 'quotation' ],
    'row-1/price': [ 'quotation' ],
    'row-2/name': [ 'quotation' ],
    'row-2/unit': [ 'quotation' ],
    'row-2/quantity': [ 'quotation' ],
    'row-2/price': [ 'quotation' ]
  },
  {
    'PI 编号': [ 'proforma' ],
    '单据日期': [ 'proforma' ],
    '公司名称': [ 'proforma' ],
    '买方名称': [ 'proforma' ],
    'row-1/name': [ 'proforma' ],
    'row-1/unit': [ 'proforma' ],
    'row-1/quantity': [ 'proforma' ],
    'row-1/price': [ 'proforma' ]
  },
  {
    '合同编号': [ 'contract' ],
    '签订日期': [ 'contract' ],
    '公司名称': [ 'contract' ],
    '买方名称': [ 'contract' ],
    '签订地点': [ 'contract' ],
    '逾期付款、逾期交货的处理方式': [ 'contract' ],
    '适用法律': [ 'contract' ],
    '争议处理机构 / 法院': [ 'contract' ],
    '预付款比例 %': [ 'contract' ],
    '验收工作日': [ 'contract' ]
  },
  {
    '发票号': [ 'commercial' ],
    '单据日期': [ 'commercial' ],
    '公司名称': [ 'commercial' ],
    '买方名称': [ 'commercial' ],
    'row-1/name': [ 'commercial' ],
    'row-1/unit': [ 'commercial' ],
    'row-1/quantity': [ 'commercial' ],
    'row-1/price': [ 'commercial' ]
  },
  {
    '装箱单号': [ 'packing' ],
    '单据日期': [ 'packing' ],
    '公司名称': [ 'packing' ],
    '买方名称': [ 'packing' ],
    'row-1/name': [ 'packing' ],
    'row-1/unit': [ 'packing' ],
    'row-1/quantity': [ 'packing' ]
  }
];
const schemes20 = [
  {
    id: 'scheme',
    name: '',
    condition: '',
    trade: '',
    terms: '',
    products: [
      {
        id: 'row-1',
        name: '瓶',
        model: '',
        spec: '',
        quantity: '100',
        unit: '瓶',
        price: '1',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '',
          netPerCarton: '',
          grossPerCarton: '',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        },
        quoteOnly: true
      },
      {
        id: 'row-2',
        name: '瓶',
        model: '',
        spec: '',
        quantity: '500',
        unit: '瓶',
        price: '0.9',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '',
          netPerCarton: '',
          grossPerCarton: '',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        },
        quoteOnly: true
      }
    ],
    fees: [],
    discount: '',
    extras: [],
    productColumns: [
      { key: 'index', label: '序号' },
      { key: 'image', label: '图片' },
      { key: 'name', label: '品名' },
      { key: 'model', label: '型号' },
      { key: 'spec', label: '规格与配件' },
      { key: 'hs', label: 'HS 编码' },
      { key: 'quantity', label: '数量' },
      { key: 'price', label: '单价' },
      { key: 'amount', label: '金额' }
    ],
    aggregateTiers: true
  }
];
const requirements21 = [
  {
    '报价编号': [ 'quotation' ],
    '单据日期': [ 'quotation' ],
    '公司名称': [ 'quotation' ],
    '买方名称': [ 'quotation' ],
    'row-1/name': [ 'quotation' ],
    'row-1/unit': [ 'quotation' ],
    'row-1/quantity': [ 'quotation' ],
    'row-1/price': [ 'quotation' ],
    'row-2/name': [ 'quotation' ],
    'row-2/unit': [ 'quotation' ],
    'row-2/quantity': [ 'quotation' ],
    'row-2/price': [ 'quotation' ]
  },
  {
    '报价编号': [ 'quotation' ],
    '单据日期': [ 'quotation' ],
    '公司名称': [ 'quotation' ],
    '买方名称': [ 'quotation' ],
    'row-1/name': [ 'quotation' ],
    'row-1/unit': [ 'quotation' ],
    'row-1/quantity': [ 'quotation' ],
    'row-1/price': [ 'quotation' ],
    'row-2/name': [ 'quotation' ],
    'row-2/unit': [ 'quotation' ],
    'row-2/quantity': [ 'quotation' ],
    'row-2/price': [ 'quotation' ]
  },
  {},
  {},
  {},
  {}
];
const schemes22 = [
  {
    id: 'scheme',
    name: '',
    condition: '',
    trade: '',
    terms: '',
    products: [
      {
        id: 'row-1',
        name: '瓶',
        model: '',
        spec: '',
        quantity: '100',
        unit: '瓶',
        price: '1',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '50',
          netPerCarton: '',
          grossPerCarton: '5',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        }
      },
      {
        id: 'row-2',
        name: '瓶',
        model: '',
        spec: '',
        quantity: '500',
        unit: '瓶',
        price: '0.9',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '',
          netPerCarton: '',
          grossPerCarton: '',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        },
        quoteOnly: true
      }
    ],
    fees: [],
    discount: '',
    extras: [],
    productColumns: [
      { key: 'index', label: '序号' },
      { key: 'image', label: '图片' },
      { key: 'name', label: '品名' },
      { key: 'model', label: '型号' },
      { key: 'spec', label: '规格与配件' },
      { key: 'hs', label: 'HS 编码' },
      { key: 'quantity', label: '数量' },
      { key: 'price', label: '单价' },
      { key: 'amount', label: '金额' }
    ],
    aggregateTiers: true
  }
];
const schemes23 = [
  {
    id: 'scheme',
    name: '',
    condition: '',
    trade: '',
    terms: '',
    products: [
      {
        id: 'row-1',
        name: '瓶',
        model: '',
        spec: '',
        quantity: '100',
        unit: '瓶',
        price: '1',
        image: '',
        extras: [],
        hsCode: '',
        packing: {
          packing: '纸箱',
          perCarton: '50',
          netPerCarton: '',
          grossPerCarton: '5',
          length: '',
          width: '',
          height: '',
          cartons: '',
          netWeight: '',
          grossWeight: '',
          volume: ''
        }
      }
    ],
    fees: [],
    discount: '',
    extras: [],
    productColumns: [
      { key: 'index', label: '序号' },
      { key: 'image', label: '图片' },
      { key: 'name', label: '品名' },
      { key: 'model', label: '型号' },
      { key: 'spec', label: '规格与配件' },
      { key: 'hs', label: 'HS 编码' },
      { key: 'quantity', label: '数量' },
      { key: 'price', label: '单价' },
      { key: 'amount', label: '金额' }
    ],
    aggregateTiers: true
  }
];
export const legacyStageBaseline = {
  blank: {
    views: [
    {...common, number: 'QT-2026112501', customer: '', company: company1, template: template2, schemes: schemes3, docType: 'quotation', doc: doc4, sharedTerms: sharedTerms5, _labels: _labels6},
    {...common, number: 'PI-2026112501', customer: '', company: company7, template: template2, schemes: schemes3, docType: 'proforma', doc: doc8, sharedTerms: sharedTerms9, _labels: _labels6},
    {...common, number: 'SC-2026112501', customer: '', company: company7, template: template2, schemes: schemes10, docType: 'contract', doc: doc11, sharedTerms: sharedTerms12, _labels: _labels6},
    {...common, number: 'CI-2026112501', customer: '', company: company7, template: template2, schemes: schemes3, docType: 'commercial', doc: doc13, sharedTerms: sharedTerms12, _labels: _labels6},
    {...common, number: 'PL-2026112501', customer: '', company: company7, template: template2, schemes: schemes3, docType: 'packing', doc: doc14, sharedTerms: sharedTerms12, _labels: _labels6}
    ],
    requirements: requirements15,
    problems: [
  [ 'buyer', 2 ],
  [ 'products', 5 ],
  [ 'contract', 3 ],
  [ 'quotation', 4 ],
  [ 'proforma', 4 ],
  [ 'commercial', 4 ],
  [ 'packing', 3 ]
],
  },
  mixed: {
    views: [
    {...common, number: 'QT-2026112501', customer: 'Buyer', company: company1, template: template2, schemes: schemes16, docType: 'quotation', doc: doc4, sharedTerms: sharedTerms5, _labels: _labels6},
    {...common, number: 'PI-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes17, docType: 'proforma', doc: doc8, sharedTerms: sharedTerms9, _labels: _labels6},
    {...common, number: 'SC-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes10, docType: 'contract', doc: doc18, sharedTerms: sharedTerms12, _labels: _labels6},
    {...common, number: 'CI-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes17, docType: 'commercial', doc: doc13, sharedTerms: sharedTerms12, _labels: _labels6},
    {...common, number: 'PL-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes17, docType: 'packing', doc: doc14, sharedTerms: sharedTerms12, _labels: _labels6}
    ],
    requirements: requirements19,
    problems: [ [ 'quotation', 0 ], [ 'proforma', 0 ], [ 'contract', 0 ], [ 'commercial', 0 ], [ 'packing', 0 ] ],
  },
  allQuoteOnly: {
    views: [
    {...common, number: 'QT-2026112501', customer: 'Buyer', company: company1, template: template2, schemes: schemes20, docType: 'quotation', doc: doc4, sharedTerms: sharedTerms5, _labels: _labels6},
    {...common, number: 'PI-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes10, docType: 'proforma', doc: doc8, sharedTerms: sharedTerms9, _labels: _labels6},
    {...common, number: 'SC-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes10, docType: 'contract', doc: doc18, sharedTerms: sharedTerms12, _labels: _labels6},
    {...common, number: 'CI-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes10, docType: 'commercial', doc: doc13, sharedTerms: sharedTerms12, _labels: _labels6},
    {...common, number: 'PL-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes10, docType: 'packing', doc: doc14, sharedTerms: sharedTerms12, _labels: _labels6}
    ],
    requirements: requirements21,
    problems: [ [ 'quotation', 0 ], [ 'proforma', 0 ], [ 'contract', 0 ], [ 'commercial', 0 ], [ 'packing', 0 ] ],
  },
  packed: {
    views: [
    {...common, number: 'QT-2026112501', customer: 'Buyer', company: company1, template: template2, schemes: schemes22, docType: 'quotation', doc: doc4, sharedTerms: sharedTerms5, _labels: _labels6},
    {...common, number: 'PI-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes23, docType: 'proforma', doc: doc8, sharedTerms: sharedTerms9, _labels: _labels6},
    {...common, number: 'SC-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes10, docType: 'contract', doc: doc18, sharedTerms: sharedTerms12, _labels: _labels6},
    {...common, number: 'CI-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes23, docType: 'commercial', doc: doc13, sharedTerms: sharedTerms12, _labels: _labels6},
    {...common, number: 'PL-2026112501', customer: 'Buyer', company: company7, template: template2, schemes: schemes23, docType: 'packing', doc: doc14, sharedTerms: sharedTerms12, _labels: _labels6}
    ],
    requirements: requirements19,
    problems: [ [ 'quotation', 0 ], [ 'proforma', 0 ], [ 'contract', 0 ], [ 'commercial', 0 ], [ 'packing', 0 ] ],
  },
};
