import {RequiredFields} from '../shared/RequiredFields';
import {orderCompany} from '../companies';
import {bankDetails, emptyBank, fillSeller} from '../documents';
import type {BankInfo, Company} from '../domain';
import {phase3, phase4} from '../features';
import {useStore} from '../shared/store-context';
import {Btn, Input, Select} from '../shared/ui';
import {OrderCustomerBar} from './OrderCustomer';
import {Panel, StageLater, type StepProps} from './OrderForm';
import {undoSellerFill} from './interactions';
import {orderStage} from './stage';

const sellerLabels: [keyof Pick<Company, 'name' | 'address' | 'contact' | 'phone' | 'zalo' | 'email'>, string][] = [
  ['name', '公司名称'], ['address', '地址'], ['contact', '联系人'], ['phone', '电话'], ['zalo', 'Zalo'], ['email', '电子邮箱'],
];
const foreignLabels: [keyof Pick<Company, 'nameEn' | 'addressEn'>, string][] = [['nameEn', '英文名称'], ['addressEn', '英文地址']];
const bankLabels: Record<keyof BankInfo, string> = {beneficiary: '收款人户名', account: '银行账号', bank: '开户银行', swift: 'SWIFT', bankAddress: '银行地址'};

export function SellerStep({q, edit, editDoc}: StepProps) {
  const {data, notify} = useStore();
  const d = q.doc!;
  const profile = orderCompany(data, q);
  const fill = () => {
    if (!profile) return;
    const filled = structuredClone(q);
    fillSeller(filled, profile);
    edit(order => fillSeller(order, profile));
    notify({
      text: '已重新填入公司资料', actionLabel: '撤销',
      onAction: () => {
        let bankEdited = false;
        edit(order => { bankEdited = undoSellerFill(order, q, filled); });
        if (bankEdited) notify('已撤销重填。已保留您修改过的收款资料。');
      },
    });
  };
  return <>
    <Panel title="卖方" note="只改这张订单。新建订单从“设置 · 公司资料”带入卖方资料，要长期修改请到那里改。">
      {profile && <div className="row-actions seller-presets"><Btn quiet onClick={fill}>重新填入公司资料</Btn></div>}
      <div className="form-grid two">
        {sellerLabels.map(([k, label]) => <Input key={k} label={label} required={k === 'name'} value={q.company[k]} onChange={v => edit(x => { x.company[k] = v; })}/>)}
        {foreignLabels.map(([k, label]) => <Input key={k} label={label} value={q.company[k] ?? ''} onChange={v => edit(x => { x.company[k] = v; })}/>)}
        <Input label={d.seller === 'huawang' ? '企业注册号' : '统一社会信用代码'} value={d.sellerRegistration} onChange={v => editDoc(x => (x.sellerRegistration = v))}/>
      </div>
    </Panel>
    <StageLater q={q} stage="deal" what="收款银行" open={!!q.companyTemplate && !d.bank}>
      <Panel title="收款银行" note="印在形式发票和商业发票上。">
        {q.companyTemplate && !d.bank && <p className="validation" role="alert">请选择一个可用的收款账号。</p>}
        {q.companyTemplate && !!profile?.banks?.some(b => !b.disabled) && <Select label="选用公司收款账号" value="" onChange={id => {
          const selected = profile.banks?.find(b => b.id === id && !b.disabled);
          if (selected) editDoc(x => { x.bank = bankDetails(selected); });
        }}>
          <option value="">选择账号</option>
          {profile.banks.filter(b => !b.disabled).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>}
        <div className="form-grid two">
          {(Object.keys(bankLabels) as (keyof BankInfo)[]).map(k => (
            <Input key={k} label={bankLabels[k]} value={d.bank?.[k] ?? ''} onChange={v => editDoc(x => { if (x.bank || v.trim()) (x.bank ??= emptyBank())[k] = v; })}/>
          ))}
        </div>
      </Panel>
    </StageLater>
    <RequiredFields.Provider value={{}}>
      <Panel title="当地联系方" note="只印在报价单抬头，没填就不印。">
        <div className="form-grid two">
          <Input label="公司名称" value={q.company.partner} onChange={v => edit(x => { x.company.partner = v; })}/>
          <Input label="地址" value={q.company.partnerAddress} onChange={v => edit(x => { x.company.partnerAddress = v; })}/>
        </div>
      </Panel>
    </RequiredFields.Provider>
  </>;
}

export function BuyerStep({q, edit, editDoc}: StepProps) {
  const d = q.doc!;
  // During the quote, address and tax number wait in a folded block; they stay findable for any document.
  const later = phase4.enabled && orderStage(q) === 'quote';
  const address = <Input label="地址" value={d.buyerAddress} onChange={v => editDoc(x => (x.buyerAddress = v))}/>;
  const registration = <Input label="税号 / 注册号" value={d.buyerRegistration} onChange={v => editDoc(x => (x.buyerRegistration = v))}/>;
  return <>
    <Panel title="买方">
      {phase3.enabled && <OrderCustomerBar q={q} edit={edit}/>}
      <div className="form-grid two">
        <Input label="买方名称" required value={q.customer} onChange={v => edit(x => (x.customer = v))}/>
        {!later && address}
        <Input label="联系人" value={q.customerContact} onChange={v => edit(x => (x.customerContact = v))}/>
        <Input label="电话" value={q.phone} onChange={v => edit(x => (x.phone = v))}/>
        {!later && registration}
      </div>
      {later && <StageLater q={q} stage="deal" what="地址、税号" open={!!(d.buyerAddress.trim() || d.buyerRegistration.trim())}>
        <div className="form-grid two">{address}{registration}</div>
      </StageLater>}
    </Panel>
    <Panel title="订单">
      <div className="form-grid two">
        <Input label="订单编号" value={q.number} onChange={v => edit(x => (x.number = v))}/>
        <Input label="订单日期" type="date" value={q.date} onChange={v => edit(x => (x.date = v))}/>
      </div>
    </Panel>
  </>;
}
