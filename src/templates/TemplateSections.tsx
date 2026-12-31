import {ImagePicker} from '../shared/ImagePicker';
import {languageNames, layoutLanguages} from '../companies';
import {customTemplateFor, docTypes, presetCompanyTemplates} from '../company-templates';
import {docTypeNames, type CompanyProfile, type CompanyTemplate, type DocType, type Language} from '../domain';
import {phase2} from '../features';
import {Btn, Input, Select, Textarea} from '../shared/ui';
import {labelLanguages, templateDefaultTitles} from './labels';
import {TemplateThemeCustomizer} from './TemplateThemeCustomizer';
import {templateAccentApplicable, templateLayoutControlsApplicable} from './thumbnails';

export type TemplateFields = {draft: CompanyTemplate; edit: (change: (template: CompanyTemplate) => void) => void; locked: boolean; busy: boolean};

const layoutChoices = ['formal', 'dongming'] as const;
const accentSwatches = [
  {hex: '#194D85', label: '经典深蓝'}, {hex: '#0F3D5E', label: '深海蓝'}, {hex: '#1E293B', label: '石墨黑'},
  {hex: '#166534', label: '松柏绿'}, {hex: '#991B1B', label: '印章红'}, {hex: '#7C2D12', label: '暖棕'},
] as const;
const fontSizeLabel = {compact: '紧凑字号', standard: '标准字号', large: '较大字号'} as const;
const marginLabel = {compact: '窄边距', standard: '标准边距', wide: '宽边距'} as const;
const contractTexts = [['place', '签订地点'], ['latePolicy', '逾期付款、逾期交货的处理方式'], ['law', '适用法律'], ['forum', '争议处理机构 / 法院']] as const;
const contractNumbers = [['prepayment', '预付款比例 %'], ['inspectionDays', '验收工作日']] as const;
const tradeFields = [['incoterm', '贸易术语'], ['payment', '付款方式'], ['leadTime', '交货期']] as const;

function AccentPicker({draft, edit, fallback = false}: Pick<TemplateFields, 'draft' | 'edit'> & {fallback?: boolean}) {
  const label = fallback ? '其余通用单据主色' : '单据主色';
  return <div className="tpl-accent-picker">
    <span className="tpl-field-label">{label}</span>
    <div className="tpl-swatch-row" role="group" aria-label={`选择${label}`}>
      {accentSwatches.map(swatch => {
        const active = draft.accent.toUpperCase() === swatch.hex.toUpperCase();
        return <button key={swatch.hex} type="button" className={`tpl-swatch${active ? ' is-active' : ''}`} style={{backgroundColor: swatch.hex}}
          aria-label={swatch.label} aria-pressed={active} title={swatch.label} onClick={() => edit(t => {
            t.accent = swatch.hex;
            if (t.themeConfig || t.customTemplate?.engine === 'html') (t.themeConfig ??= {}).accent = swatch.hex;
          })}/>;
      })}
      <label className="tpl-color-custom" title="自定义主色">
        <input type="color" aria-label={fallback ? '自定义其余通用单据颜色' : '自定义单据颜色'} value={draft.accent} onChange={e => {
          const hex = e.target.value;
          edit(t => {
            t.accent = hex;
            if (t.themeConfig || t.customTemplate?.engine === 'html') (t.themeConfig ??= {}).accent = hex;
          });
        }}/>
        <span>{draft.accent.toUpperCase()}</span>
      </label>
    </div>
  </div>;
}

export function TemplateBranding({draft, edit, locked, busy, company, onCompanyDetails}: TemplateFields & {company: CompanyProfile; onCompanyDetails?: () => void}) {
  const custom = draft.customTemplate;
  const controls = templateLayoutControlsApplicable(draft);
  return <section className="tpl-card-section">
    <div className="tpl-section-title-row"><h3>基础信息与品牌</h3></div>
    <fieldset className="tpl-form-stack tpl-fieldset-bare tpl-fieldset-top" disabled={locked || busy}>
      <Input label="模板名称" required value={draft.name} onChange={v => edit(t => { t.name = v; })}/>
      <div className="form-grid two">
        <Select label="默认语言" value={draft.language} onChange={v => edit(t => { t.language = v as Language; })}>
          {layoutLanguages(custom ? 'formal' : draft.layout).map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
        </Select>
        <Select label="默认收款账号" value={draft.bankId} onChange={v => edit(t => { t.bankId = v; })}>
          <option value="">不带入收款账号</option>
          {company.banks?.map(b => <option key={b.id} value={b.id} disabled={b.disabled && b.id !== draft.bankId}>{b.name}{b.disabled ? '（已停用）' : ''}</option>)}
        </Select>
      </div>
      {controls.bilingual && <label className="tpl-toggle-row">
        <input type="checkbox" checked={!!custom?.bilingualLabels} onChange={e => { const value = e.target.checked; edit(t => { if (t.customTemplate) t.customTemplate.bilingualLabels = value; }); }}/>
        <span><strong>中外文双语标签</strong></span>
      </label>}
      {templateAccentApplicable(draft) && <AccentPicker draft={draft} edit={edit}/>}
      <TemplateThemeCustomizer draft={draft} edit={edit}/>
      <div className="tpl-logo-block">
        <div className="tpl-logo-picker-col">
          <span className="tpl-field-label">公司标志（Logo）</span>
          <ImagePicker label="公司标志" value={draft.logo} onChange={v => edit(t => { t.logo = v; })}/>
        </div>
        <div className="tpl-company-callout">
          <small>当前抬头</small><strong>{company.name}</strong>
          {!locked && onCompanyDetails && <Btn quiet onClick={onCompanyDetails}>去公司资料修改抬头</Btn>}
        </div>
      </div>
    </fieldset>
  </section>;
}

export function TemplateDefaults({draft, edit, locked, busy, doc, setDoc}: TemplateFields & {doc: DocType; setDoc: (doc: DocType) => void}) {
  const custom = draft.customTemplate, customDocument = customTemplateFor(draft, doc), entry = draft.docs[doc];
  const paramSheet = phase2.enabled && doc === 'quotation' && draft.docs.quotation.layout === 'paramSheet';
  const visibleColumnCount = entry.columns.filter(c => c.visible).length;
  const editDoc = (change: (d: typeof entry) => void) => edit(t => change(t.docs[doc]));
  const move = (index: number, offset: number) => editDoc(d => { const [column] = d.columns.splice(index, 1); d.columns.splice(index + offset, 0, column); });
  return <section className="tpl-card-section">
    <div className="tpl-section-title-row"><h3>各单据默认内容</h3>{custom && <span className="tpl-section-sub">带蓝点为专属版式单据</span>}</div>
    <div className="tpl-doc-tabs" role="tablist" aria-label="编辑单据">
      {docTypes.map(type => (
        <button key={type} type="button" role="tab" aria-selected={type === doc} className={type === doc ? 'is-active' : ''} onClick={() => setDoc(type)}>
          {docTypeNames[type]}{Boolean(custom && customTemplateFor(draft, type)) && <span className="tpl-doc-dot" aria-hidden/>}
        </button>
      ))}
    </div>
    {custom && !customDocument && <p className="tpl-inline-hint">「{docTypeNames[doc]}」沿用{draft.layout === 'dongming' ? '经典双栏' : '正式'}通用版式。</p>}
    <fieldset className="tpl-form-stack tpl-fieldset-bare" disabled={locked || busy}>
      <Input label="单据标题" placeholder={`默认：${templateDefaultTitles[doc]}`} value={entry.title} onChange={v => editDoc(d => { d.title = v; })}/>
      {doc === 'quotation' && <div className="form-grid two">
        {tradeFields.map(([key, label]) => <Input key={key} label={label} value={draft.trade[key]} onChange={v => edit(t => { t.trade[key] = v; })}/>)}
      </div>}
      <Textarea label="默认条款和备注（每行一条）" value={entry.terms.join('\n')} onChange={v => editDoc(d => { d.terms = v.split('\n'); })}/>
      {doc === 'contract' && <div className="tpl-contract-block">
        <h4>销售合同默认值</h4>
        {contractTexts.map(([key, label]) => <div className="form-grid two" key={key}>
          <Input label={label} value={draft.contract[key].zh} onChange={v => edit(t => { t.contract[key].zh = v; })}/>
          <Input label={label + '（越南文）'} value={draft.contract[key].vi} onChange={v => edit(t => { t.contract[key].vi = v; })}/>
        </div>)}
        <div className="form-grid two">
          {contractNumbers.map(([key, label]) => <Input key={key} label={label} value={draft.contract[key]} onChange={v => edit(t => { t.contract[key] = v; })}/>)}
        </div>
      </div>}
    </fieldset>
    {!customDocument && (doc === 'quotation' || entry.columns.length > 0) && <details className="tpl-disclosure">
      <summary>
        <strong>表格版式与栏目</strong>
        <span className="tpl-disclosure-summary">{paramSheet ? '参数表版式' : `已显示 ${visibleColumnCount} / ${entry.columns.length} 列`}</span>
      </summary>
      <fieldset className="tpl-disclosure-body tpl-fieldset-bare" disabled={locked || busy}>
        {doc === 'quotation' && phase2.enabled && <Select label="报价单版式" value={paramSheet ? 'paramSheet' : ''} onChange={v => edit(t => {
          if (v === 'paramSheet') t.docs.quotation.layout = 'paramSheet'; else delete t.docs.quotation.layout;
        })}>
          <option value="">产品表（标准表格）</option><option value="paramSheet">参数表（每款产品独立图文块）</option>
        </Select>}
        {paramSheet ? <p className="tpl-inline-hint">参数表按产品分块排版，无需单独设置表格栏目。</p> : !!entry.columns.length && <ul className="template-columns">
          {entry.columns.map((column, i) => <li key={column.key}>
            <label className="tpl-col-check">
              <input type="checkbox" aria-label={`显示 ${column.label}`} checked={column.visible} onChange={e => { const value = e.target.checked; editDoc(d => { d.columns[i].visible = value; }); }}/>
              <span>显示</span>
            </label>
            <Input label={`栏目名称 ${i + 1}`} value={column.label} onChange={v => editDoc(d => { d.columns[i].label = v; })}/>
            <Btn quiet disabled={i === 0} onClick={() => move(i, -1)} title={`上移 ${column.label}`}>↑</Btn>
            <Btn quiet disabled={i + 1 === entry.columns.length} onClick={() => move(i, 1)} title={`下移 ${column.label}`}>↓</Btn>
          </li>)}
        </ul>}
      </fieldset>
    </details>}
  </section>;
}

export function TemplateLayout({draft, edit, locked, busy}: TemplateFields) {
  const custom = draft.customTemplate, controls = templateLayoutControlsApplicable(draft);
  const changeLayout = (layout: CompanyTemplate['layout']) => edit(t => {
    const presets = presetCompanyTemplates();
    const oldPacking = presets.find(p => p.layout === t.layout)!.docs.packing.columns;
    if (JSON.stringify(t.docs.packing.columns) === JSON.stringify(oldPacking)) t.docs.packing.columns = presets.find(p => p.layout === layout)!.docs.packing.columns;
    t.layout = layout;
    if (!t.customTemplate && !layoutLanguages(layout).includes(t.language)) t.language = 'zh';
  });
  const layoutSummaryParts = [
    controls.paper ? (draft.paper === 'landscape' ? '横向 A4' : '竖向 A4') : null,
    controls.typography ? fontSizeLabel[draft.layoutOptions.fontSize ?? 'standard'] : null,
    controls.typography ? marginLabel[draft.layoutOptions.margin ?? 'standard'] : null,
    controls.fallbackLayout ? (custom ? `其余单据用${draft.layout === 'dongming' ? '经典双栏' : '正式'}` : `${draft.layout === 'dongming' ? '经典双栏' : '正式'}版式`) : null,
  ].filter(Boolean);
  if (!layoutSummaryParts.length) return null;
  return <details className="tpl-disclosure tpl-card-disclosure">
    <summary><strong>版面与纸张微调</strong><span className="tpl-disclosure-summary">{layoutSummaryParts.join(' · ')}</span></summary>
    <fieldset className="tpl-disclosure-body tpl-fieldset-bare" disabled={locked || busy}>
      <div className="form-grid two">
        {controls.fallbackLayout && <Select label={custom ? '其余单据的通用版式' : '基础版式'} value={draft.layout} onChange={v => changeLayout(v as CompanyTemplate['layout'])}>
          {layoutChoices.map(l => <option key={l} value={l}>{l === 'formal' ? '正式' : '经典双栏'}</option>)}
        </Select>}
        {controls.paper && <Select label="纸张方向" value={draft.paper} onChange={v => edit(t => { t.paper = v as CompanyTemplate['paper']; })}>
          <option value="portrait">竖向 A4</option><option value="landscape">横向 A4</option>
        </Select>}
        {controls.typography && <>
          <Select label={controls.typographyFallbackOnly ? '其余单据字号' : '字号'} value={draft.layoutOptions.fontSize ?? 'standard'} onChange={v => edit(t => { t.layoutOptions.fontSize = v as CompanyTemplate['layoutOptions']['fontSize']; })}>
            <option value="compact">紧凑（小）</option><option value="standard">标准</option><option value="large">宽松（大）</option>
          </Select>
          <Select label={controls.typographyFallbackOnly ? '其余单据页边距' : '页边距'} value={draft.layoutOptions.margin ?? 'standard'} onChange={v => edit(t => { t.layoutOptions.margin = v as CompanyTemplate['layoutOptions']['margin']; })}>
            <option value="compact">窄</option><option value="standard">标准</option><option value="wide">宽</option>
          </Select>
        </>}
      </div>
      {controls.fallbackAccent && <AccentPicker draft={draft} edit={edit} fallback/>}
    </fieldset>
  </details>;
}

export function TemplateTranslations({draft, edit, locked, busy, names, onTranslate}: TemplateFields & {names: string[]; onTranslate: (name: string) => void}) {
  if (!names.length) return null;
  const pendingLabelCount = names.filter(name => {
    const t = Object.hasOwn(draft.labels, name) ? draft.labels[name] : {};
    return labelLanguages.some(l => !t[l]?.text.trim());
  }).length;
  return <details className="tpl-disclosure tpl-card-disclosure">
    <summary>
      <strong>自定义标题与栏目译法</strong>
      <span className="tpl-disclosure-summary">{pendingLabelCount > 0 ? `${pendingLabelCount} 项待翻译（保存时自动补齐）` : `已配置 ${names.length} 项`}</span>
    </summary>
    <fieldset className="tpl-disclosure-body tpl-fieldset-bare" disabled={locked || busy}>
      {names.map(name => {
        const translations = Object.hasOwn(draft.labels, name) ? draft.labels[name] : {};
        const missing = labelLanguages.some(l => !translations[l]?.text.trim());
        return <section key={name} className="template-label">
          <div className="section-heading">
            <h4>{name}</h4>
            {missing && !locked && <Btn quiet onClick={() => onTranslate(name)}>自动翻译</Btn>}
          </div>
          <div className="form-grid two">
            {labelLanguages.map(l => <Input key={l} label={languageNames[l]} value={translations[l]?.text ?? ''} placeholder="保存时自动翻译"
              hint={translations[l]?.manual ? '手动填写' : undefined}
              onChange={v => edit(t => {
                const entries = {...(Object.hasOwn(t.labels, name) ? t.labels[name] : {})};
                if (v.trim()) entries[l] = {text: v, manual: true}; else delete entries[l];
                t.labels = {...t.labels, [name]: entries};
              })}/>)}
          </div>
        </section>;
      })}
    </fieldset>
  </details>;
}
