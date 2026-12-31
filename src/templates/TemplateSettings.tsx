import {useEffect, useMemo, useRef, useState} from 'react';
import {ArrowCounterClockwise, CheckCircle, FileArrowUp, MagnifyingGlassPlus, PencilSimple, Prohibit} from '@phosphor-icons/react';
import {LinearCopyIcon, LinearEyeIcon, LinearLayoutIcon} from '../shared/LinearIcons';
import {useSession} from '../shared/Accounts';
import {useConfirmDiscard} from '../shared/UnsavedChanges';
import {languageNames} from '../companies';
import {companyTemplateProblems, companyTemplatesFor, copyCompanyTemplate, presetCompanyTemplates, saveCompanyTemplate, setCompanyTemplateDisabled, setDefaultCompanyTemplate} from '../company-templates';
import {useCompany} from '../shared/current-company';
import type {CompanyTemplate, Data} from '../domain';
import {buildBrowserTemplatePreviewHtml, canRenderBrowserSandboxPreview} from '../template-browser-preview';
import {useStore} from '../shared/store-context';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {Btn} from '../shared/ui';
import {TemplateEditor} from './TemplateEditor';
import {TemplateImportModal} from './TemplateImportModal';
import {TemplatePreviewModal} from './TemplatePreviewModal';
import {fetchTemplatePreviewImages, templateAccentApplicable, templateCoverUrl, templateDefaultLanguage, templateDocSummary, templateKindLabel, templatePrimaryDoc} from './thumbnails';

const presets = presetCompanyTemplates();

function TemplateCover({template, alt}: {template: CompanyTemplate; alt: string}) {
  const primaryDoc = templatePrimaryDoc(template);
  const directUrl = templateCoverUrl(template, primaryDoc, 'thumb');
  const isSandbox = !directUrl && canRenderBrowserSandboxPreview(template, primaryDoc);
  const sandboxHtml = useMemo(() => {
    if (!isSandbox) return '';
    try { return buildBrowserTemplatePreviewHtml(template, primaryDoc, templateDefaultLanguage(template, primaryDoc)); }
    catch { return ''; }
  }, [isSandbox, template, primaryDoc]);
  const [lazyUrl, setLazyUrl] = useState<string | undefined>(), [failed, setFailed] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFailed(false);
    if (directUrl || isSandbox) { setLazyUrl(undefined); return; }
    const el = hostRef.current;
    if (!el) return;
    let active = true;
    const controller = new AbortController();
    const load = () => {
      fetchTemplatePreviewImages(template, primaryDoc, templateDefaultLanguage(template, primaryDoc), controller.signal)
        .then(pages => { if (active && pages[0]?.src) setLazyUrl(pages[0].src); })
        .catch(() => { if (active && !controller.signal.aborted) setFailed(true); });
    };
    if (typeof IntersectionObserver === 'undefined') { load(); return () => { active = false; controller.abort(); }; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { observer.disconnect(); load(); }
    }, {rootMargin: '120px'});
    observer.observe(el);
    return () => { active = false; observer.disconnect(); controller.abort(); };
  }, [directUrl, isSandbox, template, primaryDoc]);

  const src = directUrl ?? lazyUrl;
  return <div ref={hostRef} className="tpl-cover-frame">
    {sandboxHtml ? <iframe sandbox="" srcDoc={sandboxHtml} tabIndex={-1} aria-hidden="true" title={alt} className="tpl-cover-iframe"/>
      : src && !failed ? <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)}/>
      : failed ? <div className="tpl-cover-fallback" aria-hidden><span className="tpl-fallback-line is-title"/><span className="tpl-fallback-line"/><span className="tpl-fallback-grid"/><small>预览加载失败</small></div>
      : <div className="tpl-cover-skeleton" aria-hidden/>}
  </div>;
}

export function TemplateSettings({onCompanyDetails}: {onCompanyDetails?: () => void}) {
  const {user} = useSession();
  const {data, setData, flush, notify} = useStore();
  const {company} = useCompany();
  const confirmDiscard = useConfirmDiscard();
  const confirmDiscardRef = useRef(confirmDiscard);
  confirmDiscardRef.current = confirmDiscard;
  const [editing, setEditing] = useState<{draft: CompanyTemplate; locked: boolean; existing: boolean} | null>(null);
  const [previewing, setPreviewing] = useState<{template: CompanyTemplate; preset: boolean} | null>(null);
  const submitted = useRef<CompanyTemplate | undefined>(undefined);
  const [busy, setBusy] = useState(false), [importing, setImporting] = useState(false);
  const templates = companyTemplatesFor(data, company.id);
  const templatesRef = useRef(templates);
  templatesRef.current = templates;
  const admin = user.role === 'admin';
  const activeTemplates = templates.filter(t => !t.disabled).sort((a, b) => (a.id === company.defaultTemplateId ? -1 : b.id === company.defaultTemplateId ? 1 : 0));
  const disabledTemplates = templates.filter(t => t.disabled);
  const orderedPresets = [...presets.slice(2), ...presets.slice(0, 2)];

  async function save(change: (d: Data) => Data, message: string, action?: {label: string; run: () => void}) {
    setBusy(true);
    try {
      setData(change);
      const ok = await flush();
      if (ok) notify(action ? {text: message, actionLabel: action.label, onAction: action.run} : message);
      else notify({text: '还没有保存成功，请先查看页面上方的提示。', kind: 'error'});
      return ok;
    } finally {
      setBusy(false);
    }
  }

  function openEditor(t: CompanyTemplate, preset: boolean) {
    submitted.current = undefined; setPreviewing(null);
    setEditing({draft: t, locked: preset || !admin, existing: !preset});
  }

  function uniqueTemplateName(baseName: string, preferExact = false) {
    const trimmed = baseName.trim() || '新模板';
    if (preferExact && !templates.some(t => t.name === trimmed)) return trimmed;
    const base = preferExact ? trimmed : `${trimmed}（复制）`;
    let name = base, number = 2;
    while (templates.some(t => t.name === name)) name = `${base} ${number++}`;
    return name;
  }

  function copy(source: CompanyTemplate, direct = false) {
    const name = uniqueTemplateName(source.name, false);
    submitted.current = undefined;
    const draft = copyCompanyTemplate(source, company.id, name);
    setPreviewing(null);
    if (direct) {
      draft.logo ||= company.logo;
      void save(d => saveCompanyTemplate(d, draft), `已复制「${draft.name}」到本公司。`, {
        label: '去修改',
        run: () => void (async () => {
          if (!(await confirmDiscardRef.current())) return;
          const latest = templatesRef.current.find(item => item.id === draft.id) ?? {...draft, revision: 1};
          submitted.current = undefined; setPreviewing(null);
          setEditing({draft: latest, locked: false, existing: true});
        })(),
      });
    } else {
      setEditing({draft, locked: false, existing: false});
    }
  }

  function enablePresetAsDefault(source: CompanyTemplate) {
    const name = uniqueTemplateName(source.name, true);
    submitted.current = undefined;
    const draft = copyCompanyTemplate(source, company.id, name);
    draft.logo ||= company.logo;
    setPreviewing(null);
    void save(
      d => setDefaultCompanyTemplate(saveCompanyTemplate(d, draft), company.id, draft.id),
      `已启用「${draft.name}」并设为默认模板。`,
      {
        label: '去修改',
        run: () => void (async () => {
          if (!(await confirmDiscardRef.current())) return;
          const latest = templatesRef.current.find(item => item.id === draft.id) ?? {...draft, revision: 1};
          submitted.current = undefined; setPreviewing(null);
          setEditing({draft: latest, locked: false, existing: true});
        })(),
      },
    );
  }

  if (editing) {
    return <TemplateEditor key={editing.draft.id} initial={editing.draft} company={company} locked={editing.locked} isNew={!editing.existing && !editing.locked}
      onClose={() => setEditing(null)} onCompanyDetails={onCompanyDetails}
      validate={draft => {
        const current = templates.find(t => t.id === draft.id);
        if (editing.existing && current?.revision !== editing.draft.revision && JSON.stringify(current) !== JSON.stringify(submitted.current)) {
          return '这份模板刚被别人改过，请返回列表后再打开。';
        }
        return companyTemplateProblems(draft, company, templates)[0];
      }}
      onSave={async (draft, message) => {
        const ok = await save(d => { const next = saveCompanyTemplate(d, draft); submitted.current = next.companyTemplates?.find(t => t.id === draft.id); return next; }, '模板已保存。' + message);
        if (ok) setEditing(null);
        return ok;
      }}/>;
  }

  function renderCard(t: CompanyTemplate, preset: boolean) {
    const isDefault = !preset && t.id === company.defaultTemplateId;
    const custom = t.customTemplate;
    return <article key={t.id} className={`tpl-card${isDefault ? ' is-default' : ''}${t.disabled ? ' is-disabled' : ''}`}>
      <button type="button" className="tpl-card-stage" onClick={() => setPreviewing({template: t, preset})} aria-label={`查看「${t.name}」高清样张`}>
        <div className="tpl-card-badges">
          <div className="tpl-card-badges-left">
            {isDefault && <span className="tpl-pill is-brand">默认</span>}
            {t.disabled && <span className="tpl-pill is-muted">已停用</span>}
          </div>
          <span className="tpl-pill is-subtle">{templateKindLabel(t)}</span>
        </div>
        <TemplateCover template={t} alt={`${t.name} 样张预览`}/>
        <span className="tpl-stage-zoom" aria-hidden><MagnifyingGlassPlus size={14}/>查看大图</span>
      </button>
      <div className="tpl-card-body">
        <div className="tpl-card-title-row">
          <h4 title={t.name}>{t.name}</h4>
          {templateAccentApplicable(t) && <span className="tpl-accent-dot" style={{backgroundColor: t.accent}} title={`主色 ${t.accent}`} aria-hidden/>}
        </div>
        <p className="tpl-card-meta">
          <span>{templateDocSummary(t)}</span>
          {!preset && <span>· {languageNames[t.language] ?? t.language}</span>}
          {custom?.bilingualLabels && <span>· 双语标签</span>}
        </p>
      </div>
      <div className="tpl-card-actions">
        {preset ? <>
          <div className="tpl-card-actions-main">
            <Btn quiet onClick={() => setPreviewing({template: t, preset})}><LinearEyeIcon size={14}/>看样张</Btn>
            {admin && <Btn primary disabled={busy} onClick={() => enablePresetAsDefault(t)}><CheckCircle size={15} aria-hidden/>启用并设为默认</Btn>}
          </div>
          {admin && <div className="tpl-card-actions-sub">
            <Btn quiet disabled={busy} onClick={() => copy(t, true)}><LinearCopyIcon size={14}/>复制到本公司</Btn>
          </div>}
        </> : <>
          <div className="tpl-card-actions-main">
            <Btn onClick={() => openEditor(t, false)}>{admin ? <PencilSimple size={15} aria-hidden/> : <LinearEyeIcon size={14}/>}{admin ? '修改' : '查看'}</Btn>
            {admin && !isDefault && !t.disabled && <Btn quiet disabled={busy} onClick={() => void save(d => setDefaultCompanyTemplate(d, company.id, t.id), `已将「${t.name}」设为默认模板。`)}><CheckCircle size={15} aria-hidden/>设为默认</Btn>}
          </div>
          {admin && <div className="tpl-card-actions-sub">
            <Btn quiet disabled={busy} onClick={() => copy(t, false)} title="复制一份再改"><LinearCopyIcon size={14}/>复制</Btn>
            {!isDefault && <Btn quiet disabled={busy} onClick={() => void save(d => setCompanyTemplateDisabled(d, t, !t.disabled), t.disabled ? `已恢复「${t.name}」。` : `已停用「${t.name}」。`)} title={t.disabled ? '恢复使用此模板' : '停用此模板'}>
              {t.disabled ? <ArrowCounterClockwise size={15} aria-hidden/> : <Prohibit size={15} aria-hidden/>}{t.disabled ? '恢复' : '停用'}
            </Btn>}
          </div>}
        </>}
      </div>
    </article>;
  }

  const livePreviewTemplate = previewing ? (previewing.preset ? previewing.template : (templates.find(t => t.id === previewing.template.id) ?? previewing.template)) : null;

  return <section className="panel template-management tpl-gallery-panel">
    <header className="tpl-header">
      <div className="tpl-header-text">
        <LinearLayoutIcon size={16} />
        <h2>模板管理</h2>
      </div>
      <div className="row-actions">
        {admin && <Btn primary disabled={busy} onClick={() => setImporting(true)}><FileArrowUp size={16} aria-hidden/>导入现有文件变模板</Btn>}
        <ShellRightPanelToggle placement="header"/>
      </div>
    </header>
    <div className="tpl-section">
      <div className="tpl-section-head"><h3>本公司模板</h3><span className="tpl-section-count">{activeTemplates.length} 套启用中</span></div>
      <div className="tpl-grid">{activeTemplates.map(t => renderCard(t, false))}</div>
      {disabledTemplates.length > 0 && <details className="tpl-disabled-group">
        <summary><span>已停用的模板</span><span className="tpl-disabled-count">{disabledTemplates.length} 套</span></summary>
        <div className="tpl-grid tpl-disabled-grid">{disabledTemplates.map(t => renderCard(t, false))}</div>
      </details>}
    </div>
    <div className="tpl-section tpl-section-presets">
      <div className="tpl-section-head"><h3>内置模板中心</h3><span className="tpl-section-count">{orderedPresets.length} 套内置</span></div>
      <div className="tpl-grid">{orderedPresets.map(t => renderCard(t, true))}</div>
    </div>
    {previewing && livePreviewTemplate && <TemplatePreviewModal template={livePreviewTemplate} isPreset={false}
      isDefault={!previewing.preset && livePreviewTemplate.id === company.defaultTemplateId} canEdit={admin} busy={busy}
      onClose={() => setPreviewing(null)}
      onEdit={!previewing.preset ? () => openEditor(livePreviewTemplate, false) : (admin ? () => copy(livePreviewTemplate, false) : undefined)}
      onCopy={admin ? () => copy(livePreviewTemplate, true) : undefined}
      onSetDefault={admin && (previewing.preset || (livePreviewTemplate.id !== company.defaultTemplateId && !livePreviewTemplate.disabled))
        ? () => {
          if (previewing.preset) enablePresetAsDefault(livePreviewTemplate);
          else void save(d => setDefaultCompanyTemplate(d, company.id, livePreviewTemplate.id), `已将「${livePreviewTemplate.name}」设为默认模板。`);
        } : undefined}/>}
    {importing && <TemplateImportModal key={company.id} companyId={company.id} onClose={() => setImporting(false)} onSave={async draft => {
      const problem = companyTemplateProblems(draft, company, templates)[0];
      if (problem) return problem;
      const ok = await save(d => saveCompanyTemplate(d, draft), `已保存导入模板「${draft.name}」。`);
      if (ok) { setImporting(false); return undefined; }
      return '模板还没有保存，请重试。';
    }}/>}
  </section>;
}
