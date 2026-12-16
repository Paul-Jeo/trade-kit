import {useRef, useState} from 'react';
import {Calculator, Copy} from '@phosphor-icons/react';
import {currencyNames} from '../domain';
import {Btn, Modal} from '../shared/ui';
import {estimatePrice, initialEstimate} from './price-estimate';

export function PriceEstimator() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState(initialEstimate);
  const [feedback, setFeedback] = useState('');
  const copyVersion = useRef(0);
  const invalidateCopy = () => {
    copyVersion.current++;
    setFeedback('');
  };
  const result = estimatePrice(input);
  const {costCurrency, currency} = input;
  const unit = input.unit.trim() || '单位';
  const update = (field: keyof typeof input, value: string) => {
    invalidateCopy();
    setInput({...input, ...(field === 'currency' ? {rate: '', ceiling: ''} : {}),
      ...(field === 'costCurrency' ? {rate: '', cost: ''} : {}), [field]: value});
  };
  const number = (field: 'cost' | 'markup' | 'quantity' | 'rate' | 'ceiling', label: string, placeholder = '') =>
    <label className={`form-field estimate-${field}`}><span>{label}</span>
      <input inputMode="decimal" data-dialog-focus={field === 'cost' ? true : undefined} value={input[field]}
        aria-invalid={result.field === field && !!input[field].trim()} placeholder={placeholder} onChange={event => update(field, event.target.value)}/>
    </label>;
  const currencyField = (field: 'costCurrency' | 'currency', label: string) =>
    <label className="form-field"><span>{label}</span><select value={input[field]} onChange={event => update(field, event.target.value)}>
      {Object.entries(currencyNames).map(([code, name]) => <option value={code} key={code}>{name}</option>)}
    </select></label>;
  const copy = async () => {
    if (result.error) return;
    invalidateCopy();
    const version = copyVersion.current;
    const amount = `${currency} ${result.total}`;
    try {
      await navigator.clipboard.writeText(amount);
      if (version === copyVersion.current) setFeedback(`已复制合计 ${amount}`);
    } catch {
      if (version === copyVersion.current) setFeedback('未能复制，请手动选择合计金额');
    }
  };
  return <div className="internal-only">
    <Btn onClick={() => setOpen(true)}><Calculator size={16} aria-hidden/>价格试算</Btn>
    {open && <Modal title="价格试算" subtitle="按成本加价，不自动计入运费、保险或税费。结果不会写入产品或订单。" onClose={() => { invalidateCopy(); setOpen(false); }}>
      <div className="estimate-fields">
        {currencyField('costCurrency', '成本币种')}
        {currencyField('currency', '报价币种')}
        {costCurrency !== currency && number('rate', `汇率 · 1 ${currency} 等于多少 ${costCurrency}`)}
        {number('cost', `单位成本 (${costCurrency})`)}
        {number('markup', '成本加价率 (%)', '0')}
        <label className="form-field"><span>计价单位</span><input maxLength={16} value={input.unit} placeholder="件、kg、W" onChange={event => update('unit', event.target.value)}/></label>
        {number('quantity', '数量', '1')}
        {number('ceiling', `单价上限 (${currency})`, '可选')}
      </div>
      <div className="estimate-summary" role="status">
        {result.error || <>
          参考单价 · {currency} / {unit}
          <strong>{result.unitPrice}</strong>
          合计（{input.quantity.trim() || '1'} {unit}）{currency} {result.total}
          {result.overLimit !== null && <div className={result.overLimit ? 'estimate-limit over-limit' : 'estimate-limit'}>
            {result.overLimit ? '超出单价上限' : '未超单价上限'} · <span>{result.maxMarkup?.endsWith('%') ? '最高加价率 ' : ''}{result.maxMarkup}</span>
          </div>}
        </>}
      </div>
      <div className="modal-actions estimate-actions">
        <span role="status">{feedback}</span>
        <Btn quiet onClick={() => { invalidateCopy(); setInput(initialEstimate); }}>重置</Btn>
        <Btn primary disabled={!!result.error} onClick={copy}><Copy size={15} aria-hidden/>复制合计</Btn>
      </div>
    </Modal>}
  </div>;
}
