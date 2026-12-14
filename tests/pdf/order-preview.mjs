import assert from 'node:assert/strict';
import {checkPreview} from './preview-browser.mjs';

await checkPreview(false, async (page, state, pdf) => {
  assert.equal(pdf.calls.length, 9);
  assert.equal(new Set(pdf.calls).size, 9);
  assert.ok(pdf.peak <= 3);
  const language = page.getByLabel('预览语言');
  for (const name of ['报价单', '形式发票', '销售合同', '商业发票', '装箱单']) {
    await page.getByRole('tab', {name, exact: true}).click();
    await page.locator('.live-paper-scroll img').waitFor();
    if (name === '销售合同') continue;
    await language.selectOption('vi');
    await page.getByRole('button', {name: '下载越南语 PDF'}).waitFor();
    await language.selectOption('zh');
  }
  assert.equal(pdf.calls.length, 9);
  const zoom = () => page.evaluate(() => localStorage.getItem('trade-kit-preview-zoom-v2'));
  await page.getByRole('button', {name: '适合宽度'}).click();
  await page.getByRole('button', {name: '放大预览'}).click();
  assert.equal(await zoom(), '110');
  await page.reload();
  await page.getByRole('button', {name: '下载中文 PDF'}).waitFor();
  assert.equal(await zoom(), '110');

  state.data.quotes[0].doc.law = '';
  state.data.quotes[0].revision++;
  await page.reload();
  await page.getByRole('tab', {name: '销售合同 · 差 1 项', exact: true}).click();
  const sidebar = page.locator('.app-sidebar a').filter({hasText: '销售合同'});
  assert.equal(await sidebar.locator('.nav-count').textContent(), '1');
  await page.locator('.preview-validation li').filter({hasText: '适用法律'}).getByRole('button', {name: '去填写'}).click();
  await page.waitForFunction(() => document.activeElement?.closest('label')?.textContent?.includes('适用法律'));
  console.log({passed: true, peak: pdf.peak, checks: ['nine previews', 'cached switches', 'zoom persisted', 'missing count and focus']});
});
