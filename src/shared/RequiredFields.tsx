import {createContext, useContext, useState, type ReactNode} from 'react';
import type {DocType} from '../domain';
export const RequiredFields = createContext<Record<string, DocType[]> | null>(null);
const names: Record<DocType, string> = {quotation: '报价单', proforma: '形式发票', contract: '合同', commercial: '发票', packing: '装箱单'};
export function useRequirement(key: string) {
  const rules = useContext(RequiredFields);
  return {active: rules !== null, docs: rules?.[key] ?? []};
}
export function RequiredMark({docs}: {docs: DocType[]}) {
  return docs.includes('quotation') ? <b className="required"> *</b> : <>{docs.map(doc => <small className="required-doc" key={doc}>{names[doc]}必填</small>)}</>;
}
export function RequiredControl({label, docs, children, className = '', field}: {label: string; docs: DocType[]; children: ReactNode; className?: string; field?: string}) {
  const [empty, setEmpty] = useState(false);
  return <label className={`form-field ${className}`} data-field={field} onBlur={e => {const input = e.target as unknown as HTMLInputElement; setEmpty(!input.value?.trim());}} onChange={() => setEmpty(false)}><span>{label}<RequiredMark docs={docs}/></span>{children}{empty && !!docs.length && <small className="required-error">生成{names[docs.includes('quotation') ? 'quotation' : docs[0]]}需要{label}</small>}</label>;
}
export function RequiredHint() { return <p className="order-note">带 * 的是生成报价单必须填的；标了“合同必填”的只在生成合同时需要。</p>; }
