import assert from 'node:assert/strict';
import {basename, join} from 'node:path';
import {after, before, test} from 'node:test';
import {upgradeCompanyWorkspace} from '../../src/companies.ts';
import {initialWorkspace} from '../../src/domain.ts';
import {launchBrowser} from '../runtime.ts';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function openPage(context, path, viewport) {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  data.productLibrary = ['杯子', '杯盖'].map(name => ({
    id: name, name, model: '', unit: '件', price: '', images: [], params: [], version: 1, updated: new Date().toISOString(),
  }));
  data.customers = [{id: 'buyer', name: '示例买家', email: '', note: '', disabled: false, version: 1, updated: new Date().toISOString()}];
  const page = await browser.newPage({viewport});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);
  await page.route('**/*', route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname !== '/api/state' || path !== '/customers') errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 500, json: {error: '模拟保存失败'}});
  });
  await page.goto('https://trade-kit.test' + path);
  return page;
}

test('landscape phones can scroll to and select another product', async context => {
  const page = await openPage(context, '/library', {width: 568, height: 320});
  const list = page.locator('.library-list ul');
  for (const [width, height, name] of [[568, 320, '杯盖'], [667, 375, '杯子']]) {
    await page.setViewportSize({width, height});
    const item = list.getByRole('button', {name: new RegExp(name)});
    const heights = await item.evaluate(button => [button.closest('ul').clientHeight, button.offsetHeight]);
    assert.ok(heights[0] >= heights[1], `${width}×${height}: list ${heights[0]}px, row ${heights[1]}px`);
    await item.click();
    await page.getByRole('heading', {name, exact: true}).waitFor();
  }
});

test('copy feedback belongs only to the latest unchanged estimate', async context => {
  const page = await openPage(context, '/library', {width: 320, height: 844});
  await page.evaluate(() => {
    window.writes = [];
    Object.defineProperty(navigator, 'clipboard', {value: {
      writeText: text => new Promise((resolve, reject) => window.writes.push({text, resolve, reject})),
    }});
  });
  const open = () => page.getByRole('button', {name: '价格试算'}).click();
  const copy = () => page.getByRole('button', {name: '复制合计'}).click();
  const feedback = page.locator('.modal-actions [role=status]');
  const finish = (index, success = true) => page.evaluate(async ({index, success}) => {
    const write = window.writes[index];
    if (success) write.resolve();
    else write.reject(new Error('denied'));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return write.text;
  }, {index, success});
  await open();
  const cost = page.getByLabel(/单位成本/);
  await cost.fill('13.95');
  await page.getByLabel(/成本加价率/).fill('12');
  await copy();
  await cost.fill('100');
  assert.equal(await finish(0), 'CNY 15.62');
  assert.equal(await feedback.textContent(), '');
  await copy();
  await page.getByRole('button', {name: '重置'}).click();
  await finish(1, false);
  assert.equal(await feedback.textContent(), '');
  await cost.fill('112');
  await copy();
  await page.keyboard.press('Escape');
  await open();
  await finish(2);
  assert.equal(await feedback.textContent(), '');
  await copy();
  await copy();
  assert.equal(await finish(4), 'CNY 112.00');
  await finish(3, false);
  assert.match(await feedback.textContent(), /已复制.*CNY 112\.00/);
  assert.equal(await page.getByRole('dialog').evaluate(dialog => dialog.scrollWidth - dialog.clientWidth), 0);
  await copy();
  await finish(5, false);
  assert.match(await feedback.textContent(), /未能复制/);
});

test('failed CRM saves leave the keep-draft action immediately accessible', async context => {
  const page = await openPage(context, '/customers', {width: 390, height: 844});
  await page.getByRole('button', {name: /记一笔跟进/}).first().click();
  await page.getByLabel('关联客户').selectOption('buyer');
  await page.getByLabel(/沟通渠道/).selectOption('邮件');
  await page.getByLabel(/跟进摘要/).fill('确认首批数量');
  await page.getByRole('button', {name: '保存跟进记录'}).click();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await page.getByRole('button', {name: '保留草稿并收起'}).click({timeout: 1500});
  await page.getByRole('button', {name: '继续提交暂存跟进'}).click();
  assert.equal(await page.getByLabel(/跟进摘要/).inputValue(), '确认首批数量');
});
