import {RequiredFields} from '../shared/RequiredFields';
import {orderCompany} from '../companies';
import {bankDetails, emptyBank, fillSeller} from '../documents';
import type {BankInfo, Company} from '../domain';
import {phase3, phase4} from '../features';
import {useStore} from '../shared/store-context';
import {Btn, HelpTip, Input, Select} from '../shared/ui';
import {OrderCustomerBar} from './OrderCustomer';
import {Panel, StageLater, type StepProps} from './OrderForm';
import {undoSellerFill} from './interactions';
import {orderStage} from './stage';

const sellerLabels: [keyof Pick<Company, 'name' | 'address' | 'contact' | 'phone' | 'zalo' | 'email'>, string][] = [
  ['name', '公司名称'], ['address', '地址'], ['contact', '联系人'], ['phone', '电话'], ['zalo', 'Zalo'], ['email', '电子邮箱'],
];
const foreignLabels: [keyof Pick<Company, 'nameEn' | 'addressEn'>, string][] = [['nameEn', '英文名称'], ['addressEn', '英文地址']];
const bankPairs: [keyof BankInfo, string][] = [
  ['beneficiary', '收款人户名'],
  ['account', '银行账号'],
  ['bank', '开户银行'],
  ['swift', 'SWIFT'],
];

export function SellerStep({q, edit, editDoc}: StepProps) {
  const {data, notify} = useStore();
  const d = q.doc!;
  const profile = orderCompany(data, q);
  const stage = phase4.enabled ? orderStage(q) : undefined;
  const bankFolded = stage === 'quote';
  const activeBanks = profile?.banks?.filter(b => !b.disabled) ?? [];
  const bankMissingAtDeal = !!q.companyTemplate && !d.bank && !bankFolded;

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

  const bankContent = (
    <>
      {bankMissingAtDeal && (
        <p className="order-inline-notice" role="status">
          {activeBanks.length > 0 ? '请选择常用收款账号或手动填写。' : '请填写收款账号信息。'}
        </p>
      )}
      <div className="form-grid two">
        {q.companyTemplate && activeBanks.length > 0 && (
          <Select
            className="span-2"
            label="选用公司收款账号"
            value=""
            onChange={id => {
              const selected = activeBanks.find(b => b.id === id);
              if (selected) editDoc(x => { x.bank = bankDetails(selected); });
            }}
          >
            <option value="">选择账号</option>
            {activeBanks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        {bankPairs.map(([k, label]) => (
          <Input
            key={k}
            label={label}
            value={d.bank?.[k] ?? ''}
            onChange={v => editDoc(x => { if (x.bank || v.trim()) (x.bank ??= emptyBank())[k] = v; })}
          />
        ))}
        <Input
          className="span-2"
          label="银行地址"
          value={d.bank?.bankAddress ?? ''}
          onChange={v => editDoc(x => { if (x.bank || v.trim()) (x.bank ??= emptyBank()).bankAddress = v; })}
        />
        <Input
          className="span-2"
          label="收款人地址（选填）"
          value={d.bank?.beneficiaryAddress ?? ''}
          onChange={v => editDoc(x => {
            if (v) (x.bank ??= emptyBank()).beneficiaryAddress = v;
            else if (x.bank) delete x.bank.beneficiaryAddress;
          })}
        />
      </div>
    </>
  );

  return (
    <div className="order-seller-stack">
      <div className="order-band">
        <div className="order-band-head">
          <span className="order-band-kicker">
            卖方信息
            <HelpTip text="只改这张订单。新建订单从“设置 · 公司资料”带入卖方资料，要长期修改请到那里改。"/>
          </span>
          {profile && <Btn quiet onClick={fill}>重新填入公司资料</Btn>}
        </div>
        <div className="form-grid two">
          {sellerLabels.map(([k, label]) => (
            <Input
              key={k}
              label={label}
              required={k === 'name'}
              value={q.company[k]}
              onChange={v => edit(x => { x.company[k] = v; })}
            />
          ))}
          <Input
            label="WhatsApp"
            value={q.company.whatsapp ?? ''}
            onChange={v => edit(x => { if (v) x.company.whatsapp = v; else delete x.company.whatsapp; })}
          />
          {foreignLabels.map(([k, label]) => (
            <Input
              key={k}
              label={label}
              value={q.company[k] ?? ''}
              onChange={v => edit(x => { x.company[k] = v; })}
            />
          ))}
          <Input
            className="span-2"
            label={d.seller === 'huawang' ? '企业注册号' : '统一社会信用代码'}
            value={d.sellerRegistration}
            onChange={v => editDoc(x => (x.sellerRegistration = v))}
          />
        </div>
      </div>

      <StageLater q={q} stage="deal" what="收款银行">
        <Panel bare title={bankFolded ? undefined : '收款银行'} tip={bankFolded ? undefined : '印在形式发票和商业发票上。'}>
          {bankContent}
        </Panel>
      </StageLater>

      <RequiredFields.Provider value={{}}>
        <Panel bare title="当地联系方" tip="只印在报价单抬头，没填就不印。">
          <div className="form-grid two">
            <Input label="公司名称" value={q.company.partner} onChange={v => edit(x => { x.company.partner = v; })}/>
            <Input label="地址" value={q.company.partnerAddress} onChange={v => edit(x => { x.company.partnerAddress = v; })}/>
          </div>
        </Panel>
      </RequiredFields.Provider>
    </div>
  );
}

export function BuyerStep({q, edit, editDoc}: StepProps) {
  const d = q.doc!;
  // During the quote, address and tax number wait in a folded block; they stay findable for any document.
  const later = phase4.enabled && orderStage(q) === 'quote';
  const address = <Input className="span-2" label="地址" value={d.buyerAddress} onChange={v => editDoc(x => (x.buyerAddress = v))}/>;
  const registration = <Input label="税号 / 注册号" value={d.buyerRegistration} onChange={v => editDoc(x => (x.buyerRegistration = v))}/>;
  return (
    <>
      <Panel title="买方">
        {phase3.enabled && <OrderCustomerBar q={q} edit={edit}/>}
        <div className="form-grid two">
          <Input label="买方名称" required value={q.customer} onChange={v => edit(x => (x.customer = v))}/>
          <Input label="联系人" value={q.customerContact} onChange={v => edit(x => (x.customerContact = v))}/>
          <Input label="电话" value={q.phone} onChange={v => edit(x => (x.phone = v))}/>
          <Input label="邮箱" type="email" value={d.buyerEmail ?? ''} onChange={v => editDoc(x => { if (v) x.buyerEmail = v; else delete x.buyerEmail; })}/>
          {!later && registration}
          {!later && address}
        </div>
        {later && (
          <StageLater q={q} stage="deal" what="地址、税号" open={!!(d.buyerAddress.trim() || d.buyerRegistration.trim())}>
            <div className="form-grid two">
              {registration}
              {address}
            </div>
          </StageLater>
        )}
      </Panel>
      <Panel title="订单">
        <div className="form-grid two">
          <Input label="订单编号" value={q.number} onChange={v => edit(x => (x.number = v))}/>
          <Input label="订单日期" type="date" value={q.date} onChange={v => edit(x => (x.date = v))}/>
        </div>
      </Panel>
    </>
  );
}
