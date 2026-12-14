import {useState} from 'react';
import {ArrowLeft} from '@phosphor-icons/react';
import {useUnsavedChanges} from './UnsavedChanges';
import {factoryTemplates} from './company-templates';
import type {CompanyProfile, CompanyTemplate, DocType} from './domain';
import {customTemplateLabels, translateMissingTemplateLabels} from './template-labels';
import {templateKindLabel, templatePrimaryDoc} from './template-thumbnails';
import {LiveTemplateStage} from './templates/TemplatePreview';
import {TemplateBranding, TemplateDefaults, TemplateLayout, TemplateTranslations} from './templates/TemplateSections';
import {numericIdentity} from './translation-numbers';
import {Badge, Btn} from './ui';

export function TemplateEditor({initial, company, locked, isNew, validate, onSave, onClose, onCompanyDetails}: {
  initial: CompanyTemplate; company: CompanyProfile; locked: boolean; isNew: boolean;
  validate: (t: CompanyTemplate) => string | undefined; onSave: (t: CompanyTemplate, message: string) => Promise<boolean>;
  onClose: () => void; onCompanyDetails?: () => void;
}) {
  const [draft, setDraft] = useState(() => structuredClone(initial));
  const [doc, setDoc] = useState<DocType>(() => templatePrimaryDoc(initial));
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const dirty = isNew || JSON.stringify(draft) !== JSON.stringify(initial);
  useUnsavedChanges(!locked && dirty);
  const custom = draft.customTemplate;
  const names = customTemplateLabels(draft);

  const edit = (change: (t: CompanyTemplate) => void) => {
    setDraft(previous => { const next = structuredClone(previous); change(next); return next; });
    setError('');
  };

  async function translate(save: boolean, name?: string) {
    setError(''); setNotice('');
    const next = {...draft, labels: Object.fromEntries(names.filter(n => Object.hasOwn(draft.labels, n)).map(n => [n, draft.labels[n]]))};
    if (save) {
      const problem = validate(next);
      if (problem) { setError(problem); return; }
      if (Object.entries(next.labels).some(([source, entries]) => Object.values(entries).some(l => l.manual && numericIdentity(source) !== numericIdentity(l.text)))) {
        setError('外文名称里的数字和中文不一样，请先改中文原文');
        return;
      }
    }
    setBusy(true);
    try {
      const {labels, message} = await translateMissingTemplateLabels(next, name ? [name] : names);
      next.labels = labels; setDraft(next); setNotice(message);
      if (save && !(await onSave(next, message))) setError('还没有保存成功，请先查看页面上方的提示。');
    } catch {
      setError('还没有保存成功，请重试。');
    } finally {
      setBusy(false);
    }
  }

  const sourceHint = custom
    ? custom.sourceFilename ? `导入自 ${custom.sourceFilename}` : (factoryTemplates[custom.builtinId as keyof typeof factoryTemplates]?.name ?? templateKindLabel(draft))
    : templateKindLabel(draft);
  const fields = {draft, edit, locked, busy};
  return <section className="panel company-template-editor tpl-editor-panel">
    <header className="tpl-editor-topbar">
      <div className="tpl-editor-topbar-left">
        <Btn quiet disabled={busy} onClick={onClose}><ArrowLeft size={16} aria-hidden/>{!locked && dirty ? '放弃修改' : '返回模板管理'}</Btn>
        <div className="tpl-editor-title">
          <h2>{locked ? '查看模板' : isNew ? '新建模板' : '修改模板'}</h2>
          <span className="tpl-editor-source">{sourceHint}</span>
          {!locked && dirty && <Badge>未保存</Badge>}
        </div>
      </div>
      {!locked && <div className="tpl-editor-topbar-actions">
        <Btn primary disabled={busy || !dirty} onClick={() => void translate(true)}>{busy ? '正在保存…' : '保存模板'}</Btn>
      </div>}
    </header>
    {error && <div className="validation tpl-editor-alert" role="alert">{error}</div>}
    {notice && <p className="tpl-editor-notice" role="status">{notice}</p>}
    <div className="tpl-editor-split">
      <div className="tpl-editor-form">
        <TemplateBranding {...fields} company={company} onCompanyDetails={onCompanyDetails}/>
        <TemplateDefaults {...fields} doc={doc} setDoc={setDoc}/>
        <TemplateLayout {...fields}/>
        <TemplateTranslations {...fields} names={names} onTranslate={name => void translate(false, name)}/>
        {!locked && <div className="tpl-editor-bottom-bar">
          <span className="tpl-dirty-hint">{dirty ? '已做修改，点击右侧保存生效' : '当前内容已是最新'}</span>
          <Btn primary disabled={busy || !dirty} onClick={() => void translate(true)}>{busy ? '正在保存…' : '保存模板'}</Btn>
        </div>}
      </div>
      <LiveTemplateStage template={draft} docType={doc}/>
    </div>
  </section>;
}
