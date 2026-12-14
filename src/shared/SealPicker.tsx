import {useEffect, useRef, useState} from 'react';
import {UploadSimple, X} from '@phosphor-icons/react';
import {processSealFile} from './seal-image';
import {readableError} from './ui-errors';
import {sealCompanyId} from '../companies';
import {sealHashForDocument} from './pdf-client';
import {useStore} from './store-context';
import type {CompanyProfile, Quote} from '../domain';

// The company seal. The white background is removed on upload, so the preview shows what prints.
export function SealPicker({value, onChange}: {value: string; onChange: (value: string) => void}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const token = useRef(0);
  useEffect(() => () => { token.current++; }, []);
  async function pick(file?: File) {
    if (!file) return;
    const id = ++token.current; setBusy(true); setError('');
    try { const seal = await processSealFile(file); if (id === token.current) onChange(seal); }
    catch (e) { if (id === token.current) setError(readableError(e instanceof Error ? e.message : '', '印章图片处理失败，请重新选择。')); }
    finally { if (id === token.current) setBusy(false); }
  }
  return <div className="image-picker seal-picker">
    <div className={`image-upload seal-upload ${value ? 'has-image' : ''} ${busy ? 'image-processing' : ''}`}>
      <input ref={input} type="file" aria-label="公司印章" accept="image/png,image/jpeg,image/webp" onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }}/>
      {value ? <img src={value} alt="公司印章（已去掉白底）"/> : <button type="button" onClick={() => input.current?.click()}><UploadSimple size={23}/><span>{busy ? '正在去掉白底…' : '上传印章图片'}</span><small>白底的扫描件或照片都行 · 最大 10 MB</small></button>}
    </div>
    {value && <div className="image-picker-actions">
      <button type="button" className="btn quiet replace-image" disabled={busy} onClick={() => input.current?.click()}>{busy ? '正在去掉白底…' : '替换印章'}</button>
      <button type="button" className="btn quiet danger remove-image" aria-label="移除公司印章" onClick={() => { token.current++; setBusy(false); setError(''); onChange(''); }}><X size={14}/>移除</button>
    </div>}
    {value && !busy && <small className="image-status">格子底的地方就是透明的。底色没去干净的话，换一张底色更白、更清楚的照片。</small>}
    {error && <div className="image-error" role="alert"><span>{error}</span><small>{value ? '原来的印章仍保留。' : '请换一张图片再试。'}</small></div>}
  </div>;
}

// The seal identity the browser expects for this order; undefined while it is being computed.
export function useSealHash(q: Quote): string | undefined {
  const {data} = useStore();
  const companies = data.companies ?? [];
  const id = sealCompanyId(q, companies);
  const seal = companies.find(c => c.id === id)?.seal ?? '';
  const input = `${q.doc?.stamp !== false}|${id}|${seal}`;
  const [result, setResult] = useState<{input: string; hash: string}>();
  useEffect(() => {
    let active = true;
    void sealHashForDocument(q, companies).then(hash => { if (active) setResult({input, hash}); });
    return () => { active = false; };
    // The hash depends only on the stamp choice, the matched company and its seal.
  }, [input]);
  return result?.input === input ? result.hash : undefined;
}

// Why an order will not be stamped, or '' when it will be (or the choice is up to the user).
export function sealNote(q: Quote, companies: readonly CompanyProfile[]): 'none' | 'mismatch' | '' {
  const id = sealCompanyId(q, companies);
  if (!id) return 'mismatch';
  return companies.find(c => c.id === id)?.seal ? '' : 'none';
}
