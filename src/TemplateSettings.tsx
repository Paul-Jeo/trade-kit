import {useRef, useState} from 'react';
import {useSession} from './Accounts';
import {companyTemplateProblems, companyTemplatesFor, copyCompanyTemplate, factoryTemplates, presetCompanyTemplates, saveCompanyTemplate, setCompanyTemplateDisabled, setDefaultCompanyTemplate} from './company-templates';
import {useCompany} from './current-company';
import {docTypeNames, type CompanyTemplate, type Data} from './domain';
import {TemplateEditor} from './TemplateEditor';
import {Badge, Btn} from './ui';
import {useStore} from './store-context';
import {TemplateImportModal} from './TemplateImportModal';

const presets = presetCompanyTemplates();

export function TemplateSettings({onCompanyDetails}: {onCompanyDetails?: () => void}) {
  const {user} = useSession();
  const {data, setData, flush, notify} = useStore();
  const {company} = useCompany();
  const [editing, setEditing] = useState<{draft: CompanyTemplate; locked: boolean; existing: boolean} | null>(null);
  const submitted = useRef<CompanyTemplate | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const templates = companyTemplatesFor(data, company.id);
  const admin = user.role === 'admin';

  async function save(change: (d: Data) => Data, message: string) {
    setBusy(true);
    try {
      setData(change);
      const ok = await flush();
      notify(ok ? message : {text: '还没有保存成功，请先查看页面上方的提示。', kind: 'error'});
      return ok;
    } finally { setBusy(false); }
  }
  function copy(source: CompanyTemplate, direct = false) {
    const base = source.name + '（复制）';
    let name = base;
    let number = 2;
    while (templates.some(t => t.name === name)) name = base + ' ' + number++;
    submitted.current = undefined;
    const draft = copyCompanyTemplate(source, company.id, name);
    if (direct) {
      draft.logo ||= company.logo;
      void save(d => saveCompanyTemplate(d, draft), '模板已复制到本公司。');
    } else setEditing({draft, locked: false, existing: false});
  }

  if (editing) return <TemplateEditor key={editing.draft.id} initial={editing.draft} company={company}
    locked={editing.locked} isNew={!editing.existing && !editing.locked} onClose={() => setEditing(null)}
    onCompanyDetails={onCompanyDetails}
    validate={draft => {
      const current = templates.find(t => t.id === draft.id);
      if (editing.existing && current?.revision !== editing.draft.revision && JSON.stringify(current) !== JSON.stringify(submitted.current))
        return '这份模板刚被别人改过，请返回列表后再打开。';
      return companyTemplateProblems(draft, company, templates)[0];
    }}
    onSave={async (draft, message) => {
      const ok = await save(d => {
        const next = saveCompanyTemplate(d, draft);
        submitted.current = next.companyTemplates?.find(t => t.id === draft.id);
        return next;
      }, '模板已保存。' + message);
      if (ok) setEditing(null);
      return ok;
    }}/>;

  function row(t: CompanyTemplate, preset: boolean) {
    const isDefault = t.id === company.defaultTemplateId;
    const custom = t.customTemplate;
    const factory = custom?.builtinId && factoryTemplates[custom.builtinId as keyof typeof factoryTemplates];
    return <li key={t.id} className={t.disabled ? 'disabled' : ''}>
      <div><strong>{t.name}</strong>{isDefault && <Badge>默认</Badge>}{t.disabled && <Badge>已停用</Badge>}
        {!preset && <small>{custom?.sourceFilename ? '文件导入' : factory ? '工厂模板' : t.layout === 'dongming' ? '东明经典' : '正式'}</small>}
        {preset && factory && <><p className="template-preset-description">{factory.description}</p>
          <small>{factory.docTypes.map(type => docTypeNames[type]).join('、')}</small></>}</div>
      <div className="row-actions">
        <Btn onClick={() => {submitted.current = undefined; setEditing({draft: t, locked: preset || !admin, existing: !preset});}}>{preset ? '查看预览' : !admin ? '查看' : '修改'}</Btn>
        {admin && <Btn disabled={busy} onClick={() => copy(t, preset && !!factory)}>{preset && factory ? '复制到本公司' : '复制'}</Btn>}
        {admin && !preset && !isDefault && !t.disabled && <Btn quiet disabled={busy}
          onClick={() => void save(d => setDefaultCompanyTemplate(d, company.id, t.id), '已设为默认模板。')}>设为默认</Btn>}
        {admin && !preset && !isDefault && <Btn quiet disabled={busy}
          onClick={() => void save(d => setCompanyTemplateDisabled(d, t, !t.disabled), t.disabled ? '模板已恢复。' : '模板已停用。')}>{t.disabled ? '恢复' : '停用'}</Btn>}
      </div>
    </li>;
  }

  return <section className="panel template-management">
    <div className="section-heading"><h2>模板管理</h2>
      {admin && <Btn primary disabled={busy} onClick={() => setImporting(true)}>导入现有文件变模板</Btn>}</div>
    <h3>{company.name}的模板</h3>
    <ul className="company-list">{templates.map(t => row(t, false))}</ul>
    <h3>内置模板中心</h3>
    <ul className="company-list template-presets">{[...presets.slice(2), ...presets.slice(0, 2)].map(t => row(t, true))}</ul>
    {importing && <TemplateImportModal key={company.id} companyId={company.id} onClose={() => setImporting(false)} onSave={async draft => {
      const problem = companyTemplateProblems(draft, company, templates)[0];
      if (problem) return problem;
      const ok = await save(d => saveCompanyTemplate(d, draft), '模板已保存到本公司。');
      if (ok) { setImporting(false); return undefined; }
      return '模板还没有保存，请重试。';
    }}/>}
  </section>;
}
