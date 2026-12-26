import assert from 'node:assert/strict';
import {checkPreview} from './preview-browser.mjs';

await checkPreview(false, async (page, state, pdf) => {
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', {name: '下载中文 PDF'}).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'quotation-zh-1.pdf');
  assert.equal(await download.failure(), null);
  assert.deepEqual(pdf.calls, ['quotation-zh-1']);
  assert.equal(await page.locator('.order-stage-bar').count(), 0);
  for (const name of ['报价单', '形式发票', '销售合同', '商业发票', '装箱单']) {
    await page.getByRole('tab', {name, exact: true}).click();
    const count = pdf.calls.length;
    await page.getByRole('button', {name: `生成${name}预览`}).click();
    await page.locator('.live-paper-scroll img').waitFor();
    assert.equal(pdf.calls.length, count + 1);
  }
  assert.deepEqual(pdf.calls.slice(1), ['quotation-zh-1','proforma-zh-1','contract-vi-1','commercial-zh-1','packing-zh-1']);
  assert.equal(pdf.peak, 1);
  await page.getByRole('tab', {name: '报价单', exact: true}).click();
  await page.locator('.live-paper-scroll img').waitFor();
  assert.equal(pdf.calls.length, 6);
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
  assert.ok(await page.getByRole('button', {name: /下载中越对照 PDF/}).isDisabled());
  await page.getByText('还有 1 项需要填写').waitFor();
  const sidebar = page.locator('.app-sidebar a').filter({hasText: '销售合同'});
  assert.equal(await sidebar.locator('.nav-count').textContent(), '1');
  await page.locator('.preview-validation li').filter({hasText: '适用法律'}).getByRole('button', {name: '去填写'}).click();
  await page.waitForFunction(() => document.activeElement?.closest('label')?.textContent?.includes('适用法律'));
  console.log({passed: true, peak: pdf.peak, checks: ['single on-demand previews', 'direct download', 'cached switches', 'zoom persisted', 'missing count and focus']});
});
