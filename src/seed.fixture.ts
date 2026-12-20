import {company, createQuote, defaultTemplates, product, scheme, uid, type Data} from './domain.ts';

export function seed(): Data {
  const templates = defaultTemplates();
  const example = {...company, name: '示例外贸有限公司', address: '示例市商务路 1 号', contact: '示例联系人',
    phone: '+00 0000 0000', zalo: '+00 1111 1111', email: 'sales@example.invalid', partner: '示例合作公司', partnerAddress: '示例路 2 号'};
  const q = createQuote(templates[0], example, []);
  delete q.sharedTerms; q.id = 'demo'; q.title = '保温杯 · 出口报价'; q.number = 'QT-TEST-001'; q.date = '2026-10-12'; q.customer = '海外客户（示例）'; q.customerContact = '采购负责人（示例）'; q.demo = true;
  q.schemes = [{ ...scheme(), name: '标准采购方案', condition: '5,000 件采购方案（示例数据）', terms: '包装：常规出口纸箱。\n配件：含便携提手。\n交期、付款条件以业务人员填写内容为准。', products: [{ ...product(), name: '标准不锈钢保温杯', model: 'WB-500', spec: '500 ml · 不锈钢 · 便携提手', quantity: '5000', price: '0.35' }], discount: '50', fees: [{ id: uid(), name: '模具费（另收一次）', amount: '100' }] }];
  return { version: 1, company: example, templates, quotes: [q] };
}
