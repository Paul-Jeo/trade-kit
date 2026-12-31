import {isModernTemplateId, modernTemplates, type ModernTemplateId} from '../company-templates';
import type {CompanyTemplate, TemplateDensity, TemplateThemeConfig} from '../domain';
import {supportsTemplateThemeCustomizer} from './thumbnails';

const modernChoices: {id: ModernTemplateId; label: string}[] = [
  {id: 'modern-linear', label: 'Linear'},
  {id: 'modern-sidebar', label: 'Sidebar'},
  {id: 'modern-bold-header', label: 'BoldHeader'},
  {id: 'modern-catalog', label: 'Catalog'},
  {id: 'modern-bordered', label: 'Bordered'},
];

const densityChoices: {value: TemplateDensity; label: string}[] = [
  {value: 'compact', label: '紧凑'},
  {value: 'standard', label: '标准'},
  {value: 'comfortable', label: '宽松'},
];

const fontChoices: {value: 'compact' | 'standard' | 'large'; label: string}[] = [
  {value: 'compact', label: '小'},
  {value: 'standard', label: '标准'},
  {value: 'large', label: '大'},
];

function ensureTheme(t: CompanyTemplate): TemplateThemeConfig {
  return (t.themeConfig ??= {});
}

export function TemplateThemeCustomizer({
  draft,
  edit,
}: {
  draft: CompanyTemplate;
  edit: (change: (template: CompanyTemplate) => void) => void;
}) {
  const custom = draft.customTemplate;
  if (!supportsTemplateThemeCustomizer(draft) || !custom) return null;
  const theme = draft.themeConfig ?? {};
  const isModernBuiltin = custom?.sourceKind === 'builtin' && isModernTemplateId(custom.builtinId);
  const density = theme.density ?? 'standard';
  const fontSize = theme.fontSize ?? draft.layoutOptions.fontSize ?? 'standard';
  const showLogo = theme.showLogo !== false;
  const showSeal = theme.showSeal !== false;
  const showBank = theme.showBank ?? Boolean(custom?.showBankOnQuotation);
  const showDeclaration = theme.showDeclaration !== false;
  const highlightWarningTerms = theme.highlightWarningTerms !== false;

  return (
    <div className="tpl-theme-customizer">
      {isModernBuiltin && (
        <div className="tpl-theme-group">
          <span className="tpl-field-label">现代商业版式</span>
          <div className="tpl-seg-row" role="group" aria-label="切换现代商业版式">
            {modernChoices.map(choice => {
              const active = custom.builtinId === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  className={`tpl-seg-btn${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  title={modernTemplates[choice.id].description}
                  onClick={() => edit(t => {
                    if (t.customTemplate) t.customTemplate.builtinId = choice.id;
                  })}
                >
                  {choice.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="tpl-theme-row">
        <div className="tpl-theme-group">
          <span className="tpl-field-label">排版密度</span>
          <div className="tpl-seg-row" role="group" aria-label="排版密度">
            {densityChoices.map(choice => {
              const active = density === choice.value;
              return (
                <button
                  key={choice.value}
                  type="button"
                  className={`tpl-seg-btn${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => edit(t => { ensureTheme(t).density = choice.value; })}
                >
                  {choice.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="tpl-theme-group">
          <span className="tpl-field-label">字号档位</span>
          <div className="tpl-seg-row" role="group" aria-label="字号档位">
            {fontChoices.map(choice => {
              const active = fontSize === choice.value;
              return (
                <button
                  key={choice.value}
                  type="button"
                  className={`tpl-seg-btn${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => edit(t => {
                    ensureTheme(t).fontSize = choice.value;
                    t.layoutOptions.fontSize = choice.value;
                  })}
                >
                  {choice.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="tpl-theme-toggles">
        <label className="tpl-toggle-row">
          <input
            type="checkbox"
            checked={showLogo}
            onChange={e => {
              const value = e.target.checked;
              edit(t => { ensureTheme(t).showLogo = value; });
            }}
          />
          <span>显示公司 Logo</span>
        </label>
        <label className="tpl-toggle-row">
          <input
            type="checkbox"
            checked={showSeal}
            onChange={e => {
              const value = e.target.checked;
              edit(t => { ensureTheme(t).showSeal = value; });
            }}
          />
          <span>显示公章 / 签章</span>
        </label>
        <label className="tpl-toggle-row">
          <input
            type="checkbox"
            checked={showBank}
            onChange={e => {
              const value = e.target.checked;
              edit(t => {
                ensureTheme(t).showBank = value;
                if (t.customTemplate) {
                  if (value) t.customTemplate.showBankOnQuotation = true;
                  else delete t.customTemplate.showBankOnQuotation;
                }
              });
            }}
          />
          <span>显示收款银行（含报价单）</span>
        </label>
        <label className="tpl-toggle-row">
          <input
            type="checkbox"
            checked={showDeclaration}
            onChange={e => {
              const value = e.target.checked;
              edit(t => { ensureTheme(t).showDeclaration = value; });
            }}
          />
          <span>显示交易声明</span>
        </label>
        <label className="tpl-toggle-row">
          <input
            type="checkbox"
            checked={highlightWarningTerms}
            onChange={e => {
              const value = e.target.checked;
              edit(t => { ensureTheme(t).highlightWarningTerms = value; });
            }}
          />
          <span>红字高亮警示条款</span>
        </label>
      </div>
    </div>
  );
}
