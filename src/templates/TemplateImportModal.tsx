import {useEffect, useRef, useState} from 'react';
import {FileArrowUp} from '@phosphor-icons/react';
import {nonContractDocTypes} from '../company-templates';
import {docTypeNames, type CompanyTemplate, type DocType} from '../domain';
import {
  templateUploadLimit, templateUploadTooLarge, templateUploadTypes, templateUploadUnsupported,
  type TemplateImportResult,
} from '../template-import';
import {Btn, Input, Modal, Select} from '../shared/ui';
import {readableError} from '../shared/ui-errors';

function readUpload(file: File, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const stop = () => reader.abort();
    signal.addEventListener('abort', stop, {once: true});
    reader.onloadend = () => {
      signal.removeEventListener('abort', stop);
      if (typeof reader.result === 'string') resolve(reader.result.split(',', 2)[1]);
      else reject(new Error('这份文件打不开，请重新选一次。'));
    };
    reader.readAsDataURL(file);
  });
}

export function TemplateImportModal({companyId, onClose, onSave}: {
  companyId: string; onClose: () => void;
  onSave: (template: CompanyTemplate) => Promise<string | undefined>;
}) {
  const [file, setFile] = useState<File>();
  const [name, setName] = useState('');
  const [docType, setDocType] = useState<DocType | 'auto'>('auto');
  const [bilingual, setBilingual] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<TemplateImportResult>();
  const [page, setPage] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  function choose(next?: File) {
    if (!next) return;
    if (!templateUploadTypes.some(ext => next.name.toLowerCase().endsWith(ext))) { setError(templateUploadUnsupported); return; }
    if (next.size > templateUploadLimit) { setError(templateUploadTooLarge); return; }
    if (!next.size) { setError('这份文件是空的，请换一份。'); return; }
    setError('');
    if (!name || name === file?.name.replace(/\.[^.]+$/, '')) setName(next.name.replace(/\.[^.]+$/, '').slice(0, 100));
    setFile(next);
    setResult(undefined);
  }

  async function convert() {
    if (!file || running.current) return;
    if (name.trim().length > 100) { setError('模板名称最多 100 字。'); return; }
    const controller = new AbortController();
    running.current = controller;
    setError('');
    setProgress('正在读取文件…');
    try {
      const dataBase64 = await readUpload(file, controller.signal);
      controller.signal.throwIfAborted();
      setProgress('正在识别版式并生成示例预览，可能需要 10–30 秒…');
      const response = await fetch('/api/template-import', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, signal: controller.signal,
        body: JSON.stringify({filename: file.name, mimeType: file.type, dataBase64, name: name.trim() || undefined, docType,
          bilingualLabels: bilingual, companyId}),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(readableError(body.error, '这份文件还没转成模板，请重试。'));
      if (controller.signal.aborted) return;
      if (typeof body?.template?.name !== 'string' || !Array.isArray(body.fieldMappings) ||
          !Array.isArray(body.previewPages) || !body.previewPages.length || !Array.isArray(body.warnings)) {
        throw new Error('示例预览没有生成，请重试。');
      }
      const converted: TemplateImportResult = body;
      setResult(converted);
      setName(converted.template.name);
      setPage(0);
    } catch (e) {
      if (!controller.signal.aborted) setError(readableError(e instanceof Error ? e.message : '', '这份文件还没转成模板，请重试。'));
    } finally {
      if (running.current === controller) {
        running.current = null;
        setProgress('');
      }
    }
  }

  function stop() {
    running.current?.abort();
    running.current = null;
    setProgress('');
  }

  async function save() {
    if (!result || saving) return;
    if (!name.trim()) { setError('请填写模板名称。'); return; }
    if (name.trim().length > 100) { setError('模板名称最多 100 字。'); return; }
    setError('');
    setSaving(true);
    try {
      const problem = await onSave({...result.template, name: name.trim()});
      if (problem) setError(problem);
    } catch {
      setError('模板还没有保存，请重试。');
    } finally { setSaving(false); }
  }

  return <Modal wide title="导入现有文件变模板" onClose={() => {stop(); onClose();}} closeDisabled={saving}
    className={result ? 'template-import-modal has-preview' : 'template-import-modal'}>
    {!result ? <>
      <div className={dragging ? 'template-drop active' : 'template-drop'}
        onDragOver={e => {e.preventDefault(); if (!progress) setDragging(true);}}
        onDragLeave={e => {if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false);}}
        onDrop={e => {e.preventDefault(); setDragging(false); if (!progress) choose(e.dataTransfer.files[0]);}}>
        <FileArrowUp size={25} aria-hidden/>
        {file ? <strong className="template-filename">{file.name}</strong> : <strong>把单据文件拖到这里</strong>}
        <p>Excel、Word、PDF 或图片，最大 15 MB</p>
        <input ref={picker} type="file" accept={templateUploadTypes.join(',')} hidden
          onChange={e => {choose(e.target.files?.[0]); e.target.value = '';}}/>
        <Btn disabled={!!progress} onClick={() => picker.current?.click()}>{file ? '换一份文件' : '选择文件'}</Btn>
      </div>
      <fieldset className="template-fields template-import-fields" disabled={!!progress}>
        <Input label="模板名称" value={name} onChange={setName}/>
        <Select label="适用单据" value={docType} onChange={v => setDocType(v as DocType | 'auto')}>
          <option value="auto">自动识别（推荐）</option>
          {nonContractDocTypes.map(type => <option key={type} value={type}>{docTypeNames[type]}</option>)}
        </Select>
        <label className="check-field"><input type="checkbox" checked={bilingual} onChange={e => setBilingual(e.target.checked)}/> 中外文标签</label>
      </fieldset>
    </> : <div className="template-import-review">
      <div>
        <fieldset className="template-fields" disabled={saving}>
          <Input label="模板名称" value={name} onChange={setName}/>
        </fieldset>
        <h3>已替换的项目</h3>
        {result.fieldMappings.length > 0 ? <ul className="template-import-mappings">
          {result.fieldMappings.map(({label, originalText, location, placeholder}, i) =>
            <li key={i + placeholder}><strong>{label}</strong>
              {location && <small>{location}</small>}{originalText && <span className="template-old-value">{originalText}</span>}</li>)}
        </ul> : <p className="order-note">请在右侧预览中核对新模板。</p>}
        {!!result.warnings.length && <ul className="template-import-warnings">{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
      </div>
      <div className="template-import-preview">
        <div className="section-heading"><h3>示例预览</h3>{result.previewPages.length > 1 && <div className="row-actions">
          <Btn quiet disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</Btn>
          <span>{page + 1} / {result.previewPages.length}</span>
          <Btn quiet disabled={page + 1 >= result.previewPages.length} onClick={() => setPage(page + 1)}>下一页</Btn>
        </div>}</div>
        {result.previewPages[page] && <img src={result.previewPages[page].src}
          width={result.previewPages[page].width} height={result.previewPages[page].height}
          alt={docTypeNames[result.detectedDocType ?? result.template.customTemplate?.docTypes?.[0] ?? (docType === 'auto' ? 'quotation' : docType)] + '示例预览'}/>}
      </div>
    </div>}
    {error && <p className="validation" role="alert">{error}</p>}
    {progress && <p className="order-note" role="status">{progress}</p>}
    <div className="modal-actions template-import-actions">
      {result ? <><Btn disabled={saving} onClick={() => {setResult(undefined); setError('');}}>返回调整</Btn>
        <Btn primary disabled={saving} onClick={() => void save()}>{saving ? '正在保存…' : '保存到本公司模板库'}</Btn></> :
        progress ? <Btn onClick={stop}>停止转换</Btn> :
          <Btn primary disabled={!file} onClick={() => void convert()}>开始转换</Btn>}
    </div>
  </Modal>;
}
