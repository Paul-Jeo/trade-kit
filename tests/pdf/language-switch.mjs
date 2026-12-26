import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {checkPreview} from './preview-browser.mjs';

await checkPreview(true, async (page, state, pdf) => {
  const language = page.getByLabel('预览语言');
  const open = page.getByRole('link', {name: '打开 PDF 原文件'});
  async function download(label, id) {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', {name: `下载${label} PDF`}).click(),
    ]);
    assert.equal(await file.failure(), null);
    assert.equal(file.suggestedFilename(), id + '.pdf');
    assert.equal(await readFile(await file.path(), 'utf8'), id);
  }
  async function expectDocument(code, revision) {
    const label = code === 'vi' ? '越南语' : '中文';
    const url = `/synthetic/quotation-${code}-${revision}.pdf`;
    const image = page.getByRole('img', {name: `${label}报价单 PDF 第 1 页`});
    await page.getByRole('button', {name: `下载${label} PDF`}).waitFor();
    await image.and(page.locator(`img[src="${url}.svg"]`)).waitFor();
    assert.equal(await image.getAttribute('src'), url + '.svg');
    assert.equal(await open.getAttribute('href'), url);
    assert.equal(await page.locator('.live-paper-scroll img').count(), 1);
  }

  await page.getByRole('button', {name: '生成报价单预览'}).click();
  await expectDocument('zh', 1);
  await language.selectOption('vi');
  await page.getByRole('button', {name: '生成报价单预览'}).click();
  await expectDocument('vi', 1);
  pdf.offline = true;
  for (let i = 0; i < 3; i++) {
    await language.selectOption('vi');
    await expectDocument('vi', 1);
    await language.selectOption('zh');
    await expectDocument('zh', 1);
  }
  assert.deepEqual(pdf.calls.toSorted(), ['quotation-vi-1', 'quotation-zh-1']);

  pdf.offline = false;
  await language.selectOption('vi');
  await download('越南语', 'quotation-vi-1');
  await page.getByRole('link', {name: /买方信息/}).click();
  await page.getByRole('textbox', {name: /买方名称/}).fill('Updated Synthetic Customer');
  await page.locator('.saved-label').waitFor();
  const updated = state.data.quotes[0];
  assert.equal(updated.customer, 'Updated Synthetic Customer');
  assert.ok(updated.revision > 1);
  const pending = Promise.withResolvers();
  pdf.hold = pending.promise;
  try {
    await page.getByRole('link', {name: /预览与导出/}).click();
    await page.locator('.preview-stale').waitFor();
    assert.equal(await open.count(), 0);
    await page.getByText(/订单内容已更新/).waitFor();
    await page.waitForTimeout(2300);
    assert.equal(pdf.calls.length, 3);
    assert.ok(await page.getByRole('button', {name: '下载中文 PDF'}).isEnabled());
    await page.getByRole('button', {name: '更新预览'}).click();
    const updating = page.locator('.preview-stale').getByRole('button', {name: '正在更新…'});
    await updating.waitFor();
    assert.ok(await updating.isDisabled());
    assert.equal(await open.count(), 0);
  } finally {
    pending.resolve();
  }
  await page.locator('.preview-stale').waitFor({state: 'detached'});
  await expectDocument('zh', updated.revision);
  const latest = `quotation-zh-${updated.revision}`;
  await download('中文', latest);
  // Each download asks the server to verify the file again. Only the Chinese preview is regenerated.
  assert.deepEqual(pdf.calls.slice(2), ['quotation-vi-1', latest, latest]);
  const evidence = '.local/pdf-language-switch';
  await mkdir(evidence, {recursive: true});
  await page.screenshot({path: evidence + '/restored-chinese.png', fullPage: true});
  const result = {passed: true, calls: pdf.calls, api: 'synthetic previews and downloads'};
  await writeFile(evidence + '/report.json', JSON.stringify(result, null, 2));
  console.log(result);
});
