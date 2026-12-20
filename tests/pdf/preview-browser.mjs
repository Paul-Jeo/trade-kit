import assert from 'node:assert/strict';
import {join, basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {newCompany, saveCompany, upgradeCompanyWorkspace} from '../../src/companies.ts';
import {createOrder} from '../../src/documents.ts';
import {initialWorkspace} from '../../src/domain.ts';
import {launchBrowser} from '../runtime.ts';

// Serve the built UI in memory and intercept every request, including PDF and translation jobs.
export async function checkPreview(quoteOnly, check) {
  const data = saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
    ...newCompany(), id: 'company-qa', name: '示例外贸有限公司', address: '示例市商务路 1 号', language: 'zh',
  });
  const company = data.companies[0];
  for (const template of data.companyTemplates) template.language = 'zh';
  const order = createOrder(data.templates[0], data, company.id);
  Object.assign(order, {id: 'preview-order', customer: 'Example Buyer', revision: 1});
  Object.assign(order.doc, {stage: 'deal', buyerAddress: 'Example City', law: 'Example law',
    place: 'Sample', latePolicy: 'Agreed', forum: 'Example court', prepayment: '30', inspectionDays: '7'});
  Object.assign(order.schemes[0].products[0], {name: 'Bottle', quantity: '100', price: '1', quoteOnly});
  data.quotes = [order];
  const state = {revision: 1, data};
  const pdf = {calls: [], active: 0, peak: 0, offline: false};
  const errors = [];
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({viewport: {width: 1400, height: 1000}});
    page.setDefaultTimeout(15_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), company.id);
    await page.route('**/*', async route => {
      const req = route.request();
      const {pathname} = new URL(req.url());
      const json = value => route.fulfill({json: value});
      if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
      if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
      if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
      if (pathname === '/api/session') return json({openAccess: true, user: {id: 'test', role: 'admin', name: 'QA'}});
      if (pathname === '/api/state' && req.method() === 'GET') return json(state);
      if (pathname === '/api/quotes/preview-order' && req.method() === 'PATCH') {
        const {quote} = req.postDataJSON();
        state.data.quotes[0] = quote;
        return json({quote, workspaceRevision: ++state.revision});
      }
      if (pathname.endsWith('/exports')) return json({exports: []});
      if (pathname.endsWith('/localization') && req.method() === 'GET') {
        return json({localization: {id: 'saved', version: 1, revision: 1, status: 'succeeded', entries: []}});
      }
      if (pathname === '/api/pdf') {
        const {view, language = 'zh', quote, localizationId, localizationVersion} = req.postDataJSON();
        const id = `${view}-${language}-${quote.revision}`;
        pdf.calls.push(id);
        if (pdf.offline) return route.fulfill({status: 503, json: {error: '预览暂时不可用'}});
        pdf.peak = Math.max(pdf.peak, ++pdf.active);
        await (pdf.hold ?? delay(50));
        pdf.active--;
        const url = `/synthetic/${id}.pdf`;
        return json({id, revision: quote.revision, language, localizationId, localizationVersion,
          filename: id + '.pdf', url, downloadUrl: 'data:application/octet-stream,' + id,
          pages: [{url: url + '.svg', width: 500, height: 700}],
          pageCount: 1, warnings: []});
      }
      if (pathname.startsWith('/synthetic/')) {
        return route.fulfill({contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="700"/>'});
      }
      errors.push(`${req.method()} ${pathname}`);
      return route.fulfill({status: 500, json: {error: 'Unexpected request'}});
    });
    let received = 0;
    await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/pdf') && r.ok() && ++received === (quoteOnly ? 2 : 9)),
      page.goto('https://trade-kit.test/orders/preview-order/preview'),
    ]);
    await page.getByRole('button', {name: '下载中文 PDF'}).waitFor();
    await page.locator('.preview-preparing').first().waitFor({state: 'hidden'});
    await check(page, state, pdf);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error({errors, pdf});
    throw error;
  } finally {
    await browser.close();
  }
}
