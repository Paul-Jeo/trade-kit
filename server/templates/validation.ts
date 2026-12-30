export {
  customHtmlLimit,
  customXlsxLimit,
  normalizeCustomHtml,
  rasterImage,
  sanitizeCustomHtml,
  templatePath,
  templateXlsxId,
  utf8ByteLength,
  validCustomTemplate,
  validThemeConfig,
} from '../../src/template-validation.ts';

export function decodeTemplateBase64(value: string, max: number) {
  if (!value || value.length > max || !/^[a-z0-9+/]+={0,2}$/i.test(value) || value.length % 4 !== 0)
    throw new Error('文件内容不完整。');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('文件内容不完整。');
  return bytes;
}
