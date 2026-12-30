import {useContext, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Plus, Trash} from '@phosphor-icons/react';
import {NumberedTerms} from './NumberedTerms';
import {RequiredFields} from '../shared/RequiredFields';
import {currencyNames, docNumberLabels, prepaymentBalance, uid, type DocEntry, type DocType} from '../domain';
import {useStore} from '../shared/store-context';
import {useOrderIssues} from './useOrderIssues';
import {Btn, IconBtn, Input, Select, Textarea} from '../shared/ui';
import {OrderDisclosure, Panel, type StepProps} from './OrderForm';
import {feeBlurValue, feeVisible, tradeDefaultOpen} from './disclosure';
import {restoreAt} from './interactions';
import {filterOrderRequirements, orderRequirements} from './required';
import {stageScopedIssues} from './stage';
import {changeTrade, parseTrade, suggestedTradeCode, switchTrade, tradeCodes, tradeTerm, updateTradeTerm} from './trade';

const chargeNames = {discount: '折扣', freight: '运费', insurance: '保险费'} as const;
const chargeKeys = ['discount', 'freight', 'insurance'] as const;
const contractTip = '请填写所有空白项，并由中越贸易律师核实中国出口与越南本地供货涉及的主体资格、税费、适用法律及争议解决条款。此模板为商务草案，不替代法律意见。';

export function TermsStep({q, edit, editDoc}: StepProps) {
  const {notify} = useStore();
  const issues = stageScopedIssues(q, useOrderIssues(q));
  const d = q.doc!, s = q.schemes[0];
  const trade = parseTrade(d.incoterm ?? '');
  const suggestedTrade = suggestedTradeCode(trade.code, s.freight, s.insurance);
  const [tradeChanged, setTradeChanged] = useState(false);
  const [charges, setCharges] = useState<Set<string>>(() => new Set(chargeKeys.filter(key => feeVisible(s[key]))));
  const chargeIdPrefix = useId();
  const chargesHostRef = useRef<HTMLDivElement>(null);
  const [pendingFocusSelector, setPendingFocusSelector] = useState<string | null>(null);
  const visibleChargeKeys = chargeKeys.filter(key => feeVisible(s[key], charges.has(key)));
  const hiddenChargeKeys = chargeKeys.filter(key => !feeVisible(s[key], charges.has(key)));
  const hasChargeRows = visibleChargeKeys.length > 0 || s.fees.length > 0;
  useLayoutEffect(() => {
    if (!pendingFocusSelector) return;
    const target = chargesHostRef.current?.querySelector<HTMLElement>(pendingFocusSelector);
    if (target) {
      target.focus();
      setPendingFocusSelector(null);
    }
  }, [pendingFocusSelector, charges]);
  const focusChargeTarget = (selector: string) => setPendingFocusSelector(selector);
  const placeField = useRef<HTMLDivElement>(null);
  const setTrade = (value: string) => { setTradeChanged(true); editDoc(x => changeTrade(x, value)); };
  const chooseTrade = (code: string) => {
    const next = switchTrade(d.incoterm ?? '', code);
    setTrade(next.value);
    if (!next.clearPlace) return;
    requestAnimationFrame(() => {
      const field = placeField.current, details = field?.closest('details');
      if (details) details.open = true;
      field?.querySelector('input')?.focus();
    });
  };
  return <>
    <OrderDisclosure className="panel order-panel" area="trade" defaultOpen={tradeDefaultOpen(q, issues)} summary={<>
      <strong>交易条件</strong>
      <span className="disclosure-summary-text">{[q.currency, d.incoterm, d.payment, d.leadTime].filter(Boolean).join(' · ')}</span>
      <span className="disclosure-edit"/>
    </>}>
      <div className="form-grid two">
        <Select label="币种" value={q.currency} onChange={v => edit(x => (x.currency = v))}>
          {Object.entries(currencyNames).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </Select>
        <Select label="贸易术语" value={trade.code} onChange={chooseTrade}>
          {[...tradeCodes, '其他'].map(code => <option key={code}>{code}</option>)}
        </Select>
        {trade.code === '其他'
          ? <Input label="自填贸易术语与地点" value={trade.custom} onChange={setTrade}/>
          : <div ref={placeField}>
              <Input label="地点" placeholder={trade.code === 'EXW' ? '交货地' : trade.code === 'FOB' ? '装运港' : ['CFR', 'CIF'].includes(trade.code) ? '目的港' : '目的地'} value={trade.place} onChange={v => setTrade(`${trade.code} ${v}`)}/>
            </div>}
        <Input label="付款方式" placeholder="例如 T/T，30% 预付" value={d.payment ?? ''} onChange={v => editDoc(x => (x.payment = v))}/>
        <Input label="交货期" placeholder="例如 收到预付款后 25 天" value={d.leadTime ?? ''} onChange={v => editDoc(x => (x.leadTime = v))}/>
        <Input label="付款渠道（选填）" placeholder="例如 Bank transfer." value={d.paymentMethods ?? ''} onChange={v => editDoc(x => { if (v) x.paymentMethods = v; else delete x.paymentMethods; })}/>
        <Input className="span-2" label="交易声明（选填）" placeholder="例如 Buyer And Seller Agree On The Terms Below..." value={d.declaration ?? ''} onChange={v => editDoc(x => { if (v) x.declaration = v; else delete x.declaration; })}/>
      </div>
    </OrderDisclosure>
    <Panel title="折扣与另收费用">
      <div ref={chargesHostRef}>
      {visibleChargeKeys.length > 0 && (
        <div className="order-charge-grid">
          {visibleChargeKeys.map(key => {
            const title = chargeNames[key];
            const inputId = `${chargeIdPrefix}-${key}`;
            return (
              <div
                key={key}
                className="order-charge-field"
                onBlur={e => {
                  const value = s[key] ?? '';
                  if (!e.currentTarget.contains(e.relatedTarget) && value !== feeBlurValue(value)) {
                    setCharges(previous => new Set(previous).add(key));
                    edit(x => { x.schemes[0][key] = feeBlurValue(x.schemes[0][key] ?? ''); });
                  }
                }}
              >
                <div className="order-charge-head">
                  <label htmlFor={inputId}>{`${title}${key === 'discount' ? '金额' : ''}（${q.currency}）`}</label>
                  {key !== 'discount' && <span className="sr-only order-charge-hint">留空则不显示在单据上</span>}
                </div>
                <div className="order-charge-control">
                  <input
                    id={inputId}
                    data-charge-input={key}
                    type="text"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={s[key] ?? ''}
                    onChange={e => {
                      if (!charges.has(key)) setCharges(previous => new Set(previous).add(key));
                      edit(x => (x.schemes[0][key] = e.target.value));
                    }}
                  />
                  <IconBtn
                    label={`清除${title}`}
                    onClick={() => {
                      edit(x => (x.schemes[0][key] = ''));
                      setCharges(previous => { const next = new Set(previous); next.delete(key); return next; });
                      focusChargeTarget(`[data-charge-add="${key}"]`);
                    }}
                  >
                    <Trash size={15} aria-hidden/>
                  </IconBtn>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {suggestedTrade && <div className="row-actions">
        <p className="order-note">已填{[s.freight?.trim() && '运费', s.insurance?.trim() && '保险费'].filter(Boolean).join('和')}，请核对贸易术语和目的港。</p>
        <Btn quiet onClick={() => { chooseTrade(suggestedTrade); notify({text: `贸易术语已改为 ${suggestedTrade}，请填写目的港`, kind: 'info'}); }}>改为 {suggestedTrade}</Btn>
      </div>}
      {s.fees.map((f, i) => (
        <div className="fee-row" key={f.id} onBlur={e => {
          if (!e.currentTarget.contains(e.relatedTarget) && (f.name !== feeBlurValue(f.name) || f.amount !== feeBlurValue(f.amount))) {
            edit(x => { const fee = x.schemes[0].fees.find(fee => fee.id === f.id); if (fee) { fee.name = feeBlurValue(fee.name); fee.amount = feeBlurValue(fee.amount); } });
          }
        }}>
          <Input label={`费用 ${i + 1} 名称`} placeholder="例如 国内物流费" value={f.name} onChange={v => edit(x => (x.schemes[0].fees[i].name = v))}/>
          <Input label={`费用 ${i + 1} 金额`} inputMode="decimal" value={f.amount} onChange={v => edit(x => (x.schemes[0].fees[i].amount = v))}/>
          <IconBtn label={`删除费用 ${i + 1}`} onClick={() => {
            edit(x => { x.schemes[0].fees = x.schemes[0].fees.filter(fee => fee.id !== f.id); });
            notify({text: '已移除费用', actionLabel: '撤销', onAction: () => edit(x => restoreAt(x.schemes[0].fees, f, i))});
          }}><Trash size={15} aria-hidden/></IconBtn>
        </div>
      ))}
      <div className={`order-fee-actions${hasChargeRows ? ' has-rows' : ''}`}>
        {hiddenChargeKeys.map(key => (
          <button
            key={key}
            type="button"
            data-charge-add={key}
            className="btn quiet order-fee-chip"
            onClick={() => {
              setCharges(previous => new Set(previous).add(key));
              focusChargeTarget(`[data-charge-input="${key}"]`);
            }}
          >
            <Plus size={13} aria-hidden/>
            {chargeNames[key]}
          </button>
        ))}
        <Btn quiet className="order-fee-chip" onClick={() => edit(x => x.schemes[0].fees.push({id: uid(), name: '', amount: ''}))}>
          <Plus size={13} aria-hidden/>
          其他费用
        </Btn>
      </div>
      </div>
    </Panel>
    <Panel title="报价单">
      <DocumentFields q={q} doc="quotation" edit={edit} editDoc={editDoc} bare tradeChanged={tradeChanged}/>
    </Panel>
  </>;
}

export function DocumentFields({q, doc, editDoc, bare, tradeChanged = false}: StepProps & {doc: DocType; bare?: boolean; tradeChanged?: boolean}) {
  const {notify} = useStore();
  const d = q.doc!, e = d.docs![doc];
  const editEntry = (fn: (e: DocEntry) => void) => editDoc(x => fn(x.docs![doc]));
  const text = (label: string, key: 'origin' | 'transport' | 'loadingPlace' | 'destination' | 'vehicle' | 'shipDate' | 'place' | 'inspectionDays' | 'law' | 'forum', extra: {type?: string; placeholder?: string; required?: boolean} = {}) => (
    <Input label={label} type={extra.type} placeholder={extra.placeholder} required={extra.required} value={d[key] ?? ''} onChange={v => editDoc(x => { x[key] = v; })}/>
  );
  const known = (key: 'place' | 'latePolicy' | 'law' | 'forum') => {
    const k = d.knownVi?.find(t => t.zh === (d[key] ?? '').trim());
    return k ? <small className="known-vi">越南文（已确认）：{k.vi}</small> : null;
  };
  const inheritedRequirements = useContext(RequiredFields);
  const bareRequirements = useMemo(() => {
    if (!bare) return null;
    return inheritedRequirements ? filterOrderRequirements(inheritedRequirements, doc) : orderRequirements(q, doc);
  }, [bare, inheritedRequirements, q, doc]);
  const prepayment = d.prepayment ?? '';
  const rest = prepaymentBalance(prepayment);
  const balance = rest ? `${rest}%` : '—';
  const headerFields = <div className="form-grid two">
    <Input label={docNumberLabels[doc]} required value={e.number} onChange={v => editEntry(x => (x.number = v))}/>
    <Input label={doc === 'contract' ? '签订日期' : '单据日期'} type="date" required value={e.date} onChange={v => editEntry(x => (x.date = v))}/>
    {e.validUntil !== undefined && <Input label="有效期至" type="date" value={e.validUntil} onChange={v => editEntry(x => (x.validUntil = v))}/>}
    {doc === 'commercial' && text('原产地', 'origin')}
  </div>;
  const header = bareRequirements ? <RequiredFields.Provider value={bareRequirements}>{headerFields}</RequiredFields.Provider> : headerFields;
  const currentTradeTerm = tradeTerm(d.incoterm ?? '');
  const terms = <>
    {doc === 'quotation' && tradeChanged && currentTradeTerm && !e.terms.some(term => term.text === currentTradeTerm) && (
      <p className="order-note">贸易术语已改为 {parseTrade(d.incoterm ?? '').code}，要更新报价备注里的贸易条款吗？<Btn quiet onClick={() => editDoc(updateTradeTerm)}>更新</Btn></p>
    )}
    <NumberedTerms items={e.terms} onChange={items => editEntry(x => (x.terms = items))} onRemove={(item, index) => {
      editEntry(x => { x.terms = x.terms.filter(term => term.id !== item.id); });
      notify({text: '已移除条款', actionLabel: '撤销', onAction: () => editEntry(x => restoreAt(x.terms, item, index))});
    }}/>
  </>;
  if (bare) return <>{header}<h3 className="document-subtitle">报价备注</h3>{terms}</>;
  return <>
    <Panel title="单据编号与日期">{header}</Panel>
    {(doc === 'commercial' || doc === 'packing') && <Panel title="运输信息与唛头" tip="商业发票和装箱单共用这部分内容，在其中一处填写即可。">
      <div className="form-grid two">
        {text('运输方式', 'transport', {placeholder: '例如 陆运'})}
        {text('起运地', 'loadingPlace')}
        {text('目的地', 'destination')}
        {text('车牌号 / 船名航次', 'vehicle')}
        {text('发货日期', 'shipDate', {type: 'date'})}
      </div>
      <Textarea label="唛头" rows={3} value={d.marks ?? ''} onChange={v => editDoc(x => (x.marks = v))}/>
    </Panel>}
    {doc === 'contract' ? <Panel title="合同空白项">
      <div className="form-grid two">
        <div>{text('签订地点', 'place', {required: true})}{known('place')}</div>
        <div><Input label="预付款比例 %" required value={prepayment} onChange={v => editDoc(x => (x.prepayment = v))}/><small className="known-vi">余款比例：{balance}（自动计算）</small></div>
        {text('验收工作日', 'inspectionDays', {required: true})}
      </div>
      <Textarea label="逾期付款、逾期交货的处理方式" rows={2} value={d.latePolicy ?? ''} onChange={v => editDoc(x => (x.latePolicy = v))}/>
      {known('latePolicy')}
      <div className="form-grid two">
        <div>{text('适用法律', 'law', {required: true})}{known('law')}</div>
        <div>{text('争议处理机构 / 法院', 'forum', {required: true})}{known('forum')}</div>
      </div>
      <Textarea label="补充条款（选填）" rows={3} value={d.supplement ?? ''} onChange={v => editDoc(x => (x.supplement = v))}/>
      <p className="contract-note"><b>签署提示：</b>{contractTip}</p>
    </Panel> : <Panel title="备注条款">{terms}</Panel>}
  </>;
}
