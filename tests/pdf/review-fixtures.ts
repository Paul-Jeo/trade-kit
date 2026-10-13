// Independent, explicit fictitious inputs. Do not derive expected values from renderer/domain helpers.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Quote } from '../../src/domain.ts';

if (process.argv[2] === '--help') {
  console.log('Usage: node --experimental-strip-types tests/pdf/review-fixtures.ts [output-root]');
  process.exit(0);
}
const root = process.argv[2] || 'tmp/pdfs/review-acceptance';
mkdirSync(`${root}/inputs`, { recursive: true });
const image = 'data:image/jpeg;base64,' + readFileSync(new URL('./assets/qa-reference-bottle.jpg', import.meta.url)).toString('base64');
const terms = '包装：常规出口纸箱。\n配件：含银色铝盖。\n交期、付款条件以业务人员填写内容为准。';
function base(name: string): Quote {
  return {
    id: `review-${name}`, number: `QA-REVIEW-${name}`, title: 'PDF 专项验收（全部为虚构数据）',
    date: '2026-10-12', customer: '虚构验收客户', customerContact: '虚构采购员', phone: '',
    currency: 'USD', mode: 'order', revision: 1, previewRevision: 0, updated: '2026-10-12T00:00:00Z', demo: true,
    company: { name: '虚构 PDF 验收玻璃公司', address: '虚构测试地址', contact: 'QA', phone: '', zalo: '', email: '', partner: '', partnerAddress: '' },
    template: { id: 'qa', name: '虚构验收模板', description: '', accent: '#194D85', status: 'published', version: 1, fields: [], sections: ['公司抬头', '客户与报价信息', '产品报价方案', '条款与说明', '页脚'], paper: 'portrait' },
    extras: [],
    schemes: [5000, 20000].map((quantity, i) => ({
      id: `s${i}`, name: `验收方案${i + 1}`, condition: `${quantity.toLocaleString('en-US')} 瓶采购方案（虚构数据）`,
      trade: 'FOB', terms,
      products: [{ id: `p${i}`, name: `虚构玻璃水瓶${i + 1}`, model: 'QA-WB-500', spec: '500 ml · 透明玻璃 · 银色铝盖', quantity: String(quantity), unit: '瓶', price: i ? '0.32' : '0.35', image: '', extras: [] }],
      discount: '50', fees: [{ id: `f${i}`, name: '模具费（另收一次）', amount: '100' }], extras: [],
    })),
  };
}
// Expectations describe observable business behavior. Literal totals are independently specified.
const cases: { name: string; quote: Quote; expected: Record<string, unknown> }[] = [];
function add(name: string, change: (q: Quote) => void = () => {}, expected: Record<string, unknown> = {}) {
  const quote = base(name); change(quote);
  cases.push({ name, quote, expected: { totals: ['1,800.00', '6,450.00'], common: false, ...expected } });
}
add('demo-identical', q => { q.schemes[1].extras = [{ id: 'packing', label: '每箱瓶数', type: 'number', value: '24' }]; }, { common: true, schemeExtra: { scheme: '验收方案2', text: '每箱瓶数：24' } });
add('partial-terms', q => { q.schemes[1].terms = '包装：常规出口纸箱。\n配件：不含瓶盖。\n交期、付款条件以业务人员填写内容为准。'; });
add('context-terms', q => {
  q.schemes[0].terms = '包装验收：\n由买方确认。\n费用承担：由卖方确认。';
  q.schemes[1].terms = '运输验收：\n由买方确认。\n费用承担：由卖方确认。';
  q.schemes[1].trade = 'EXW';
});
add('different-order', q => { q.schemes[1].terms = '配件：含银色铝盖。\n包装：常规出口纸箱。\n交期、付款条件以业务人员填写内容为准。'; });
add('single-unnamed', q => { q.schemes = q.schemes.slice(0, 1); q.schemes[0].name = ''; q.schemes[0].condition = ''; }, { totals: ['1,800.00'], unnamed: true });
add('fee-labels', q => {
  q.schemes = q.schemes.slice(0, 1); q.schemes[0].fees = [
    { id: 'f1', name: '模具费（另收一次）', amount: '40' },
    { id: 'f2', name: '样品费（另收）', amount: '30' },
    { id: 'f3', name: '另收包装费', amount: '20' },
    { id: 'f4', name: '打样费', amount: '10' },
  ];
}, { totals: ['1,800.00'], feeLabels: true });
add('empty-customer', q => { q.customer = ''; q.customerContact = ''; q.phone = ''; q.schemes.forEach(s => { s.trade = ''; }); }, { common: true, emptyCustomer: true });
add('long-fields-images', q => {
  q.customer = '虚构客户公司：' + '客户机构全称及确认责任信息。'.repeat(18);
  q.customerContact = '虚构客户联系人：' + '采购部门授权负责人。'.repeat(12);
  q.phone = '+00 123456789（虚构测试电话）';
  q.extras = [
    { id: 'address', label: '客户地址', type: 'text', value: '虚构客户地址：' + '地址及收件信息以人工确认为准。'.repeat(20) },
    { id: 'notes', label: '全局补充说明', type: 'text', value: Array.from({ length: 14 }, (_, i) => `全局补充${i + 1}：这是虚构字段，不代表真实业务承诺。`).join('\n') },
    { id: 'image', label: '全局测试图片', type: 'image', value: image },
  ];
  q.schemes[0].products[0].image = image;
  q.schemes[1].extras = [{ id: 'packing', label: '每箱瓶数', type: 'number', value: '24' }, { id: 'scheme-image', label: '方案测试图片', type: 'image', value: image }];
  q.schemes[1].terms = Array.from({ length: 28 }, (_, i) => `长条款${i + 1}：本项说明仅适用于验收方案2，最终安排由虚构业务人员填写。`).join('\n');
}, { schemeExtra: { scheme: '验收方案2', text: '每箱瓶数：24' }, customerColumns: true, images: 3 });

for (const { name, quote } of cases) writeFileSync(`${root}/inputs/${name}.json`, JSON.stringify(quote, null, 2));
writeFileSync(`${root}/expectations.json`, JSON.stringify(cases.map(({ name, expected }) => ({ name, ...expected })), null, 2));
console.log(`Prepared ${cases.length} fictitious cases: ${root}/inputs`);
