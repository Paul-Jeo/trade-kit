import {useState} from 'react';
import {CheckCircle, CopySimple, PencilSimple} from '@phosphor-icons/react';
import {languageNames} from '../companies';
import {customTemplateFor, docTypes} from '../company-templates';
import {docTypeNames, type CompanyTemplate, type DocType, type Language} from '../domain';
import {Badge, Btn, Modal} from '../shared/ui';
import {SandboxHtmlSheet, TemplatePdfButton, TemplatePreviewPages, useTemplatePreview} from './TemplatePreview';
import {templateKindLabel, templatePrimaryDoc} from './thumbnails';

export function TemplatePreviewModal({template, isPreset, isDefault, canEdit, busy, onClose, onEdit, onCopy, onSetDefault}: {
  template: CompanyTemplate; isPreset: boolean; isDefault: boolean; canEdit: boolean; busy: boolean;
  onClose: () => void; onEdit?: () => void; onCopy?: () => void; onSetDefault?: () => void;
}) {
  const [docType, setDocType] = useState<DocType>(() => templatePrimaryDoc(template));
  const preview = useTemplatePreview(template, docType, 'gallery');
  const {language, availableLanguages, setPickedLang, pdfBusy, openPdf, readyPdfUrl} = preview;
  const hasCustom = Boolean(template.customTemplate);
  const subtitle = hasCustom && !customTemplateFor(template, docType)
    ? `${templateKindLabel(template)} · 「${docTypeNames[docType]}」将使用通用${template.layout === 'dongming' ? '经典双栏' : '正式'}版式`
    : `${templateKindLabel(template)} · A4 样张预览`;

  return <Modal wide title={template.name} subtitle={subtitle} onClose={onClose} className="tpl-lightbox">
    <div className="tpl-lightbox-toolbar">
      <div className="tpl-doc-tabs" role="tablist" aria-label="切换预览单据">
        {docTypes.map(type => (
          <button key={type} type="button" role="tab" aria-selected={docType === type} className={docType === type ? 'is-active' : ''} onClick={() => setDocType(type)}>
            {docTypeNames[type]}{hasCustom && Boolean(customTemplateFor(template, type)) && <span className="tpl-doc-dot" title="使用该模板专属版式" aria-hidden/>}
          </button>
        ))}
      </div>
      <div className="tpl-lightbox-controls">
        {docType === 'contract' ? <Badge>中越对照</Badge> : (
          <label className="tpl-inline-select">
            <span>语言</span>
            <select aria-label="预览语言" value={language} onChange={e => setPickedLang(e.target.value as Language)}>
              {availableLanguages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
            </select>
          </label>
        )}
        <TemplatePdfButton readyPdfUrl={readyPdfUrl} pdfBusy={pdfBusy} openPdf={openPdf} idleLabel="新窗口看 PDF" busyLabel="生成 PDF…"/>
      </div>
    </div>
    <div className="tpl-lightbox-stage">
      {preview.isSandbox && preview.sandboxHtml ? (
        <SandboxHtmlSheet html={preview.sandboxHtml} landscape={template.paper === 'landscape'} title={`${template.name} · ${docTypeNames[docType]}样张`} zoomed/>
      ) : (
        <TemplatePreviewPages preview={preview} statusText={`正在生成「${docTypeNames[docType]} · ${languageNames[language]}」样张…`}
          skeletonLabel="正在加载样张" navLabel="翻页" errorIconSize={24} navIconSize={15}
          pageNode={page => <figure className="tpl-stage-sheet"><img src={page.src} alt={`${template.name} · ${docTypeNames[docType]}样张`}/></figure>}/>
      )}
    </div>
    <div className="tpl-lightbox-footer">
      <div className="tpl-lightbox-meta">
        {isDefault && <Badge>当前默认模板</Badge>}
        {template.disabled && <Badge>已停用</Badge>}
        {hasCustom && <span className="tpl-meta-hint">带蓝点的单据使用专属版式</span>}
      </div>
      <div className="row-actions">
        {isPreset ? (
          canEdit && onCopy && <Btn primary disabled={busy} onClick={onCopy}><CopySimple size={15} aria-hidden/>复制到本公司</Btn>
        ) : <>
          {canEdit && !isDefault && !template.disabled && onSetDefault && <Btn disabled={busy} onClick={onSetDefault}><CheckCircle size={15} aria-hidden/>设为默认</Btn>}
          {onEdit && <Btn primary disabled={busy} onClick={onEdit}><PencilSimple size={15} aria-hidden/>{canEdit ? '修改模板' : '查看详情'}</Btn>}
        </>}
      </div>
    </div>
  </Modal>;
}
