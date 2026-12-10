import {useEffect, useState} from 'react';
import {customTemplateFor, docTypes, factoryTemplates, presetCompanyTemplates} from './company-templates';
import {languageNames, layoutLanguages} from './companies';
import {companyDocumentLayout} from './documents';
import {phase2, phase5} from './features';
import {docTypeNames, type CompanyProfile, type CompanyTemplate, type DocType, type Language} from './domain';
import {ImagePicker} from './ImagePicker';
import {PdfPreview} from './PdfPreview';
import {customTemplateLabels, labelLanguages, pendingTemplateLabels, templateDefaultTitles, translateMissingTemplateLabels} from './template-labels';
import {numericIdentity} from './translation-numbers';
import {readableError} from './ui-errors';
import {useUnsavedChanges} from './UnsavedChanges';
import {Badge, Btn, Input, Select, Textarea} from './ui';

const contractTexts = [['place', '签订地点'], ['latePolicy', '逾期付款、逾期交货的处理方式'],
  ['law', '适用法律'], ['forum', '争议处理机构 / 法院']] as const;
const contractNumbers = [['prepayment', '预付款比例 %'], ['inspectionDays', '验收工作日']] as const;
const tradeFields = [['incoterm', '贸易术语'], ['payment', '付款方式'], ['leadTime', '交货期']] as const;
const layoutChoices = ['formal', 'dongming'] as const;

function SamplePreview({template, docType}: {template: CompanyTemplate; docType: DocType}) {
  const [picked, setPicked] = useState<Language | null>(null);
  const [result, setResult] = useState<{input: string; url: string}>(), [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const languages = layoutLanguages(companyDocumentLayout(template, docType) === 'dongming' ? 'dongming' : 'formal');
  const language = docType === 'contract' ? 'vi' : picked && languages.includes(picked) ? picked :
    languages.includes(template.language) ? template.language : languages[0];
  const input = JSON.stringify({template, docType, language});
  useEffect(() => {
    const controller = new AbortController();
    let url = '';
    setError('');
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/template-preview', {
          method: 'POST', headers: {'Content-Type': 'application/json'}, body: input, signal: controller.signal,
        });
        if (!response.ok) {
          const detail = await response.json();
          if (!controller.signal.aborted) setError(readableError(detail.error, '示例预览没有生成，请重试。'));
          return;
        }
        const pdf = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(pdf);
        setResult({input, url});
      } catch {
        if (!controller.signal.aborted) setError('示例预览没有生成，请重试。');
      }
    }, 500);
    return () => { clearTimeout(timer); controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [input, retry]);

  return <aside className="template-example">
    <div className="section-heading"><h3>示例预览</h3>
      {docType === 'contract' ? <Badge>{phase5.enabled ? '中文和外文对照' : '中越对照'}</Badge> :
        <Select label="预览语言" value={language} onChange={v => setPicked(v as Language)}>
          {languages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
        </Select>}
    </div>
    {error ? <div className="validation" role="alert">{error} <Btn onClick={() => setRetry(n => n + 1)}>重试预览</Btn></div> :
      result?.input === input ? <PdfPreview url={result.url} title={docTypeNames[docType] + '示例 PDF'}/> :
        <p className="order-note" role="status">正在准备示例预览…</p>}
  </aside>;
}

export function TemplateEditor({initial, company, locked, isNew, validate, onSave, onClose, onCompanyDetails}: {
  initial: CompanyTemplate; company: CompanyProfile; locked: boolean; isNew: boolean;
  validate: (t: CompanyTemplate) => string | undefined; onSave: (t: CompanyTemplate, message: string) => Promise<boolean>; onClose: () => void;
  onCompanyDetails?: () => void;
}) {
  const [draft, setDraft] = useState(() => structuredClone(initial));
  const [doc, setDoc] = useState<DocType>(initial.customTemplate?.docTypes?.[0] ?? 'quotation');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const dirty = isNew || JSON.stringify(draft) !== JSON.stringify(initial);
  useUnsavedChanges(!locked && dirty);
  const custom = draft.customTemplate;
  const customDocument = customTemplateFor(draft, doc);
  const names = customTemplateLabels(draft);
  const entry = draft.docs[doc];
  const paramSheet = phase2.enabled && doc === 'quotation' && draft.docs.quotation.layout === 'paramSheet';
  const edit = (change: (t: CompanyTemplate) => void) => {
    setDraft(previous => { const next = structuredClone(previous); change(next); return next; });
    setError('');
  };
  const editDoc = (change: (d: typeof entry) => void) => edit(t => change(t.docs[doc]));
  function changeLayout(layout: CompanyTemplate['layout']) {
    edit(t => {
      const presets = presetCompanyTemplates();
      const oldPacking = presets.find(p => p.layout === t.layout)!.docs.packing.columns;
      if (JSON.stringify(t.docs.packing.columns) === JSON.stringify(oldPacking))
        t.docs.packing.columns = presets.find(p => p.layout === layout)!.docs.packing.columns;
      t.layout = layout;
      if (!t.customTemplate && !layoutLanguages(layout).includes(t.language)) t.language = 'zh';
    });
  }
  function move(index: number, offset: number) {
    editDoc(d => {
      const [column] = d.columns.splice(index, 1);
      d.columns.splice(index + offset, 0, column);
    });
  }
  async function translate(save: boolean, name?: string) {
    setError(''); setNotice('');
    const next = {...draft, labels: Object.fromEntries(names.filter(n => Object.hasOwn(draft.labels, n)).map(n => [n, draft.labels[n]]))};
    if (save) {
      const problem = validate(next);
      if (problem) { setError(problem); return; }
      if (Object.entries(next.labels).some(([source, entries]) => Object.values(entries).some(
        l => l.manual && numericIdentity(source) !== numericIdentity(l.text)))) {
        setError('外文名称里的数字和中文不一样，请先改中文原文');
        return;
      }
    }
    setBusy(true);
    try {
      const {labels, message} = await translateMissingTemplateLabels(next, name ? [name] : names);
      next.labels = labels;
      setDraft(next);
      setNotice(message);
      if (save && !(await onSave(next, message))) setError('还没有保存成功，请先查看页面上方的提示。');
    } catch {
      setError('还没有保存成功，请重试。');
    } finally { setBusy(false); }
  }
  return <section className="panel company-template-editor">
    <div className="section-heading"><h2>{locked ? '查看模板' : isNew ? '新建模板' : '修改模板'} · {initial.name}</h2><Btn disabled={busy} onClick={onClose}>{!locked && dirty ? '放弃修改' : '返回'}</Btn></div>
    <div className="template-editor-grid">
      <div>
        <fieldset className="template-fields" disabled={locked || busy}>
          <h3>整套单据</h3>
          {custom && <p className="order-note">{custom.sourceFilename ? '导入自 ' + custom.sourceFilename :
            factoryTemplates[custom.builtinId as keyof typeof factoryTemplates]?.name}
            {' · '}{(custom.docTypes ?? docTypes.filter(type => type !== 'contract')).map(type => docTypeNames[type]).join('、')}</p>}
          <div className="form-grid two">
            <Input label="模板名称" value={draft.name} onChange={v => edit(t => {t.name = v;})}/>
            <Select label={custom ? '其他单据的版式' : '版式'} value={draft.layout} onChange={v => changeLayout(v as CompanyTemplate['layout'])}>
              {layoutChoices.map(l => <option key={l} value={l}>{l === 'formal' ? '正式' : '东明经典'}</option>)}
            </Select>
            <Select label="默认语言" value={draft.language} onChange={v => edit(t => {t.language = v as Language;})}>
              {layoutLanguages(custom ? 'formal' : draft.layout).map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
            </Select>
            <Select label="收款账号" value={draft.bankId} onChange={v => edit(t => {t.bankId = v;})}>
              <option value="">不带入收款账号</option>
              {company.banks?.map(b => <option key={b.id} value={b.id} disabled={b.disabled && b.id !== draft.bankId}>{b.name}{b.disabled ? '（已停用）' : ''}</option>)}
            </Select>
            <Select label="字号" value={draft.layoutOptions.fontSize ?? 'standard'} onChange={v => edit(t => {t.layoutOptions.fontSize = v as CompanyTemplate['layoutOptions']['fontSize'];})}>
              <option value="compact">小</option><option value="standard">标准</option><option value="large">大</option>
            </Select>
            <Select label="页边距" value={draft.layoutOptions.margin ?? 'standard'} onChange={v => edit(t => {t.layoutOptions.margin = v as CompanyTemplate['layoutOptions']['margin'];})}>
              <option value="compact">窄</option><option value="standard">标准</option><option value="wide">宽</option>
            </Select>
            <Select label="纸张方向" value={draft.paper} onChange={v => edit(t => {t.paper = v as CompanyTemplate['paper'];})}>
              <option value="portrait">竖向</option><option value="landscape">横向</option>
            </Select>
            <Input label="单据颜色" type="color" value={draft.accent} onChange={v => edit(t => {t.accent = v;})}/>
          </div>
          <div className="form-field template-logo"><span>公司标志</span><ImagePicker label="公司标志" value={draft.logo} onChange={v => edit(t => {t.logo = v;})}/></div>
          {custom && <><p className="order-note">公司抬头 · {company.name}</p>
            {!locked && onCompanyDetails && <Btn quiet onClick={onCompanyDetails}>去公司资料修改抬头</Btn>}
            {custom.engine === 'html' && <label className="check-field"><input type="checkbox" checked={!!custom.bilingualLabels}
              onChange={e => {const value = e.target.checked; edit(t => {t.customTemplate!.bilingualLabels = value;});}}/> 中外文标签</label>}</>}
        </fieldset>
        <h3>各份单据</h3>
        <div className="order-doc-tabs" role="tablist" aria-label="编辑单据">
          {docTypes.map(t => <button key={t} type="button" role="tab" aria-selected={t === doc} className={t === doc ? 'active' : ''} onClick={() => setDoc(t)}>{docTypeNames[t]}</button>)}
        </div>
        <fieldset className="template-fields" disabled={locked || busy}>
          <Input label="单据标题" placeholder={templateDefaultTitles[doc]} value={entry.title} onChange={v => editDoc(d => {d.title = v;})}/>
          {doc === 'quotation' && phase2.enabled && !customDocument && <Select label="报价单版式" value={paramSheet ? 'paramSheet' : ''} onChange={v => edit(t => {
            if (v === 'paramSheet') t.docs.quotation.layout = 'paramSheet'; else delete t.docs.quotation.layout;
          })}>
            <option value="">产品表（和整套单据一样）</option>
            <option value="paramSheet">参数表（每个产品一块：图片、参数、价格）</option>
          </Select>}
          {paramSheet && !customDocument && <p className="order-note">参数表版式按产品分块排版，不用下面的栏目设置；形式发票等其他单据仍用整套单据的版式。</p>}
          {!paramSheet && !customDocument && !!entry.columns.length && <><h4>产品表栏目</h4><ul className="template-columns">
            {entry.columns.map((column, i) => <li key={column.key}>
              <label><input type="checkbox" aria-label={`显示 ${column.label}`} checked={column.visible} onChange={e => {const value = e.target.checked; editDoc(d => {d.columns[i].visible = value;});}}/> 显示</label>
              <Input label={`栏目名称 ${i + 1}`} value={column.label} onChange={v => editDoc(d => {d.columns[i].label = v;})}/>
              <Btn quiet disabled={i === 0} onClick={() => move(i, -1)} title={`上移 ${column.label}`}>↑</Btn>
              <Btn quiet disabled={i + 1 === entry.columns.length} onClick={() => move(i, 1)} title={`下移 ${column.label}`}>↓</Btn>
            </li>)}
          </ul></>}
          {doc === 'quotation' && <div className="form-grid two">{tradeFields.map(([key, label]) =>
            <Input key={key} label={label} value={draft.trade[key]} onChange={v => edit(t => {t.trade[key] = v;})}/>)}</div>}
          <Textarea label="默认条款和备注（每行一条）" value={entry.terms.join('\n')} onChange={v => editDoc(d => {d.terms = v.split('\n');})}/>
          {doc === 'contract' && <><h4>合同默认值</h4>
            {contractTexts.map(([key, label]) => <div className="form-grid two" key={key}>
              <Input label={label} value={draft.contract[key].zh} onChange={v => edit(t => {t.contract[key].zh = v;})}/>
              <Input label={label + '（越南文）'} value={draft.contract[key].vi} onChange={v => edit(t => {t.contract[key].vi = v;})}/>
            </div>)}
            <div className="form-grid two">{contractNumbers.map(([key, label]) =>
              <Input key={key} label={label} value={draft.contract[key]} onChange={v => edit(t => {t.contract[key] = v;})}/>)}</div>
          </>}
        </fieldset>
        {!!names.length && <details className="order-disclosure template-labels"><summary>外文名称 {labelLanguages.some(l => pendingTemplateLabels(draft, l, names).length) && <Badge>还没翻译</Badge>}</summary>
          <fieldset className="template-fields" disabled={locked || busy}>
            {names.map(name => {
              const translations = Object.hasOwn(draft.labels, name) ? draft.labels[name] : {};
              const missing = labelLanguages.some(l => !translations[l]?.text.trim());
              return <section key={name} className="template-label">
                <div className="section-heading"><h4>{name}</h4>{missing && !locked && <Btn quiet onClick={() => void translate(false, name)}>再翻一次</Btn>}</div>
                <div className="form-grid two">{labelLanguages.map(l => <Input key={l} label={languageNames[l]} value={translations[l]?.text ?? ''}
                  placeholder="还没翻译" hint={translations[l]?.manual ? '手动填写' : undefined} onChange={v => edit(t => {
                    const entries = {...(Object.hasOwn(t.labels, name) ? t.labels[name] : {})};
                    if (v.trim()) entries[l] = {text: v, manual: true}; else delete entries[l];
                    t.labels = {...t.labels, [name]: entries};
                  })}/>)}</div>
              </section>;
            })}
          </fieldset>
        </details>}
        {error && <div className="validation" role="alert">{error}</div>}
        {notice && <p className="order-note" role="status">{notice}</p>}
        {!locked && <div className="settings-save"><span>{dirty ? '有未保存的修改' : ''}</span><Btn primary disabled={busy || !dirty} onClick={() => void translate(true)}>{busy ? '正在处理…' : '保存模板'}</Btn></div>}
      </div>
      <SamplePreview template={draft} docType={doc}/>
    </div>
  </section>;
}
