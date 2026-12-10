import type {CompanyTemplate, DocType, TemplateFieldMapping} from './domain.ts';

export const templateUploadLimit = 15_000_000;
export const templateUploadTypes = ['.xlsx', '.docx', '.pdf', '.png', '.jpg', '.jpeg', '.webp'];
export const importDocumentTypes: DocType[] = ['quotation', 'proforma', 'commercial', 'packing'];
export const templateUploadTooLarge = '文件太大，请换一份小于 15 MB 的文件。';
export const templateUploadUnsupported = '请选择 Excel、Word、PDF 或 PNG、JPG、WebP 图片。';
export type TemplateImportResult = {
  template: CompanyTemplate;
  fieldMappings: TemplateFieldMapping[];
  previewPages: {src: string; width: number; height: number}[];
  warnings: string[];
};
