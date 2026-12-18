import assert from 'node:assert/strict';
import {basename, join} from 'node:path';
import {after, before, test} from 'node:test';
import {upgradeCompanyWorkspace} from '../../src/companies.ts';
import {DEFAULT_CRM_TAG_CATALOG} from '../../src/crm-domain.ts';
import {createOrder} from '../../src/documents.ts';
import {initialWorkspace} from '../../src/domain.ts';
import {launchBrowser} from '../runtime.ts';

function makeBrowserCrmSnapshot(customers) {
  return {
    profiles: customers.map(c => ({
      customerId: c.id,
      name: c.name,
      disabled: Boolean(c.disabled),
      tier: c.tier ?? 'B',
      archivedAt: c.archivedAt,
      doNotContact: false,
      owner: c.owner ?? '',
      cityPort: c.cityPort ?? '',
      legacySilentActivate: Boolean(c.legacySilentActivate),
      stageNeedsConfirm: false,
      version: 1,
    })),
    opportunities: customers.map(c => ({
      id: 'opp:' + c.id,
      customerId: c.id,
      title: c.name,
      isPrimary: true,
      stage: c.stage ?? 'S1',
      status: c.status ?? 'open',
      historicalWon: false,
      lossReasonTagIds: [],
      linkedOrderIds: [],
      version: 1,
    })),
    catalog: [...DEFAULT_CRM_TAG_CATALOG],
    tagLinks: customers.flatMap(c => (c.tags ?? []).map(tagId => ({
      entityType: 'customer',
      entityId: c.id,
      tagId,
      source: 'manual',
      acceptance: 'confirmed',
      evidenceVersion: 'v1',
    }))),
    signalsByCustomer: Object.fromEntries(customers.map(c => [c.id, {
      mustReply: Boolean(c.mustReply),
      mustReplyThreadCount: c.mustReply ? 1 : 0,
      pendingThreads: [],
      lastInboundAt: c.silentDays != null ? '2026-12-01T00:00:00Z' : null,
      silentDays: c.silentDays ?? null,
      dueFollowup: Boolean(c.dueFollowup),
    }])),
    orderHintsByCustomer: Object.fromEntries(customers.map(c => [c.id, null])),
    summary: {
      active: customers.filter(c => !c.disabled && !c.archivedAt).length,
      archived: customers.filter(c => !c.disabled && c.archivedAt).length,
      disabled: customers.filter(c => c.disabled).length,
      opportunities: customers.length,
      mustReply: customers.filter(c => c.mustReply).length,
      mustReplyThreadCount: customers.filter(c => c.mustReply).length,
      dueFollowup: customers.filter(c => c.dueFollowup).length,
      byStage: {S1: 0, S2: 0, S3: 0, S4: 0, S5: 0},
      byTagId: {},
    },
    versions: {
      profiles: Object.fromEntries(customers.map(c => [c.id, 1])),
      opportunities: Object.fromEntries(customers.map(c => ['opp:' + c.id, 1])),
      catalog: 1,
    },
    migrated: true,
  };
}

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

test('failed CRM saves preserve draft, keep-draft action, and retry with identical opId without touching workspace_state', async context => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  data.customers = [{id: 'buyer', name: '示例买家', address: '', contact: '', phone: '', registration: '', email: '', note: '', disabled: false, version: 1, updated: new Date().toISOString()}];
  const snapshot = makeBrowserCrmSnapshot([{id: 'buyer', name: '示例买家', stage: 'S2', tier: 'B'}]);
  const page = await browser.newPage({viewport: {width: 390, height: 844}});
  const errors = [];
  const actionOpIds = [];
  let workspaceWrites = 0;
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
    if (pathname === '/api/state' && request.method() !== 'GET') {
      workspaceWrites++;
      return route.fulfill({status: 500, json: {error: 'unexpected workspace write'}});
    }
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
    if (pathname === '/api/crm/customers/buyer/actions' && request.method() === 'POST') {
      const body = request.postDataJSON();
      actionOpIds.push(body.opId);
      if (actionOpIds.length === 1) return route.fulfill({status: 500, json: {error: '模拟保存失败'}});
      return route.fulfill({json: {opId: body.opId, versions: {profiles: {buyer: 2}, opportunities: {'opp:buyer': 1}, catalog: 1}, eventIds: [body.opId], recordedAt: new Date().toISOString()}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/customers');
  await page.getByText('示例买家').first().waitFor();
  const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(overflowX, 0);

  await page.getByRole('button', {name: /记一笔跟进/}).first().click();
  await page.getByLabel('关联客户').selectOption('buyer');
  await page.getByLabel(/沟通渠道/).selectOption('邮件');
  await page.getByLabel(/跟进摘要/).fill('确认首批数量');
  await page.getByRole('button', {name: '保存跟进记录'}).click();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await page.getByRole('button', {name: '保留草稿并收起'}).click({timeout: 1500});
  await page.getByRole('button', {name: '继续提交暂存跟进'}).click();
  assert.equal(await page.getByLabel(/跟进摘要/).inputValue(), '确认首批数量');

  await page.getByRole('button', {name: '保存跟进记录'}).click();
  await page.getByRole('dialog').waitFor({state: 'detached'});
  assert.equal(actionOpIds.length, 2);
  assert.equal(actionOpIds[0], actionOpIds[1]);
  assert.equal(workspaceWrites, 0);
});

test('Overview and CRM share identical snapshot counts on drilldown, reject invalid URL filters, and enforce clientMode isolation', async context => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  const rawCustomers = [
    {id: 'c1', name: 'Manila Grid', stage: 'S3', status: 'open', tier: 'A', owner: '彭鑫宇', mustReply: true, dueFollowup: true, silentDays: 1, tags: ['volume:large', 'interest:sample']},
    {id: 'c2', name: 'Cebu Home', stage: 'S2', status: 'open', tier: 'B', owner: '', mustReply: false, dueFollowup: false, silentDays: 10, tags: ['concern:price']},
    {id: 'c3', name: 'Davao Won', stage: 'S5', status: 'won', tier: 'C', owner: 'Paul Zhou', mustReply: false, dueFollowup: false, silentDays: 2, tags: ['volume:small']},
    {id: 'c4', name: 'Archived Co', stage: 'S1', status: 'open', tier: 'A', archivedAt: '2026-12-01T00:00:00Z', owner: '彭鑫宇', mustReply: true, tags: ['volume:large']},
  ];
  data.customers = rawCustomers.map(c => ({
    id: c.id, name: c.name, address: '', contact: '', phone: '', registration: '', email: '', note: '',
    disabled: false, version: 1, updated: '2026-12-10T00:00:00Z',
  }));
  const snapshot = makeBrowserCrmSnapshot(rawCustomers);
  const crmRequests = [];
  let inClientModePhase = false;
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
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
    if (pathname.startsWith('/api/crm/')) {
      crmRequests.push({pathname, inClientModePhase});
      if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
      if (pathname === '/api/crm/events') return route.fulfill({json: {events: [], nextCursor: null}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/');
  await page.getByRole('heading', {name: '商机阶段分布'}).waitFor();

  // Drill down from Overview stage funnel S3 -> opens Kanban view with 1 matching opportunity card (BLOCKER 6)
  await page.getByRole('button', {name: /S3 方案已发.*1 个商机/}).click();
  await page.waitForURL(/\/customers\?view=kanban&stage=S3/);
  await page.locator('.crm-kcard').getByText('Manila Grid').waitFor();
  assert.equal(await page.locator('.crm-kcard').count(), 1);

  // Drill down from Overview popular tag -> 1 matching customer row
  await page.goto('https://trade-kit.test/');
  await page.getByRole('button', {name: /价格.*1 位/}).click();
  await page.waitForURL(/\/customers\?view=list&tag=concern%3Aprice/);
  await page.getByText('Cebu Home').waitFor();
  assert.equal(await page.locator('.crm-table tbody tr').count(), 1);

  // Drill down from Overview volume 未分级 -> uses stable tagId and matches 1 row (BLOCKER 7)
  await page.goto('https://trade-kit.test/');
  await page.locator('.ov-donut-legend-row', {hasText: '未分级'}).click();
  await page.waitForURL(/\/customers\?view=list&tag=volume%3Aunclassified/);
  await page.getByText('Cebu Home').waitFor();
  assert.equal(await page.locator('.crm-table tbody tr').count(), 1);

  // Kanban renders all 6 columns including 已成交
  await page.getByRole('tab', {name: /商机看板/}).click();
  await page.getByRole('button', {name: '清除筛选'}).click();
  for (const label of ['S1 线索', 'S2 需求已核实', 'S3 方案已发', 'S4 商务谈判', 'S5 待确认订单', '已成交']) {
    await page.locator('.crm-kanban-head strong', {hasText: label}).waitFor();
  }

  // Invalid URL filter and archived tier mismatch show empty state instead of broadening silently (BLOCKER 8)
  await page.goto('https://trade-kit.test/customers?stage=S9');
  await page.getByText('筛选条件无效或没有匹配的客户').waitFor();
  assert.equal(await page.locator('.crm-table tbody tr').count(), 0);
  await page.goto('https://trade-kit.test/customers?view=archived&tier=C');
  await page.getByText('当前筛选条件下没有已归档客户').waitFor();
  assert.equal(await page.locator('.crm-table tbody tr').count(), 0);

  // Narrow viewport 390px has zero horizontal overflow on Overview and Customers
  await page.setViewportSize({width: 390, height: 844});
  await page.goto('https://trade-kit.test/');
  await page.getByRole('heading', {name: '商机阶段分布'}).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

  // clientMode guard: clears modal + URL internal params and blocks all /api/crm/* requests
  await page.setViewportSize({width: 1280, height: 800});
  await page.goto('https://trade-kit.test/customers?owner=%E5%BD%AD%E9%91%AB%E5%AE%87&filter=must_reply');
  await page.getByText('Manila Grid').waitFor();
  await page.getByRole('button', {name: /记一笔跟进/}).first().click();
  await page.getByRole('dialog').waitFor();

  inClientModePhase = true;
  await page.locator('#app-sidebar').getByRole('button', {name: '开启对外展示模式'}).evaluate(el => el.click());
  await page.getByRole('heading', {name: '客户管理（已隐藏）'}).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.evaluate(() => window.location.search), '');
  assert.equal(await page.getByText('Manila Grid').count(), 0);

  // Navigating to Overview while in clientMode must fire ZERO /api/crm/* requests
  await page.locator('#app-sidebar').getByRole('link', {name: '概览'}).click();
  await page.getByText('对外展示模式已开启').first().waitFor();
  assert.deepEqual(crmRequests.filter(r => r.inClientModePhase), []);
});

test('new customer dual-fault retries keep fixed ID and preserve CRM edits without duplicating (BLOCKER 1)', async context => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  data.customers = [];
  let serverData = structuredClone(data);
  let serverRevision = 1;
  let putAttempt = 0;
  let crmPostAttempt = 0;
  const putPayloads = [];
  const crmPayloads = [];
  const page = await browser.newPage({viewport: {width: 1280, height: 840}});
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
    if (pathname === '/api/state' && request.method() === 'GET') {
      return route.fulfill({json: {revision: serverRevision, data: serverData}});
    }
    if (pathname === '/api/state' && request.method() === 'PUT') {
      putAttempt++;
      const body = request.postDataJSON();
      putPayloads.push(body.data.customers.map(c => ({id: c.id, name: c.name})));
      if (putAttempt === 1) return route.fulfill({status: 500, json: {error: '模拟主档保存失败'}});
      serverRevision++;
      serverData = body.data;
      return route.fulfill({json: {revision: serverRevision, data: serverData}});
    }
    if (pathname === '/api/crm/snapshot') {
      return route.fulfill({json: makeBrowserCrmSnapshot(serverData.customers.map(c => ({id: c.id, name: c.name})))});
    }
    if (pathname.startsWith('/api/crm/customers/') && pathname.endsWith('/timeline')) {
      return route.fulfill({json: {events: [], nextCursor: null}});
    }
    if (pathname.startsWith('/api/crm/customers/') && pathname.endsWith('/actions') && request.method() === 'POST') {
      crmPostAttempt++;
      const body = request.postDataJSON();
      crmPayloads.push(body);
      if (crmPostAttempt === 2) return route.fulfill({status: 500, json: {error: '模拟 CRM 侧车保存失败'}});
      return route.fulfill({json: {opId: body.opId, versions: {profiles: {}, opportunities: {}, catalog: 1}, eventIds: [], recordedAt: new Date().toISOString()}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/customers');
  // Fault A: PUT fails on first save -> retry must NOT show duplicate modal or send two IDs
  await page.getByRole('button', {name: '新建客户'}).click();
  await page.locator('.crm-drawer').getByLabel(/客户 \/ 公司名称/).fill('new2');
  await page.locator('.crm-drawer').getByLabel('跟进人').fill('Tester');
  await page.locator('.crm-drawer').getByRole('button', {name: '保存资料'}).click();
  await page.locator('.toast[data-kind="error"]').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);

  await page.locator('.crm-drawer').getByRole('button', {name: '保存资料'}).click();
  await page.locator('.toast[data-kind="success"]').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  const lastNew2Put = putPayloads.at(-1).filter(c => c.name === 'new2');
  assert.equal(lastNew2Put.length, 1);

  // Fault B: PUT succeeds, CRM POST fails -> drawer switches to created customer, preserves owner & Save stays enabled
  await page.locator('.crm-drawer').getByRole('button', {name: '关闭客户详情'}).click();
  await page.getByRole('button', {name: '新建客户'}).click();
  await page.locator('.crm-drawer').getByLabel(/客户 \/ 公司名称/).fill('new3');
  await page.locator('.crm-drawer').getByLabel('跟进人').fill('Tester3');
  await page.locator('.crm-drawer').getByRole('button', {name: '保存资料'}).click();
  await page.locator('.toast[data-kind="error"]').waitFor();
  assert.equal(await page.locator('.crm-drawer').getByLabel('跟进人').inputValue(), 'Tester3');
  assert.equal(await page.locator('.crm-drawer').getByRole('button', {name: '保存资料'}).isDisabled(), false);

  // Retrying Save submits the exact frozen CRM payload verbatim (same opId, expectedVersions, commands)
  await page.locator('.crm-drawer').getByRole('button', {name: '保存资料'}).click();
  await page.locator('.toast[data-kind="success"]').waitFor();
  assert.equal(crmPayloads.at(-1).commands[0].patch.owner, 'Tester3');
  assert.deepEqual(crmPayloads.at(-1), crmPayloads.at(-2));
});

test('master save awaits flush, disable updates active list after PUT, and drawer guards double-submit & in-flight edits (BLOCKER 2 & 3)', async context => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  data.customers = [{
    id: 'c1', name: 'Alpha Co', address: 'Old Addr', contact: '', phone: '', registration: '', email: '', note: '',
    disabled: false, version: 1, updated: '2026-12-10T00:00:00Z',
  }];
  let serverData = structuredClone(data);
  let serverRevision = 1;
  let putCount = 0;
  let crmPostCount = 0;
  let currentOwner = 'InitialOwner';
  const page = await browser.newPage({viewport: {width: 1280, height: 840}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);
  await page.route('**/*', async route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && request.method() === 'GET') {
      return route.fulfill({json: {revision: serverRevision, data: serverData}});
    }
    if (pathname === '/api/state' && request.method() === 'PUT') {
      putCount++;
      await new Promise(r => setTimeout(r, 200));
      if (putCount === 1) return route.fulfill({status: 500, json: {error: '主档保存失败'}});
      serverRevision++;
      serverData = request.postDataJSON().data;
      return route.fulfill({json: {revision: serverRevision, data: serverData}});
    }
    if (pathname === '/api/crm/snapshot') {
      return route.fulfill({json: makeBrowserCrmSnapshot(serverData.customers.map(c => ({
        id: c.id, name: c.name, disabled: c.disabled, owner: currentOwner, stage: 'S2', tier: 'B',
      })))});
    }
    if (pathname === '/api/crm/customers/c1/timeline') return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname === '/api/crm/customers/c1/actions' && request.method() === 'POST') {
      crmPostCount++;
      const body = request.postDataJSON();
      await new Promise(r => setTimeout(r, 250));
      if (body.commands[0]?.patch?.owner) currentOwner = body.commands[0].patch.owner;
      return route.fulfill({json: {opId: body.opId, versions: {profiles: {c1: crmPostCount + 1}, opportunities: {'opp:c1': 1}, catalog: 1}, eventIds: [], recordedAt: new Date().toISOString()}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/customers');
  await page.getByText('Alpha Co').first().click();
  const drawer = page.locator('.crm-drawer');
  await drawer.waitFor();

  // BLOCKER 2a + R2 #4: master edit PUT fails -> editing the same field and retrying must NOT false-conflict
  await drawer.getByLabel('详细地址').fill('New Addr');
  await drawer.getByRole('button', {name: '保存资料'}).click();
  assert.equal(await page.locator('.toast[data-kind="success"]').count(), 0);
  await page.locator('.toast[data-kind="error"]').waitFor();
  assert.equal(await drawer.getByRole('button', {name: '保存资料'}).isDisabled(), false);
  await drawer.getByLabel('详细地址').fill('Corrected Addr');
  await drawer.getByRole('button', {name: '保存资料'}).click();
  await page.locator('.toast[data-kind="success"]').waitFor();
  assert.equal(serverData.customers[0].address, 'Corrected Addr');

  // BLOCKER 3: double-click only sends 1 POST, and typing while in-flight is NOT wiped on 200
  const ownerInput = drawer.getByLabel('跟进人');
  await ownerInput.fill('SlowOwner');
  const saveBtn = drawer.getByRole('button', {name: '保存资料'});
  await saveBtn.dblclick();
  await ownerInput.fill('NewerOwner');
  await page.waitForTimeout(350);
  assert.equal(crmPostCount, 1);
  assert.equal(await ownerInput.inputValue(), 'NewerOwner');
  assert.equal(await saveBtn.isDisabled(), false);

  // Save newer edit, then test BLOCKER 2b: disable waits for delayed PUT before refreshing active list
  await saveBtn.click();
  await page.waitForTimeout(320);
  await drawer.getByRole('button', {name: '停用'}).click();
  await page.getByText('当前筛选条件下没有客户').waitFor();
  assert.equal(await page.locator('.crm-table tbody tr').count(), 0);
});

test('frozen followup replays verbatim after snapshot refresh and paused draft does not block drawer (BLOCKER 4 & 5)', async context => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  const raw = [
    {id: 'c1', name: 'First Buyer', stage: 'S2', tier: 'B'},
    {id: 'c2', name: 'Second Buyer', stage: 'S3', tier: 'A'},
  ];
  data.customers = raw.map(c => ({
    id: c.id, name: c.name, address: '', contact: '', phone: '', registration: '', email: '', note: '',
    disabled: false, version: 1, updated: '2026-12-10T00:00:00Z',
  }));
  let c1Version = 1;
  const c1Requests = [];
  const page = await browser.newPage({viewport: {width: 1280, height: 840}});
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
    if (pathname === '/api/crm/snapshot') {
      const snap = makeBrowserCrmSnapshot(raw);
      snap.versions.profiles.c1 = c1Version;
      snap.profiles[0].version = c1Version;
      return route.fulfill({json: snap});
    }
    if (pathname.endsWith('/timeline')) return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname === '/api/crm/customers/c1/actions' && request.method() === 'POST') {
      const body = request.postDataJSON();
      c1Requests.push(body);
      if (c1Requests.length === 1) {
        // Simulate server committed (version -> 2) but response failed in transit
        c1Version = 2;
        return route.fulfill({status: 500, json: {error: '连接中断'}});
      }
      return route.fulfill({json: {opId: body.opId, versions: {profiles: {c1: 2}, opportunities: {'opp:c1': 1}, catalog: 1}, eventIds: [body.opId], recordedAt: new Date().toISOString()}});
    }
    if (pathname === '/api/crm/actions' && request.method() === 'POST') {
      const body = request.postDataJSON();
      return route.fulfill({json: {opId: body.opId, versions: {profiles: {c2: 2}, opportunities: {}, catalog: 1}, eventIds: [], recordedAt: new Date().toISOString()}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/customers');
  await page.getByText('First Buyer').waitFor();
  await page.getByRole('button', {name: /记一笔跟进/}).first().click();
  await page.getByLabel('关联客户').selectOption('c1');
  await page.getByLabel(/沟通渠道/).selectOption('邮件');
  await page.getByLabel(/跟进摘要/).fill('发 PI 报价');
  await page.getByRole('button', {name: '保存跟进记录'}).click();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await page.getByRole('button', {name: '保留草稿并收起'}).click();

  // BLOCKER 5: paused draft must NOT block opening another customer's drawer
  await page.getByText('Second Buyer').click();
  await page.locator('.crm-drawer').waitFor();
  assert.equal(await page.locator('.crm-drawer').count(), 1);
  await page.locator('.crm-drawer').getByRole('button', {name: '关闭客户详情'}).click();

  // Trigger snapshot refresh (now snapshot.versions.profiles.c1 === 2!) via batch tier change on c2
  await page.getByLabel('选择 Second Buyer').check();
  await page.getByRole('button', {name: '批量改档位'}).click();
  await page.locator('.toast[data-kind="success"]').waitFor();

  // BLOCKER 4: resuming and submitting MUST replay the frozen request verbatim (same opId AND expectedVersions.profiles.c1 === 1)
  await page.getByRole('button', {name: '继续提交暂存跟进'}).click();
  await page.getByRole('button', {name: '保存跟进记录'}).click();
  await page.getByRole('dialog').waitFor({state: 'detached'});
  assert.equal(c1Requests.length, 2);
  assert.deepEqual(c1Requests[1], c1Requests[0]);
  assert.equal(c1Requests[1].expectedVersions.profiles.c1, 1);
});

test('multi-opp Kanban batch moves exact opp, logs paginate & guard races, and select-all caps at 50 (BLOCKER 6, 9, 10, 11)', async context => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  const many = Array.from({length: 101}, (_, i) => ({
    id: `c${i + 1}`,
    name: `Buyer ${i + 1}`,
    stage: i === 0 ? 'S3' : 'S1',
    status: 'open',
    tier: i === 0 ? 'A' : 'B',
  }));
  data.customers = many.map(c => ({
    id: c.id, name: c.name, address: '', contact: '', phone: '', registration: '', email: '', note: '',
    disabled: false, version: 1, updated: '2026-12-10T00:00:00Z',
  }));
  const snapshot = makeBrowserCrmSnapshot(many);
  // Add a secondary S4 opportunity on c1 (while primary opp:c1 stays S3)
  snapshot.opportunities.push({
    id: 'opp:c1:second', customerId: 'c1', title: 'Second Deal', isPrimary: false,
    stage: 'S4', status: 'open', historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
  });
  snapshot.versions.opportunities['opp:c1:second'] = 1;

  const batchPayloads = [];
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const {pathname, searchParams} = url;
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
    if (pathname === '/api/crm/actions' && request.method() === 'POST') {
      const body = request.postDataJSON();
      batchPayloads.push(body);
      return route.fulfill({json: {opId: body.opId, versions: {profiles: {}, opportunities: {}, catalog: 1}, eventIds: [], recordedAt: new Date().toISOString()}});
    }
    if (pathname === '/api/crm/events') {
      const kind = searchParams.get('kind');
      const cursor = searchParams.get('cursor');
      if (kind === 'stage_change') {
        return route.fulfill({json: {
          events: [{
            id: 'ev-stage', customerId: 'c1', kind: 'stage_change', actor: '测试员',
            occurredAt: '2026-12-18T10:00:00Z', recordedAt: '2026-12-18T10:00:00Z',
            opId: 'op-s', evidenceRefs: [], visibility: 'workspace_shared', summary: '阶段推进到 S4',
          }],
          nextCursor: null,
        }});
      }
      if (!cursor) {
        // Slow initial 'all' response with 50 B-tier events + nextCursor='e49'
        await new Promise(r => setTimeout(r, 220));
        return route.fulfill({json: {
          events: Array.from({length: 50}, (_, idx) => ({
            id: `e${idx}`, customerId: 'c2', kind: 'followup', actor: '测试员',
            occurredAt: '2026-12-17T10:00:00Z', recordedAt: '2026-12-17T10:00:00Z',
            opId: `op-${idx}`, evidenceRefs: [], visibility: 'workspace_shared', summary: `B档记录 ${idx}`,
          })),
          nextCursor: 'e49',
        }});
      }
      return route.fulfill({json: {
        events: [{
          id: 'ev-a-page2', customerId: 'c1', kind: 'followup', actor: '测试员',
          occurredAt: '2026-12-16T10:00:00Z', recordedAt: '2026-12-16T10:00:00Z',
          opId: 'op-a', evidenceRefs: [], visibility: 'workspace_shared', summary: '第二页A档命中记录',
        }],
        nextCursor: null,
      }});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  // BLOCKER 6: Kanban filtered to S4 selects exact opp:c1:second and never mutates hidden primary opp:c1
  await page.goto('https://trade-kit.test/customers?view=kanban&stage=S4');
  await page.locator('.crm-kcard').getByText('Second Deal').waitFor();
  assert.equal(await page.locator('.crm-kcard').count(), 1);
  await page.locator('.crm-kcard input[type="checkbox"]').check();
  await page.getByRole('button', {name: '批量移阶段'}).click();
  await page.locator('.toast[data-kind="success"]').waitFor();
  assert.deepEqual(batchPayloads[0].commands.map(c => c.opportunity.id), ['opp:c1:second']);

  // BLOCKER 11 + R2 #7: Select-all caps at 50, unchecking header after swapping item #1 for #51 clears all
  await page.goto('https://trade-kit.test/customers?view=list');
  const headCheck = page.getByLabel('全选当前列表客户');
  await headCheck.check();
  await page.getByText(/已选 50 位客户/).waitFor();
  const rowChecks = page.locator('.crm-table tbody input[type="checkbox"]');
  await rowChecks.nth(0).uncheck();
  await rowChecks.nth(50).check();
  assert.equal(await headCheck.isChecked(), true);
  await headCheck.click();
  assert.equal(await page.locator('.crm-table tbody input:checked').count(), 0);

  await headCheck.check();
  await page.getByText(/已选 50 位客户/).waitFor();
  await page.getByRole('button', {name: '批量改档位'}).click();
  await page.locator('.toast[data-kind="success"]').waitFor();
  assert.equal(batchPayloads[1].commands.length, 50);

  // BLOCKER 9: Logs tab filtered to tier=A auto-pages past 50 B-tier events to find page 2 A-tier event
  await page.goto('https://trade-kit.test/customers?view=logs&tier=A');
  await page.getByText('第二页A档命中记录').waitFor();

  // BLOCKER 10: Switching kind from slow '全部' to fast '阶段轨迹' never gets overwritten by late '全部'
  await page.goto('https://trade-kit.test/customers?view=logs');
  await page.getByRole('button', {name: '阶段轨迹'}).click();
  await page.getByText('阶段推进到 S4').waitFor();
  await page.waitForTimeout(350);
  await page.getByText('阶段推进到 S4').waitFor();
  assert.equal(await page.getByText('B档记录 0').count(), 0);
});

test('CRM R2 regressions: delayed snapshot freeze, collision refresh failure, slow-save edits, and route re-entry refresh', async context => {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  data.customers = [{
    id: 'c1', name: 'Alpha Co', address: 'Old Addr', contact: '', phone: '', registration: '', email: '', note: '',
    disabled: false, version: 1, updated: '2026-12-10T00:00:00Z',
  }];
  let serverData = structuredClone(data);
  let serverRevision = 1;
  let currentOwner = 'InitialOwner';
  let snapshotCount = 0;
  let failSnapshot = false;
  let slowPutMs = 0;
  let releaseFirstSnapshot;
  const firstSnapshotGate = new Promise(resolve => { releaseFirstSnapshot = resolve; });
  const followupReqs = [];
  let followupMode = 'fail_once';

  const page = await browser.newPage({viewport: {width: 1280, height: 840}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);
  await page.route('**/*', async route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && request.method() === 'GET') {
      return route.fulfill({json: {revision: serverRevision, data: serverData}});
    }
    if (pathname === '/api/state' && request.method() === 'PUT') {
      if (slowPutMs > 0) await new Promise(r => setTimeout(r, slowPutMs));
      serverRevision++;
      serverData = request.postDataJSON().data;
      return route.fulfill({json: {revision: serverRevision, data: serverData}});
    }
    if (pathname === '/api/crm/snapshot') {
      snapshotCount++;
      if (snapshotCount === 1) await firstSnapshotGate;
      if (failSnapshot) return route.fulfill({status: 500, json: {error: '快照暂时不可用'}});
      return route.fulfill({json: makeBrowserCrmSnapshot(serverData.customers.map(c => ({
        id: c.id, name: c.name, disabled: c.disabled, owner: c.id === 'c1' ? currentOwner : '', stage: 'S2', tier: 'B',
      })))});
    }
    if (pathname.endsWith('/timeline')) return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname.startsWith('/api/crm/customers/') && pathname.endsWith('/actions') && request.method() === 'POST') {
      const body = request.postDataJSON();
      followupReqs.push(body);
      if (followupMode === 'fail_once' && followupReqs.length === 1) {
        return route.fulfill({status: 500, json: {error: '网络中断'}});
      }
      if (followupMode === 'op_collision') {
        return route.fulfill({status: 409, json: {error: '操作编号已用于其他请求'}});
      }
      return route.fulfill({json: {opId: body.opId, versions: {profiles: {c1: 2}, opportunities: {'opp:c1': 1}, catalog: 1}, eventIds: [body.opId], recordedAt: new Date().toISOString()}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  // R2 #1: Followup submitted before first snapshot arrives keeps exact frozen opId after snapshot lands & trailing space
  await page.goto('https://trade-kit.test/customers');
  await page.getByRole('button', {name: /记一笔跟进/}).first().click();
  await page.getByLabel('关联客户').selectOption('c1');
  await page.getByLabel(/沟通渠道/).selectOption('邮件');
  await page.getByLabel(/跟进摘要/).fill('发 PI 报价');
  await page.getByRole('button', {name: '保存跟进记录'}).click();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await page.getByRole('button', {name: '保留草稿并收起'}).click();
  releaseFirstSnapshot();
  await page.getByText('Alpha Co').first().waitFor();
  await page.getByRole('button', {name: '继续提交暂存跟进'}).click();
  await page.getByLabel(/跟进摘要/).fill('发 PI 报价 ');
  await page.getByRole('button', {name: '保存跟进记录'}).click();
  await page.getByRole('dialog').waitFor({state: 'detached'});
  assert.equal(followupReqs.length, 2);
  assert.deepEqual(followupReqs[1], followupReqs[0]);

  // R2 #2: 409 opId collision -> refresh failure must keep dialog open with draft & retry button
  followupMode = 'op_collision';
  failSnapshot = true;
  await page.getByRole('button', {name: /记一笔跟进/}).first().click();
  await page.getByLabel('关联客户').selectOption('c1');
  await page.getByLabel(/沟通渠道/).selectOption('邮件');
  await page.getByLabel(/跟进摘要/).fill('待核对跟进');
  await page.getByRole('button', {name: '保存跟进记录'}).click();
  await page.getByRole('button', {name: '刷新并核对'}).click();
  await page.getByRole('dialog').getByText(/刷新客户最新记录失败/).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 1);
  assert.equal(await page.getByLabel(/跟进摘要/).inputValue(), '待核对跟进');
  assert.equal(await page.getByRole('button', {name: '刷新并核对'}).count(), 1);
  failSnapshot = false;
  await page.getByRole('button', {name: '放弃并关闭'}).click();
  await page.getByRole('dialog').waitFor({state: 'detached'});

  // R2 #5a: Reverting address back to Old Addr during slow PUT must not snap back to New Addr
  slowPutMs = 600;
  await page.getByText('Alpha Co').first().click();
  const drawer = page.locator('.crm-drawer');
  const addrInput = drawer.getByLabel('详细地址');
  await addrInput.fill('New Addr');
  await drawer.getByRole('button', {name: '保存资料'}).click();
  await addrInput.fill('Old Addr');
  await page.waitForTimeout(900);
  assert.equal(await addrInput.inputValue(), 'Old Addr');
  assert.equal(await drawer.getByRole('button', {name: '保存资料'}).isDisabled(), false);
  await drawer.getByRole('button', {name: '撤销修改'}).click();
  await drawer.getByRole('button', {name: '关闭客户详情'}).click();

  // R2 #5b: Typing New Owner during slow new-customer PUT with no tier must not be wiped on promotion
  await page.getByRole('button', {name: '新建客户'}).click();
  await drawer.getByLabel(/客户 \/ 公司名称/).fill('NoTierBuyer');
  await drawer.getByLabel('客户档位').selectOption('');
  await drawer.getByRole('button', {name: '保存资料'}).click();
  await drawer.getByLabel('跟进人').fill('New Owner');
  await page.waitForTimeout(900);
  assert.equal(await drawer.getByLabel('跟进人').inputValue(), 'New Owner');
  assert.equal(await drawer.getByRole('button', {name: '保存资料'}).isDisabled(), false);
  await drawer.getByRole('button', {name: '撤销修改'}).click();
  await drawer.getByRole('button', {name: '关闭客户详情'}).click();

  // R2 #6: Navigating away to /records and back to /customers revalidates snapshot
  const snapshotsBeforeLeave = snapshotCount;
  await page.locator('#app-sidebar').getByRole('button', {name: '订单', exact: true}).click();
  await page.locator('a[href="/records"]').first().click();
  await page.waitForURL(/\/records/);
  await page.locator('.crm-table').waitFor({state: 'detached'});
  currentOwner = 'FreshOwner';
  await page.locator('a[href="/customers"]').first().click();
  await page.locator('.crm-table tbody').getByText('FreshOwner').waitFor();
  assert.ok(snapshotCount > snapshotsBeforeLeave);
});

async function openShellPage(context, path, viewport, {withDesktopBridge = false} = {}) {
  const data = upgradeCompanyWorkspace(initialWorkspace());
  const order = createOrder(data.templates[0], data, data.companies[0].id);
  order.customer = 'Apex Solar';
  data.quotes.push(order);
  const page = await browser.newPage({viewport});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(
    ({companyId, enableBridge}) => {
      localStorage.setItem('trade-kit-current-company', companyId);
      if (!enableBridge) return;
      const status = {
        platform: 'whatsapp',
        waState: 'ready',
        waJid: '8613800008801@s.whatsapp.net',
        accountStatus: 'active',
        pendingQueue: 0,
        pendingMedia: 0,
        lastSyncAt: null,
        lastError: '',
        slot: 'primary',
        slots: ['primary'],
      };
      window.__layouts = [];
      window.tradeKitDesktop = {
        setWhatsAppLayout: async layout => { window.__layouts.push(layout); },
        getStatus: async () => status,
        refreshSync: async () => status,
        switchPlatform: async platform => ({...status, platform}),
        switchSlot: async slot => ({...status, slot}),
        addSlot: async () => status,
        fillComposer: async () => ({ok: true}),
        setAutoTranslate: async () => {},
        onStatus: () => () => {},
        onActiveChat: () => () => {},
      };
    },
    {companyId: data.companies[0].id, enableBridge: withDesktopBridge},
  );
  await page.route('**/*', route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/members') return route.fulfill({json: {members: [{id: 'qa', name: '测试员', role: 'admin', createdAt: '2026-10-01T00:00:00Z'}]}} );
    if (pathname === '/api/translation-status') return route.fulfill({json: {available: true, budget: null}});
    if (pathname === '/api/deepseek-config') return route.fulfill({json: {configured: false}});
    if (pathname === '/api/chat/accounts') return route.fulfill({json: {accounts: []}});
    if (pathname === '/api/chat/threads') return route.fulfill({json: {threads: [], hasMore: false}});
    return route.fulfill({status: 200, json: {}});
  });
  await page.goto('https://trade-kit.test' + path);
  return {page, order};
}

test('sidebar tree auto-expands on order entry, bounds collapsed popovers on short viewports, and hides desktop chat child view', async context => {
  const {page, order} = await openShellPage(context, '/records?range=all', {width: 1280, height: 600});
  const sidebar = page.locator('#app-sidebar');
  const orderGroupBtn = sidebar.getByRole('button', {name: '订单'});
  await orderGroupBtn.click();
  assert.equal(await orderGroupBtn.getAttribute('aria-expanded'), 'false');

  await page.getByText(order.number).first().click();
  await page.waitForURL(new RegExp(`/orders/${order.id}`));
  assert.equal(await orderGroupBtn.getAttribute('aria-expanded'), 'true');
  await sidebar.getByRole('link', {name: /买方信息/}).waitFor();
  const docsBranchBtn = sidebar.getByRole('button', {name: /单据视图/});
  assert.equal(await docsBranchBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('[data-order-area="seller"]').evaluate(el => el.open), false);

  await sidebar.getByRole('button', {name: '收起侧边栏'}).click();
  await sidebar.getByRole('button', {name: '订单'}).click();
  const popover = sidebar.locator('.sb-popover');
  await popover.waitFor();
  const box600 = await popover.boundingBox();
  assert.ok(box600 && box600.y >= 10 && box600.y + box600.height <= 600, `600px viewport box: ${JSON.stringify(box600)}`);

  await page.setViewportSize({width: 1280, height: 420});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box420 = await popover.boundingBox();
  assert.ok(box420 && box420.y >= 10 && box420.y + box420.height <= 420, `420px viewport box: ${JSON.stringify(box420)}`);
  await popover.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await popover.getByRole('link', {name: /装箱单/}).click();
  await page.waitForURL(new RegExp(`/orders/${order.id}/packing`));
});

test('collapsed sidebar popover hides desktop bridge child view and restores it on close', async context => {
  const {page} = await openShellPage(context, '/chat?platform=whatsapp', {width: 960, height: 900}, {withDesktopBridge: true});
  const sidebar = page.locator('#app-sidebar');
  await sidebar.getByRole('button', {name: '收起侧边栏'}).click();
  await page.waitForFunction(() => window.__layouts?.length > 0 && window.__layouts.at(-1).visible === true);

  await sidebar.getByRole('button', {name: '设置'}).click();
  await sidebar.locator('.sb-popover').waitFor();
  await page.waitForFunction(() => window.__layouts.at(-1)?.visible === false);

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__layouts.at(-1)?.visible === true);
});

test('company settings keep validation alerts above the fold and wrap long bank names without clipping', async context => {
  const {page} = await openShellPage(context, '/settings?section=companies', {width: 1440, height: 900});
  await page.getByRole('button', {name: '新建公司资料'}).click();
  await page.getByLabel('中文地址').fill('河北省沙河市开发区');
  await page.getByRole('button', {name: '保存公司资料'}).first().click();

  const alert = page.locator('.company-editor [role="alert"]');
  await alert.waitFor();
  const alertBox = await alert.boundingBox();
  assert.ok(alertBox && alertBox.y >= 0 && alertBox.y + alertBox.height <= 900, `alert box: ${JSON.stringify(alertBox)}`);

  await page.setViewportSize({width: 390, height: 844});
  await page.getByRole('button', {name: '添加收款账号'}).click();
  await page.getByLabel(/账号名称/).last().fill('A'.repeat(45));
  const metrics = await page.evaluate(() => {
    const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const buttons = [...document.querySelectorAll('.st-subitem-head .btn')];
    const lastBtn = buttons.at(-1)?.getBoundingClientRect();
    return {overflowX, btnRight: lastBtn ? Math.round(lastBtn.right) : 0};
  });
  assert.equal(metrics.overflowX, 0);
  assert.ok(metrics.btnRight > 0 && metrics.btnRight <= 390, `stop button right: ${metrics.btnRight}`);
});
