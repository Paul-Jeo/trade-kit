import assert from 'node:assert/strict';
import {basename, join} from 'node:path';
import {after, before, test} from 'node:test';
import {newCompany, saveCompany, upgradeCompanyWorkspace} from '../../src/companies.ts';
import {DEFAULT_CRM_TAG_CATALOG} from '../../src/crm-domain.ts';
import {createOrder} from '../../src/documents.ts';
import {initialWorkspace} from '../../src/domain.ts';
import {computeFollowupSchedule} from '../../src/prospect-rules.ts';
import {launchBrowser} from '../runtime.ts';

const qaWorkspace = () => saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
  ...newCompany(),
  id: 'company-qa',
  name: '示例贸易有限公司',
  address: '示例市商务路 1 号',
  contact: '测试联系人',
  phone: '+00 0000 0000',
  email: 'sales@example.test',
});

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
  const data = qaWorkspace();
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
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
  const data = qaWorkspace();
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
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

test('Overview and CRM share identical snapshot counts on drilldown, reject invalid URL filters, and remove presentation toggle', async context => {
  const data = qaWorkspace();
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
  await page.addInitScript(id => {
    localStorage.setItem('trade-kit-current-company', id);
    const noop = () => {};
    window.tradeKitDesktop = {bot: {
      getStatus: async () => ({available: true, deviceBound: true, generation: 1}),
      checkCli: noop, setDefaultEffort: noop, startSmokeTest: noop, cancelRun: noop, revokeDevice: noop,
      onStatus: () => noop, onProgress: () => noop,
      onSchedulerStatus: callback => {
        window.__scheduler = callback;
        return noop;
      },
      getSchedulerStatus: async () => ({available: true, serverBound: true, paused: false, state: 'idle'}),
      triggerOwnRun: async input => {
        window.__syncRun = input;
        return {ok: true};
      },
    }};
  }, data.companies[0].id);
  let undone = false;
  let syncRequested = false;
  let stateReads = 0;
  await page.route('**/*', route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 2, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/state' && request.method() === 'GET') {
      stateReads++;
      return route.fulfill({json: {revision: 1, data}});
    }
    if (pathname === '/api/bots/crm-updates') {
      assert.equal(new URL(request.url()).searchParams.get('customerId'), 'c2');
      return route.fulfill({json: {items: [{jobId: 'job-2', customerId: 'c2', customerName: 'Cebu Home',
        appliedFields: ['客户档位'], canUndo: !undone, appliedAt: new Date().toISOString()}]}});
    }
    if (pathname === '/api/bots/crm-updates/job-2/undo' && request.method() === 'POST') {
      undone = true;
      return route.fulfill({json: {jobId: 'job-2', customerId: 'c2', version: 3, summary: '已撤销 AI 更新'}});
    }
    if (pathname === '/api/crm/customers/c2/timeline') return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname.startsWith('/api/crm/')) {
      crmRequests.push({pathname, inClientModePhase});
      if (pathname === '/api/crm/snapshot') {
        snapshot.profiles[1].tier = syncRequested && !undone ? 'A' : 'B';
        return route.fulfill({json: snapshot});
      }
      if (pathname === '/api/crm/events') return route.fulfill({json: {events: [], nextCursor: null}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/');
  await page.getByRole('heading', {name: '商机阶段'}).waitFor();

  const tierA = page.locator('.ov-tier-row a[href*="tier_a"]');
  await tierA.filter({hasText: /A 档重点客户\s*1\s*人/}).waitFor();
  assert.equal(await page.locator('.ov-bot-banner').count(), 0);
  const beforeRefresh = stateReads;
  syncRequested = true;
  await page.getByRole('button', {name: '同步刷新'}).click();
  await tierA.filter({hasText: /A 档重点客户\s*2\s*人/}).waitFor();
  assert.ok(stateReads > beforeRefresh);
  const sync = await page.evaluate(() => window.__syncRun);
  assert.equal(sync.kind, 'crm_daily');
  assert.equal(sync.autoSyncUnbound, true);
  assert.ok(sync.operationId);
  syncRequested = false;
  await page.evaluate(() => {
    window.__scheduler({state: 'committing', activeRunId: 'scheduled-1'});
    window.__scheduler({state: 'idle', activeRunId: null});
  });
  await tierA.filter({hasText: /A 档重点客户\s*1\s*人/}).waitFor();
  syncRequested = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await tierA.filter({hasText: /A 档重点客户\s*2\s*人/}).waitFor();
  await page.goto('https://trade-kit.test/customers?customer=c2');
  const drawer = page.locator('.crm-drawer');
  await drawer.getByText(/AI 刚更新了客户档位/).waitFor();
  await drawer.locator('.crm-drawer-title small', {hasText: 'A 档'}).waitFor();
  await drawer.getByRole('button', {name: '一键撤销'}).click();
  await drawer.locator('.crm-drawer-title small', {hasText: 'B 档'}).waitFor();
  assert.equal(await drawer.getByText(/AI 刚更新/).count(), 0);
  assert.equal(undone, true);
  await page.goto('https://trade-kit.test/');
  // Drill down from Overview stage funnel S3 -> opens Kanban view with 1 matching opportunity card (BLOCKER 6)
  await page.getByRole('button', {name: /S3 方案已发.*1 个商机/}).click();
  await page.waitForURL(/\/customers\?view=kanban&stage=S3/);
  await page.locator('.crm-kcard').getByText('Manila Grid').waitFor();
  assert.equal(await page.locator('.crm-kcard').count(), 1);

  // Drill down from Overview popular tag -> 1 matching customer row
  await page.goto('https://trade-kit.test/');
  await page.getByRole('button', {name: '热门标签'}).click();
  await page.getByRole('button', {name: /价格.*1 位/}).click();
  await page.waitForURL(/\/customers\?view=list&tag=concern%3Aprice/);
  await page.getByText('Cebu Home').waitFor();
  assert.equal(await page.locator('.crm-table tbody tr').count(), 1);

  // Drill down from Overview volume 未分级 -> uses stable tagId and matches 1 row (BLOCKER 7)
  await page.goto('https://trade-kit.test/');
  await page.locator('.ov-volrow', {hasText: '未分级'}).click();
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
  await page.getByRole('heading', {name: '商机阶段'}).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

  // Presentation mode toggle is permanently removed from sidebar
  await page.setViewportSize({width: 1280, height: 800});
  await page.goto('https://trade-kit.test/customers?owner=%E5%BD%AD%E9%91%AB%E5%AE%87&filter=must_reply');
  await page.getByText('Manila Grid').waitFor();
  assert.equal(await page.locator('#app-sidebar').getByRole('button', {name: /对外展示/}).count(), 0);
});

test('new customer dual-fault retries keep fixed ID and preserve CRM edits without duplicating (BLOCKER 1)', async context => {
  const data = qaWorkspace();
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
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
  const data = qaWorkspace();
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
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
  const data = qaWorkspace();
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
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
  const data = qaWorkspace();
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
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
  const data = qaWorkspace();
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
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
  const data = qaWorkspace();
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/members') return route.fulfill({json: {members: [{id: 'qa', name: '测试员', role: 'admin', createdAt: '2026-10-01T00:00:00Z'}]}} );
    if (pathname === '/api/translation-status') return route.fulfill({json: {available: true, budget: null}});
    if (pathname === '/api/translation-config') return route.fulfill({json: {configured: false, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-flash'}});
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
  await page.locator('.order-heading').getByRole('button', {name: '再次下单'}).waitFor();
  assert.equal(await page.locator('.order-heading').getByRole('button', {name: /快捷更新/}).count(), 0);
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
  await page.getByRole('button', {name: '收起左侧边栏'}).click();
  await page.waitForFunction(() => window.__layouts?.length > 0 && window.__layouts.at(-1).visible === true);

  await sidebar.getByRole('button', {name: '设置'}).click();
  await sidebar.locator('.sb-popover').waitFor();
  await page.waitForFunction(() => window.__layouts.at(-1)?.visible === false);

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__layouts.at(-1)?.visible === true);
});

test('company settings keep validation alerts above the fold and wrap long bank names without clipping', async context => {
  const {page} = await openShellPage(context, '/settings?section=companies', {width: 1440, height: 900});
  const sidebar = page.locator('#app-sidebar');
  assert.equal(await page.locator('.st-subnav').count(), 0);
  assert.equal(await sidebar.locator('.sb-footer').getByRole('button', {name: '设置'}).count(), 0);
  const settingsGroupBtn = sidebar.locator('.sb-nav').getByRole('button', {name: '设置', exact: true});
  assert.equal(await settingsGroupBtn.getAttribute('aria-expanded'), 'true');
  await sidebar.locator('.sb-nav').getByRole('link', {name: '成员'}).click();
  await page.waitForURL(/\/settings\?section=members/);
  assert.equal(await page.locator('.st-subnav').count(), 0);
  await sidebar.locator('.sb-nav').getByRole('link', {name: '公司资料'}).click();
  await page.waitForURL(/\/settings\?section=companies/);

  // Settings center uses --paper-stage backdrop + centered 980px --surface sheet with --paper-shadow at 1440px and with 312px Global Bot sidebar
  const settingsCenterDesktop = await page.evaluate(() => {
    const mainEl = document.querySelector('.main-shell');
    const main = mainEl.getBoundingClientRect();
    const pageEl = document.querySelector('.settings-page');
    const el = pageEl.getBoundingClientRect();
    const style = getComputedStyle(pageEl);
    const panelEl = document.querySelector('.settings-section > div:not([hidden]) > .panel');
    const panelStyle = getComputedStyle(panelEl);
    return {
      maxWidth: style.maxWidth,
      width: Math.round(el.width),
      leftGap: Math.round(el.left - main.left),
      rightGap: Math.round(main.right - el.right),
      stageBg: getComputedStyle(mainEl).backgroundColor,
      panelBg: panelStyle.backgroundColor,
      panelShadow: panelStyle.boxShadow,
      panelRadius: panelStyle.borderRadius,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  assert.equal(settingsCenterDesktop.maxWidth, '980px');
  assert.ok(settingsCenterDesktop.width <= 980, `expected settings-page <= 980px, got ${settingsCenterDesktop.width}`);
  assert.ok(
    Math.abs(settingsCenterDesktop.leftGap - settingsCenterDesktop.rightGap) <= 2,
    `expected centered settings-page: leftGap=${settingsCenterDesktop.leftGap}, rightGap=${settingsCenterDesktop.rightGap}`,
  );
  assert.notEqual(settingsCenterDesktop.stageBg, settingsCenterDesktop.panelBg, 'settings stage --paper-stage must contrast against --surface panel');
  assert.notEqual(settingsCenterDesktop.panelShadow, 'none', 'settings panel must render --paper-shadow on desktop');
  assert.equal(settingsCenterDesktop.panelRadius, '10px');
  assert.equal(settingsCenterDesktop.overflowX, 0);

  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor();
  const settingsWithBot = await page.evaluate(() => {
    const main = document.querySelector('.main-shell').getBoundingClientRect();
    const el = document.querySelector('.settings-page').getBoundingClientRect();
    return {
      leftGap: Math.round(el.left - main.left),
      rightGap: Math.round(main.right - el.right),
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  assert.ok(
    Math.abs(settingsWithBot.leftGap - settingsWithBot.rightGap) <= 2,
    `expected centered settings-page with Bot sidebar: ${JSON.stringify(settingsWithBot)}`,
  );
  assert.equal(settingsWithBot.overflowX, 0);
  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});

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
    const panelEl = document.querySelector('.settings-section > div:not([hidden]) > .panel');
    const panelStyle = getComputedStyle(panelEl);
    return {
      overflowX,
      btnRight: lastBtn ? Math.round(lastBtn.right) : 0,
      panelShadow: panelStyle.boxShadow,
      panelRadius: panelStyle.borderRadius,
    };
  });
  assert.equal(metrics.overflowX, 0);
  assert.equal(metrics.panelShadow, 'none', '390px mobile settings must drop paper shadow');
  assert.equal(metrics.panelRadius, '0px', '390px mobile settings must drop rounded corners');
  assert.ok(metrics.btnRight > 0 && metrics.btnRight <= 390, `stop button right: ${metrics.btnRight}`);
});

test('PR 4 chat 312px right panel, AI review modal, archive modal, Copilot quick replies, and Plan A distillation', async context => {
  const data = qaWorkspace();
  data.customers = [
    {
      id: 'cust-1',
      name: 'Manila Solar Trading',
      address: '120 Ayala Ave, Makati',
      contact: 'Carlos Cruz',
      phone: '+63 917 555 0101',
      registration: '',
      email: 'carlos@manilasolar.ph',
      note: '长期老客，偏好马尼拉北港整柜',
      language: 'en',
      currency: 'USD',
      disabled: false,
      version: 1,
      updated: '2026-12-18T00:00:00Z',
    },
  ];

  const accountId = '11111111-1111-4111-8111-111111111111';
  const linkedThreadId = '22222222-2222-4222-8222-222222222222';
  const unlinkedThreadId = '33333333-3333-4333-8333-333333333333';
  const msgId = '44444444-4444-4444-8444-444444444444';
  const mediaId = '55555555-5555-4555-8555-555555555555';
  const suggestionId = '66666666-6666-4666-8666-666666666666';

  let snapshot = makeBrowserCrmSnapshot([
    {
      id: 'cust-1',
      name: 'Manila Solar Trading',
      stage: 'S2',
      status: 'open',
      tier: 'A',
      owner: '测试员',
      cityPort: '马尼拉港',
      mustReply: true,
      dueFollowup: true,
      tags: ['interest:sample', 'concern:price', 'concern:delivery', 'role:importer'],
    },
  ]);
  snapshot.profiles[0].needs = '550W 双面组件 2 柜';
  snapshot.profiles[0].nextAction = '发 CIF 报价单';
  snapshot.profiles[0].nextFollowup = '2026-12-19';

  const docs = [
    {
      mediaId,
      messageId: msgId,
      threadId: linkedThreadId,
      accountId,
      filename: 'Manila-RFQ-2026.pdf',
      detectedMime: 'application/pdf',
      sizeBytes: 245760,
      status: 'parsed',
      metadata: {pages: 3},
      uncoveredReason: null,
    },
    {
      mediaId: '77777777-7777-4777-8777-777777777777',
      messageId: msgId,
      threadId: linkedThreadId,
      accountId,
      filename: 'site-photo.png',
      detectedMime: 'image/png',
      sizeBytes: 512000,
      status: 'metadata_only',
      metadata: {width: 1200, height: 800},
      uncoveredReason: '图片内容未自动识别，可手工记录',
    },
  ];

  const extractedSuggestion = {
    id: suggestionId,
    entityType: 'customer',
    entityId: 'cust-1',
    accountId,
    tagId: 'interest:customization',
    dedupeKey: 'tag:interest:customization',
    evidenceVersion: 'ev-ver-1',
    status: 'pending',
    evidenceRefs: [
      {kind: 'attachment', platform: 'whatsapp', accountId, threadId: linkedThreadId, mediaId, messageId: msgId},
    ],
    payload: {
      reason: '客户在询价 PDF 中要求定制贴牌 Logo',
      quote: 'Need OEM logo printed on 550W panels',
      location: '[第 1 页]',
      tagLabel: '定制',
      dimension: 'interest',
    },
  };

  const linkedThread = {
    id: linkedThreadId,
    waAccountId: accountId,
    accountWaJid: '8613800008801@s.whatsapp.net',
    accountLabel: '主号',
    memberId: 'qa',
    memberName: '测试员',
    platform: 'whatsapp',
    peerJid: '639175550101@s.whatsapp.net',
    peerPhone: '+63 917 555 0101',
    peerName: 'Carlos Cruz',
    isGroup: false,
    customerId: 'cust-1',
    customer: {id: 'cust-1', name: 'Manila Solar Trading', contact: 'Carlos Cruz', phone: '+63 917 555 0101'},
    customerCandidates: [],
    detectedLang: 'en',
    lastMsgAt: '2026-12-18T11:30:00Z',
    lastDirection: 'in',
    lastPreview: 'Need OEM logo printed on 550W panels',
    needsReply: true,
    messageCount: 1,
  };
  const unlinkedThread = {
    id: unlinkedThreadId,
    waAccountId: accountId,
    accountWaJid: '8613800008801@s.whatsapp.net',
    accountLabel: '主号',
    memberId: 'qa',
    memberName: '测试员',
    platform: 'whatsapp',
    peerJid: '639175559999@s.whatsapp.net',
    peerPhone: '+63 917 555 9999',
    peerName: 'New Prospect',
    isGroup: false,
    customerId: null,
    customer: null,
    customerCandidates: [{id: 'cust-1', name: 'Manila Solar Trading', contact: 'Carlos Cruz', phone: '+63 917 555 0101'}],
    detectedLang: 'en',
    lastMsgAt: '2026-12-18T10:00:00Z',
    lastDirection: 'in',
    lastPreview: 'Hello, price list please',
    needsReply: true,
    messageCount: 1,
  };

  let extractedOnce = false;
  let suggestionsAccepted = false;
  let workspaceWrites = 0;
  let inClientModePhase = false;
  const crmActionPayloads = [];
  const crmRequestsAfterClientMode = [];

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
    const url = new URL(request.url());
    const {pathname, searchParams} = url;
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/state' && request.method() !== 'GET') {
      workspaceWrites++;
      return route.fulfill({status: 500, json: {error: 'unexpected workspace write'}});
    }
    if (pathname === '/api/chat/accounts') {
      return route.fulfill({
        json: {
          accounts: [
            {
              id: accountId,
              memberId: 'qa',
              memberName: '测试员',
              platform: 'whatsapp',
              waJid: '8613800008801@s.whatsapp.net',
              displayPhone: '+86 138 0000 8801',
              label: '主号',
              status: 'active',
              lastSyncAt: '2026-12-18T12:00:00Z',
              createdAt: '2026-12-01T00:00:00Z',
            },
          ],
        },
      });
    }
    if (pathname === '/api/chat/threads') {
      return route.fulfill({
        json: {
          threads: [linkedThread, unlinkedThread],
          hasMore: false,
        },
      });
    }
    if (pathname === `/api/chat/threads/${linkedThreadId}/messages`) {
      return route.fulfill({
        json: {
          thread: linkedThread,
          messages: [
            {
              id: msgId,
              threadId: linkedThreadId,
              direction: 'in',
              bodyText: 'Need OEM logo printed on 550W panels, port Manila',
              translatedText: '需要在 550W 组件上定制贴牌 Logo，马尼拉港',
              detectedLang: 'en',
              msgType: 'chat',
              sentAt: '2026-12-18T11:30:00Z',
              createdAt: '2026-12-18T11:30:00Z',
              editedAt: null,
              deletedAt: null,
              revisionsCount: 0,
              ack: null,
              media: [],
            },
          ],
          hasMore: false,
        },
      });
    }
    if (pathname === `/api/chat/threads/${unlinkedThreadId}/messages`) {
      return route.fulfill({json: {thread: unlinkedThread, messages: [], hasMore: false}});
    }
    if (pathname === `/api/chat/threads/${linkedThreadId}/customer-context`) {
      return route.fulfill({
        json: {
          threadId: linkedThreadId,
          linkedCustomer: {
            id: 'cust-1',
            name: 'Manila Solar Trading',
            contact: 'Carlos Cruz',
            phone: '+63 917 555 0101',
            email: 'carlos@manilasolar.ph',
            address: '120 Ayala Ave, Makati',
            language: 'en',
            currency: 'USD',
            note: '长期老客，偏好马尼拉北港整柜',
            recentOrders: [],
          },
          candidates: [],
          recentSuggestions: [],
        },
      });
    }
    if (pathname === `/api/chat/threads/${unlinkedThreadId}/customer-context`) {
      return route.fulfill({
        json: {
          threadId: unlinkedThreadId,
          linkedCustomer: null,
          candidates: [{id: 'cust-1', name: 'Manila Solar Trading', contact: 'Carlos Cruz', phone: '+63 917 555 0101'}],
          recentSuggestions: [],
        },
      });
    }
    if (pathname.startsWith('/api/crm/')) {
      if (inClientModePhase) crmRequestsAfterClientMode.push(pathname);
      if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
      if (pathname === '/api/crm/customers/cust-1/suggestions') {
        return route.fulfill({
          json: {
            customerId: 'cust-1',
            suggestions: extractedOnce && !suggestionsAccepted ? [extractedSuggestion] : [],
            latestJob: extractedOnce
              ? {
                  jobId: 'job-1',
                  accountId,
                  threadId: linkedThreadId,
                  customerId: 'cust-1',
                  bindingGeneration: 'bg-1',
                  evidenceVersion: 'ev-ver-1',
                  profileHints: {needs: '550W 定制贴牌组件 2 柜', cycle: '月度补货'},
                  stageHint: 'S3',
                  followupDraft: {
                    summary: '客户发来 550W 贴牌询价单',
                    detail: '含 OEM 贴牌需求，马尼拉港',
                    evidenceRefs: [
                      {kind: 'message', platform: 'whatsapp', accountId, threadId: linkedThreadId, messageId: msgId},
                    ],
                    evidenceExcerpts: [
                      {quote: 'Need OEM logo printed on 550W panels, port Manila', location: '聊天消息'},
                    ],
                  },
                  uncoveredScope: ['site-photo.png：图片内容未自动识别，可手工记录'],
                }
              : null,
            documents: docs,
          },
        });
      }
      if (pathname === `/api/crm/threads/${linkedThreadId}/extract` && request.method() === 'POST') {
        extractedOnce = true;
        return route.fulfill({
          json: {
            jobId: 'job-1',
            accountId,
            threadId: linkedThreadId,
            customerId: 'cust-1',
            bindingGeneration: 'bg-1',
            evidenceVersion: 'ev-ver-1',
            upToDate: false,
            profileHints: {needs: '550W 定制贴牌组件 2 柜', cycle: '月度补货'},
            stageHint: 'S3',
            followupDraft: {
              summary: '客户发来 550W 贴牌询价单',
              detail: '含 OEM 贴牌需求，马尼拉港',
              evidenceRefs: [
                {kind: 'message', platform: 'whatsapp', accountId, threadId: linkedThreadId, messageId: msgId},
              ],
              evidenceExcerpts: [
                {quote: 'Need OEM logo printed on 550W panels, port Manila', location: '聊天消息'},
              ],
            },
            uncoveredScope: ['site-photo.png：图片内容未自动识别，可手工记录'],
            suggestions: [extractedSuggestion],
            documents: docs,
          },
        });
      }
      if (pathname === '/api/crm/customers/cust-1/timeline') {
        const cursor = searchParams.get('cursor');
        if (!cursor) {
          return route.fulfill({
            json: {
              events: [
                {
                  id: 'ev-1',
                  customerId: 'cust-1',
                  kind: 'followup',
                  actor: '测试员',
                  occurredAt: '2026-12-18T09:00:00Z',
                  recordedAt: '2026-12-18T09:00:00Z',
                  opId: 'op-ev-1',
                  evidenceRefs: [],
                  visibility: 'workspace_shared',
                  summary: '首次报价沟通',
                  detail: '确认 550W 规格与交期',
                  channel: 'WhatsApp',
                },
              ],
              nextCursor: 'cursor-page-2',
            },
          });
        }
        return route.fulfill({
          json: {
            events: [
              {
                id: 'ev-2',
                customerId: 'cust-1',
                kind: 'stage_change',
                actor: '测试员',
                occurredAt: '2026-12-15T08:00:00Z',
                recordedAt: '2026-12-15T08:00:00Z',
                opId: 'op-ev-2',
                evidenceRefs: [],
                visibility: 'workspace_shared',
                summary: '阶段推进到 S2',
              },
            ],
            nextCursor: null,
          },
        });
      }
      if (pathname === '/api/crm/customers/cust-1/actions' && request.method() === 'POST') {
        const body = request.postDataJSON();
        crmActionPayloads.push(body);
        const isAiReview = body.commands.some(c => c.kind === 'decide_suggestion');
        if (isAiReview && crmActionPayloads.filter(p => p.commands.some(c => c.kind === 'decide_suggestion')).length === 1) {
          return route.fulfill({status: 500, json: {error: '模拟提交超时'}});
        }
        if (isAiReview) {
          suggestionsAccepted = true;
          snapshot = structuredClone(snapshot);
          snapshot.versions.profiles['cust-1'] += 1;
          snapshot.profiles[0].version = snapshot.versions.profiles['cust-1'];
          snapshot.profiles[0].needs = '550W 定制贴牌组件 2 柜';
          snapshot.profiles[0].cycle = '月度补货';
          snapshot.tagLinks.push({
            entityType: 'customer',
            entityId: 'cust-1',
            tagId: 'interest:customization',
            source: 'ai',
            acceptance: 'confirmed',
            evidenceVersion: 'ev-ver-1',
          });
        }
        return route.fulfill({
          json: {
            opId: body.opId,
            versions: snapshot.versions,
            eventIds: [body.opId],
            recordedAt: new Date().toISOString(),
          },
        });
      }
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/chat?platform=whatsapp');
  const rightPanel = page.locator('.chat-right-panel');
  await rightPanel.getByRole('link', {name: 'Manila Solar Trading'}).waitFor();
  await rightPanel.locator('.chat-crm-tag-pill').first().waitFor();

  // 1. Verify 312px minimal layout: only 2 inline selects, <=3 gray tags + overflow, no emoji, no expanded timeline/docs, zero overflow
  const panelMetrics = await rightPanel.evaluate(el => {
    const text = el.textContent ?? '';
    return {
      width: Math.round(el.getBoundingClientRect().width),
      overflowX: el.scrollWidth - el.clientWidth,
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      selectCount: el.querySelectorAll('.chat-crm-panel select').length,
      tagCount: el.querySelectorAll('.chat-crm-tag-pill').length,
      overflowBadge: el.querySelector('.chat-crm-tag-more')?.textContent?.trim() ?? '',
      hasEmoji: /[✨🔥💤🚀]/.test(text),
      hasInlineEvidence: text.includes('Need OEM logo'),
      hasRecentDocsBlock: text.includes('最近跟进与文档'),
    };
  });
  assert.ok(panelMetrics.width <= 316 && panelMetrics.width >= 290, `right panel width: ${panelMetrics.width}`);
  assert.equal(panelMetrics.overflowX, 0);
  assert.equal(panelMetrics.docOverflowX, 0);
  assert.equal(panelMetrics.selectCount, 2);
  assert.equal(panelMetrics.tagCount, 3);
  assert.equal(panelMetrics.overflowBadge, '+1');
  assert.equal(panelMetrics.hasEmoji, false);
  assert.equal(panelMetrics.hasInlineEvidence, false);
  assert.equal(panelMetrics.hasRecentDocsBlock, false);

  // Merged 翻译与会话设置 accordion is collapsed by default, fits without truncation at 312px (NIT), and reveals both settings & internal note on expand
  const settingsTrigger = rightPanel.getByRole('button', {name: /翻译与会话设置/});
  assert.equal(await settingsTrigger.getAttribute('aria-expanded'), 'false');
  const settingsSummaryOverflow = await settingsTrigger
    .locator('.chat-accordion-summary')
    .evaluate(el => el.scrollWidth - el.clientWidth);
  assert.equal(settingsSummaryOverflow, 0);
  await settingsTrigger.click();
  await rightPanel.getByText('接收消息实时翻译').waitFor();
  await rightPanel.getByText('长期老客，偏好马尼拉北港整柜').waitFor();
  await settingsTrigger.click();

  // Inline stage/tier selects & lightweight + 记跟进 modal commit atomically without touching workspace_state
  await rightPanel.getByLabel('商机阶段').selectOption('S3');
  await page.locator('.toast[data-kind="success"]').waitFor();
  assert.ok(crmActionPayloads.some(p => p.commands.some(c => c.kind === 'save_opportunity' && c.opportunity.stage === 'S3')));

  await rightPanel.getByRole('button', {name: /记跟进/}).click();
  const followupDialog = page.getByRole('dialog');
  await followupDialog.getByText('记一笔跟进').waitFor();
  await followupDialog.getByLabel(/跟进摘要/).fill('已发样品报价单');
  await followupDialog.getByRole('button', {name: '保存跟进记录'}).click();
  await followupDialog.waitFor({state: 'detached'});
  assert.ok(crmActionPayloads.some(p => p.commands.some(c => c.kind === 'record_event' && c.event.summary === '已发样品报价单')));
  assert.equal(workspaceWrites, 0);

  // 2. Extract chat要点 -> review modal -> check readable width & zero overflow at 1440px and 390px (BLOCKER #1) -> evidence collapsed by default -> expand -> failed commit preserves draft & retries same opId
  await rightPanel.getByRole('button', {name: '整理聊天要点'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('核对聊天提炼要点').waitFor();

  for (const vp of [{width: 1440, height: 900}, {width: 390, height: 844}, {width: 320, height: 640}]) {
    await page.setViewportSize(vp);
    const modalMetrics = await dialog.evaluate(el => {
      const main = el.querySelector('.chat-ai-item-main');
      const box = el.querySelector('.chat-ai-check-row input[type="checkbox"]');
      return {
        overflowX: el.scrollWidth - el.clientWidth,
        mainWidth: main ? Math.round(main.getBoundingClientRect().width) : 0,
        checkboxWidth: box ? Math.round(box.getBoundingClientRect().width) : 0,
      };
    });
    assert.ok(modalMetrics.overflowX <= 0, `${vp.width}px modal overflowX: ${modalMetrics.overflowX}`);
    assert.ok(modalMetrics.mainWidth >= 120, `${vp.width}px mainWidth: ${modalMetrics.mainWidth}`);
    assert.ok(modalMetrics.checkboxWidth > 0 && modalMetrics.checkboxWidth <= 20, `${vp.width}px checkboxWidth: ${modalMetrics.checkboxWidth}`);
  }
  await page.setViewportSize({width: 1440, height: 900});

  const evidenceToggle = dialog.getByRole('button', {name: /查看依据来源/});
  assert.equal(await evidenceToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await dialog.getByText('Need OEM logo printed on 550W panels').count(), 0);
  await evidenceToggle.click();
  assert.equal(await evidenceToggle.getAttribute('aria-expanded'), 'true');
  await dialog.getByText('Need OEM logo printed on 550W panels').first().waitFor();
  await dialog.getByText('[第 1 页]').waitFor();
  await dialog.getByText(/图片内容未自动识别/).waitFor();

  // Stage hint must be unchecked by default
  const stageCheck = dialog.getByLabel(/推进主商机阶段/);
  assert.equal(await stageCheck.isChecked(), false);

  // Edit followup summary, first submit fails (500) -> preserves edit -> retry sends identical opId atomically without leaking latestSummary
  await dialog.getByLabel('跟进摘要').fill('已确认 550W 贴牌询价单');
  await dialog.getByRole('button', {name: /确认采纳所选/}).click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await dialog.getByLabel('跟进摘要').inputValue(), '已确认 550W 贴牌询价单');

  await dialog.getByRole('button', {name: /确认采纳所选/}).click();
  await dialog.waitFor({state: 'detached'});

  const aiSubmissions = crmActionPayloads.filter(p => p.commands.some(c => c.kind === 'decide_suggestion'));
  assert.equal(aiSubmissions.length, 2);
  assert.equal(aiSubmissions[0].opId, aiSubmissions[1].opId);
  assert.deepEqual(aiSubmissions[0], aiSubmissions[1]);
  const aiProfileCmd = aiSubmissions[1].commands.find(c => c.kind === 'update_profile');
  assert.equal(aiProfileCmd?.patch.needs, '550W 定制贴牌组件 2 柜');
  assert.equal(aiProfileCmd?.patch.latestSummary, undefined);
  const aiEventCmd = aiSubmissions[1].commands.find(c => c.kind === 'record_event');
  assert.equal(aiEventCmd?.event.kind, 'chat_summary');
  assert.equal(aiEventCmd?.event.visibility, 'account_scoped');
  assert.ok(!aiSubmissions[1].commands.some(c => c.kind === 'save_opportunity'));
  assert.equal(workspaceWrites, 0);

  // BLOCKER #5: After saving followup draft (leaving stageHint unchecked), reopening review modal (even after tab switch) must NOT re-check or re-submit the saved draft
  await rightPanel.getByRole('tab', {name: 'Bot'}).click();
  await rightPanel.getByRole('tab', {name: '客户信息'}).click();
  await rightPanel.getByRole('button', {name: /刚聊的内容有 1 项新信息/}).click();
  await dialog.getByText('核对聊天提炼要点').waitFor();
  assert.equal(await dialog.getByLabel('跟进摘要').count(), 0);
  await dialog.getByRole('button', {name: '稍后处理'}).click();
  await dialog.waitFor({state: 'detached'});

  // 3. Complete archive modal: timeline pagination, documents tab, contact & rebind tab
  await rightPanel.getByRole('button', {name: /完整档案/}).click();
  await dialog.getByText('首次报价沟通').waitFor();
  await dialog.getByRole('button', {name: '加载更早记录'}).click();
  await dialog.getByText('阶段推进到 S2').waitFor();

  await dialog.getByRole('tab', {name: /往来文档/}).click();
  await dialog.getByText('Manila-RFQ-2026.pdf').waitFor();
  await dialog.getByText('已解析').waitFor();
  await dialog.getByText('site-photo.png').waitFor();
  await dialog.getByText('图片内容未自动识别，可手工记录').waitFor();

  await dialog.getByRole('tab', {name: '联系与换绑'}).click();
  await dialog.getByText('carlos@manilasolar.ph').waitFor();
  await dialog.getByRole('button', {name: '更换客户'}).waitFor();
  await dialog.getByRole('button', {name: '解绑客户'}).waitFor();
  await dialog.getByRole('button', {name: '关闭', exact: true}).click();
  await dialog.waitFor({state: 'detached'});

  // 4. Bot tab contains upward quick-replies popover with add & render
  await rightPanel.getByRole('tab', {name: 'Bot'}).click();
  const qrTrigger = rightPanel.getByRole('button', {name: /快捷话术/});
  await qrTrigger.click();
  await rightPanel.getByRole('button', {name: '新增话术'}).click();
  await rightPanel.getByLabel('标题').fill('确认马尼拉交期');
  await rightPanel.getByLabel('内容').fill('Lead time is 12 days to Manila port.');
  await rightPanel.getByRole('button', {name: '保存话术'}).click();
  await rightPanel.getByText('确认马尼拉交期').waitFor();

  // 5. Unlinked thread keeps 3 quick actions (no duplicate Copilot button) and candidates
  await rightPanel.getByRole('tab', {name: '客户信息'}).click();
  await page.locator('.chat-thread-item', {hasText: 'New Prospect'}).click();
  await rightPanel.getByRole('button', {name: '一键建档'}).waitFor();
  assert.equal(await rightPanel.locator('.chat-rp-quick-actions .chat-rp-action-tile').count(), 3);
  assert.equal(await rightPanel.getByRole('button', {name: /快捷改绑|快捷更新/}).count(), 0);
  await rightPanel.getByText('号码匹配').waitFor();

  // 6. Plan A distillation invariants: persistent filed bar hidden, language/metrics/history removed, presentation mode removed
  await page.locator('.chat-thread-item', {hasText: 'Manila Solar Trading'}).click();
  await rightPanel.getByRole('link', {name: 'Manila Solar Trading'}).waitFor();
  assert.equal(await rightPanel.locator('.chat-filing-bar.is-filed').count(), 0);
  assert.equal(await page.locator('#app-sidebar').getByRole('button', {name: /对外展示/}).count(), 0);
});

test('PR 4 R1 regressions: conflict refresh failure, GET/extract race, missing/late snapshot freeze, text-only account_scoped evidence, lost reasons, and AI prefill', async context => {
  const data = qaWorkspace();
  data.customers = [
    {
      id: 'cust-r1',
      name: 'Cebu Energy Corp',
      address: '',
      contact: 'Mia Tan',
      phone: '+63 917 555 2026',
      registration: '',
      email: 'mia@cebuenergy.ph',
      note: '',
      language: 'en',
      currency: 'USD',
      disabled: false,
      version: 1,
      updated: '2026-12-18T00:00:00Z',
    },
  ];

  const accountId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const threadId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const msgId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const suggestionId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  const thread = {
    id: threadId,
    waAccountId: accountId,
    accountWaJid: '8613800008802@s.whatsapp.net',
    accountLabel: '副号',
    memberId: 'qa',
    memberName: '测试员',
    platform: 'whatsapp',
    peerJid: '639175552026@s.whatsapp.net',
    peerPhone: '+63 917 555 2026',
    peerName: 'Mia Tan',
    isGroup: false,
    customerId: 'cust-r1',
    customer: {id: 'cust-r1', name: 'Cebu Energy Corp', contact: 'Mia Tan', phone: '+63 917 555 2026'},
    customerCandidates: [],
    detectedLang: 'en',
    lastMsgAt: '2026-12-18T11:30:00Z',
    lastDirection: 'in',
    lastPreview: 'Need 400W quote to Cebu port',
    needsReply: false,
    messageCount: 1,
  };

  let snapshotMode = 'fail'; // 'fail' | 'ok' | 'updated_needs'
  let suggestionsMode = 'hold_first'; // 'hold_first' | 'ok' | 'fail' | 'text_only' | 'invalid_evidence'
  let actionMode = 'ok'; // 'ok' | 'conflict_409' | 'fail_500_once'
  let fail500Count = 0;
  let r1SuggestionDecided = false;
  let releaseHeldGet;
  const heldGetPromise = new Promise(resolve => { releaseHeldGet = resolve; });
  let heldGetSeen = false;
  const actionPayloads = [];

  const textRef = {kind: 'message', platform: 'whatsapp', accountId, threadId, messageId: msgId};
  const tagSuggestion = {
    id: suggestionId,
    entityType: 'customer',
    entityId: 'cust-r1',
    accountId,
    tagId: 'concern:price',
    dedupeKey: 'tag:concern:price',
    evidenceVersion: 'ev-r1-1',
    status: 'pending',
    evidenceRefs: [textRef],
    payload: {
      reason: '客户询问阶梯折扣价',
      quote: 'Can you lower price for 2 containers?',
      location: '聊天消息',
      tagLabel: '价格',
      dimension: 'concern',
    },
  };

  const makeSnapshot = (needs = '') => {
    const snap = makeBrowserCrmSnapshot([
      {id: 'cust-r1', name: 'Cebu Energy Corp', stage: 'S2', status: 'open', tier: 'B', owner: '测试员'},
    ]);
    snap.profiles[0].needs = needs;
    return snap;
  };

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
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/chat/accounts') {
      return route.fulfill({
        json: {
          accounts: [
            {
              id: accountId, memberId: 'qa', memberName: '测试员', platform: 'whatsapp',
              waJid: '8613800008802@s.whatsapp.net', displayPhone: '+86 138 0000 8802',
              label: '副号', status: 'active', lastSyncAt: '2026-12-18T12:00:00Z', createdAt: '2026-12-01T00:00:00Z',
            },
          ],
        },
      });
    }
    if (pathname === '/api/chat/threads') return route.fulfill({json: {threads: [thread], hasMore: false}});
    if (pathname === `/api/chat/threads/${threadId}/messages`) return route.fulfill({json: {thread, messages: [], hasMore: false}});
    if (pathname === `/api/chat/threads/${threadId}/customer-context`) {
      return route.fulfill({
        json: {
          threadId,
          linkedCustomer: {
            id: 'cust-r1', name: 'Cebu Energy Corp', contact: 'Mia Tan', phone: '+63 917 555 2026',
            email: 'mia@cebuenergy.ph', address: '', language: 'en', currency: 'USD', note: '', recentOrders: [],
          },
          candidates: [],
          recentSuggestions: [],
        },
      });
    }
    if (pathname === '/api/crm/snapshot') {
      if (snapshotMode === 'fail') return route.fulfill({status: 500, json: {error: '快照暂时不可用'}});
      return route.fulfill({json: makeSnapshot(snapshotMode === 'updated_needs' ? '400W 宿务港整柜' : '')});
    }
    if (pathname === '/api/crm/customers/cust-r1/timeline') {
      return route.fulfill({json: {events: [], nextCursor: null}});
    }
    if (pathname === '/api/crm/customers/cust-r1/suggestions') {
      if (suggestionsMode === 'hold_first' && !heldGetSeen) {
        heldGetSeen = true;
        await heldGetPromise;
        return route.fulfill({json: {customerId: 'cust-r1', suggestions: [], latestJob: null, documents: []}});
      }
      if (suggestionsMode === 'fail') {
        return route.fulfill({status: 500, json: {error: '读取往来文档与建议失败'}});
      }
      return route.fulfill({
        json: {
          customerId: 'cust-r1',
          suggestions: r1SuggestionDecided ? [] : [tagSuggestion],
          latestJob: {
            jobId: 'job-r1', accountId, threadId, customerId: 'cust-r1', bindingGeneration: 'bg-r1',
            evidenceVersion: 'ev-r1-1', profileHints: {needs: '400W 宿务港整柜'}, stageHint: null,
            followupDraft: {
              summary: '客户询 400W 整柜底价', detail: 'Private chat detail',
              evidenceRefs: [textRef],
              evidenceExcerpts: [{quote: 'Can you lower price for 2 containers?', location: '聊天消息'}],
            },
            uncoveredScope: [],
          },
          documents: [],
        },
      });
    }
    if (pathname === `/api/crm/threads/${threadId}/extract` && request.method() === 'POST') {
      if (suggestionsMode === 'text_only') {
        return route.fulfill({
          json: {
            jobId: 'job-text', accountId, threadId, customerId: 'cust-r1', bindingGeneration: 'bg-r1',
            evidenceVersion: 'ev-text-only', upToDate: false, profileHints: {}, stageHint: null,
            followupDraft: {
              summary: '纯文字聊天摘要', detail: '仅限本账号查看的私密底价讨论',
              evidenceRefs: [textRef],
              evidenceExcerpts: [{quote: 'Private text-only quote line', location: '聊天消息'}],
            },
            uncoveredScope: [], suggestions: [], documents: [],
          },
        });
      }
      if (suggestionsMode === 'invalid_evidence') {
        return route.fulfill({
          json: {
            jobId: 'job-inv', accountId, threadId, customerId: 'cust-r1', bindingGeneration: 'bg-r1',
            evidenceVersion: 'ev-invalid', upToDate: false, profileHints: {cycle: '季度补货'}, stageHint: null,
            followupDraft: {
              summary: '已撤回消息草稿', detail: '原消息已撤回',
              evidenceRefs: [],
              evidenceExcerpts: [],
            },
            uncoveredScope: [], suggestions: [], documents: [],
          },
        });
      }
      return route.fulfill({
        json: {
          jobId: 'job-r1', accountId, threadId, customerId: 'cust-r1', bindingGeneration: 'bg-r1',
          evidenceVersion: 'ev-r1-1', upToDate: false, profileHints: {needs: '400W 宿务港整柜'}, stageHint: null,
          followupDraft: {
            summary: '客户询 400W 整柜底价', detail: 'Private chat detail',
            evidenceRefs: [textRef],
            evidenceExcerpts: [{quote: 'Can you lower price for 2 containers?', location: '聊天消息'}],
          },
          uncoveredScope: [], suggestions: [tagSuggestion], documents: [],
        },
      });
    }
    if (pathname === '/api/crm/customers/cust-r1/actions' && request.method() === 'POST') {
      const body = request.postDataJSON();
      actionPayloads.push(body);
      if (actionMode === 'conflict_409') {
        return route.fulfill({status: 409, json: {error: 'CRM 信息已更新，请刷新后重试', versions: {profiles: {'cust-r1': 2}, opportunities: {'opp:cust-r1': 1}, catalog: 1}}});
      }
      if (actionMode === 'fail_500_once' && fail500Count === 0) {
        fail500Count++;
        return route.fulfill({status: 500, json: {error: '网络中断'}});
      }
      if (body.commands.some(c => c.kind === 'decide_suggestion')) {
        r1SuggestionDecided = true;
      }
      return route.fulfill({json: {opId: body.opId, versions: {profiles: {'cust-r1': 2}, opportunities: {'opp:cust-r1': 1}, catalog: 1}, eventIds: [body.opId], recordedAt: new Date().toISOString()}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/chat?platform=whatsapp');
  const rightPanel = page.locator('.chat-right-panel');
  await rightPanel.getByRole('link', {name: 'Cebu Energy Corp'}).waitFor();

  // BLOCKER #3: Held initial GET /suggestions vs newer POST /extract + user edit
  await rightPanel.getByRole('button', {name: '整理聊天要点'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('核对聊天提炼要点').waitFor();
  await dialog.getByLabel('跟进摘要').fill('EDITED SUMMARY');
  releaseHeldGet();
  await page.waitForTimeout(150);
  assert.equal(await dialog.getByLabel('跟进摘要').inputValue(), 'EDITED SUMMARY');
  await dialog.getByText('400W 宿务港整柜').waitFor();

  // BLOCKER #4a: Missing snapshot blocks versionless write, preserves draft, and offers reload button
  await dialog.getByRole('button', {name: /确认采纳所选/}).click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(actionPayloads.length, 0);
  assert.equal(await dialog.getByLabel('跟进摘要').inputValue(), 'EDITED SUMMARY');

  snapshotMode = 'ok';
  await dialog.getByRole('button', {name: '重新读取客户状态'}).click();
  await dialog.getByRole('button', {name: '重新读取客户状态'}).waitFor({state: 'detached'});

  // BLOCKER #2a: 409 conflict refresh where GET /suggestions returns 500 keeps conflict state, draft & no false success toast
  actionMode = 'conflict_409';
  suggestionsMode = 'fail';
  await dialog.getByRole('button', {name: /确认采纳所选/}).click();
  await dialog.getByRole('button', {name: '刷新最新状态'}).waitFor();
  await dialog.getByRole('button', {name: '刷新最新状态'}).click();
  await dialog.getByText(/刷新最新状态失败/).waitFor();
  assert.equal(await dialog.getByLabel('跟进摘要').inputValue(), 'EDITED SUMMARY');
  assert.equal(await dialog.getByRole('button', {name: '刷新最新状态'}).count(), 1);
  assert.equal(await page.locator('.toast[data-kind="info"]', {hasText: '已刷新客户最新状态'}).count(), 0);

  // Recover conflict refresh and test BLOCKER #4b: 500 failure + background snapshot change replays exact frozen opId & commands
  suggestionsMode = 'ok';
  await dialog.getByRole('button', {name: '刷新最新状态'}).click();
  await dialog.getByRole('button', {name: /刷新最新状态|刷新中/}).waitFor({state: 'detached'});
  actionPayloads.length = 0;
  actionMode = 'fail_500_once';
  await dialog.getByRole('button', {name: /确认采纳所选/}).click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(actionPayloads.length, 1);

  // Even if snapshot changes meanwhile so profile.needs matches hint, retry MUST replay verbatim
  snapshotMode = 'updated_needs';
  suggestionsMode = 'fail'; // next loadSuggestions after commit will fail -> populates documentsError
  await dialog.getByRole('button', {name: /确认采纳所选/}).click();
  await dialog.waitFor({state: 'detached'});
  assert.equal(actionPayloads.length, 2);
  assert.deepEqual(actionPayloads[1], actionPayloads[0]);

  // BLOCKER #2b: Archive modal documents tab shows fetch error + retry button instead of fake empty list
  await rightPanel.getByRole('button', {name: /完整档案/}).click();
  await dialog.getByRole('tab', {name: /往来文档/}).click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await dialog.getByText('该客户暂无已上传的往来文档').count(), 0);
  suggestionsMode = 'ok';
  await dialog.getByRole('button', {name: '重试'}).click();
  await dialog.getByText('该客户暂无已上传的往来文档').waitFor();
  await dialog.getByRole('button', {name: '关闭', exact: true}).click();
  await dialog.waitFor({state: 'detached'});

  // BLOCKER #6a & #8: Text-only extraction -> shows collapsed 查看依据来源 -> AI prefill inside + 记跟进 uses account_scoped chat_summary without latestSummary
  actionMode = 'ok';
  actionPayloads.length = 0;
  suggestionsMode = 'text_only';
  await rightPanel.getByRole('button', {name: '整理聊天要点'}).click();
  await dialog.getByText('核对聊天提炼要点').waitFor();
  const textEvidenceBtn = dialog.getByRole('button', {name: /查看依据来源/});
  assert.equal(await textEvidenceBtn.getAttribute('aria-expanded'), 'false');
  await textEvidenceBtn.click();
  await dialog.getByText('Private text-only quote line').waitFor();
  await dialog.getByRole('button', {name: '稍后处理'}).click();
  await dialog.waitFor({state: 'detached'});

  // BLOCKER #8: Open + 记跟进 -> click 填入 AI 整理草稿 -> submits account_scoped chat_summary & never writes profile.latestSummary
  await rightPanel.getByRole('button', {name: /记跟进/}).click();
  await dialog.getByRole('button', {name: '填入 AI 整理草稿'}).click();
  assert.equal(await dialog.getByLabel(/跟进摘要/).inputValue(), '纯文字聊天摘要');
  await dialog.getByRole('button', {name: '保存跟进记录'}).click();
  await dialog.waitFor({state: 'detached'});
  assert.equal(actionPayloads.length, 1);
  const prefillEv = actionPayloads[0].commands.find(c => c.kind === 'record_event');
  assert.equal(prefillEv?.event.kind, 'chat_summary');
  assert.equal(prefillEv?.event.visibility, 'account_scoped');
  assert.deepEqual(prefillEv?.event.evidenceRefs, [textRef]);
  assert.equal(actionPayloads[0].commands.some(c => c.kind === 'update_profile' && c.patch.latestSummary !== undefined), false);

  // BLOCKER #6b: Invalidated draft evidence (evidenceRefs: []) keeps draft readable but disables checkbox
  suggestionsMode = 'invalid_evidence';
  await rightPanel.getByRole('button', {name: '整理聊天要点'}).click();
  await dialog.getByText('核对聊天提炼要点').waitFor();
  await dialog.getByText(/对应聊天依据已失效/).waitFor();
  const draftCheck = dialog.getByLabel(/同步保存跟进记录/);
  assert.equal(await draftCheck.isDisabled(), true);
  assert.equal(await draftCheck.isChecked(), false);
  await dialog.getByRole('button', {name: '稍后处理'}).click();
  await dialog.waitFor({state: 'detached'});

  // BLOCKER #7a: Inline stage select -> 'lost' requires choosing loss_reason tag before submitting
  actionPayloads.length = 0;
  await rightPanel.getByLabel('商机阶段').selectOption('lost');
  await dialog.getByRole('heading', {name: '确认标记输单'}).waitFor();
  assert.equal(actionPayloads.length, 0);
  const confirmLostBtn = dialog.getByRole('button', {name: '确认标记输单'});
  assert.equal(await confirmLostBtn.isDisabled(), true);
  await dialog.getByRole('button', {name: '价格不合适'}).click();
  assert.equal(await confirmLostBtn.isDisabled(), false);
  await confirmLostBtn.click();
  await dialog.waitFor({state: 'detached'});
  assert.equal(actionPayloads.length, 1);
  const lostCmd = actionPayloads[0].commands.find(c => c.kind === 'save_opportunity');
  assert.equal(lostCmd?.opportunity.status, 'lost');
  assert.equal(lostCmd?.opportunity.stage, 'S2');
  assert.equal(lostCmd?.opportunity.lostFromStage, 'S2');
  assert.deepEqual(lostCmd?.opportunity.lossReasonTagIds, ['loss_reason:price']);

  // BLOCKER #7b: FollowupModal -> selecting 'lost' without loss_reason tag blocks submit until selected
  actionPayloads.length = 0;
  await rightPanel.getByRole('button', {name: /记跟进/}).click();
  await dialog.getByLabel(/跟进摘要/).fill('客户转向低价竞品');
  await dialog.locator('summary').click();
  await dialog.getByLabel('商机阶段').selectOption('lost');
  await dialog.getByRole('button', {name: '保存跟进记录'}).click();
  await dialog.getByText(/请至少选择 1 项丢单原因/).waitFor();
  assert.equal(actionPayloads.length, 0);
  await dialog.getByRole('button', {name: '价格不合适'}).click();
  await dialog.getByRole('button', {name: '保存跟进记录'}).click();
  await dialog.waitFor({state: 'detached'});
  const followupLostCmd = actionPayloads[0].commands.find(c => c.kind === 'save_opportunity');
  assert.deepEqual(followupLostCmd?.opportunity.lossReasonTagIds, ['loss_reason:price']);
});

test('PR 4 R2 regressions: job-version conflict guard, atomic partial refresh, extract-cancels-loading, invalid-only draft view, and re-lost stage', async context => {
  const data = qaWorkspace();
  data.customers = [{
    id: 'cust-r2', name: 'Davao Solar Grid', address: '', contact: 'Leo', phone: '+63 917 888 0002',
    registration: '', email: '', note: '', language: 'en', currency: 'USD',
    disabled: false, version: 1, updated: '2026-12-18T00:00:00Z',
  }];
  const accountId = 'a2222222-2222-4222-8222-222222222222';
  const threadId = 'b2222222-2222-4222-8222-222222222222';
  const msg1 = 'c2222222-2222-4222-8222-222222222221';
  const msg2 = 'c2222222-2222-4222-8222-222222222222';
  const thread = {
    id: threadId, waAccountId: accountId, accountWaJid: '8613800008802@s.whatsapp.net',
    accountLabel: '主号', memberId: 'qa', memberName: '测试员', platform: 'whatsapp',
    peerJid: '639178880002@s.whatsapp.net', peerPhone: '+63 917 888 0002', peerName: 'Leo',
    isGroup: false, customerId: 'cust-r2',
    customer: {id: 'cust-r2', name: 'Davao Solar Grid', contact: 'Leo', phone: '+63 917 888 0002'},
    customerCandidates: [], detectedLang: 'en', lastMsgAt: '2026-12-18T12:00:00Z',
    lastDirection: 'in', lastPreview: 'Check 600W panels', needsReply: false, messageCount: 1,
  };

  let snapshot = makeBrowserCrmSnapshot([
    {id: 'cust-r2', name: 'Davao Solar Grid', stage: 'S2', status: 'open', tier: 'B', owner: '测试员'},
  ]);
  let snapshotFail = false;
  let suggestionsBehavior = 'hold_first';
  let extractBehavior = 'invalid_only';
  let actionBehavior = 'ok';
  let releaseHeldGet;
  const heldGetGate = new Promise(resolve => { releaseHeldGet = resolve; });
  let getCount = 0;
  const actionPayloads = [];

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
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
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/chat/accounts') {
      return route.fulfill({json: {accounts: [{
        id: accountId, memberId: 'qa', memberName: '测试员', platform: 'whatsapp',
        waJid: '8613800008802@s.whatsapp.net', displayPhone: '+86 138 0000 8802',
        label: '主号', status: 'active', lastSyncAt: '2026-12-18T12:00:00Z', createdAt: '2026-12-01T00:00:00Z',
      }]}});
    }
    if (pathname === '/api/chat/threads') return route.fulfill({json: {threads: [thread], hasMore: false}});
    if (pathname === `/api/chat/threads/${threadId}/messages`) return route.fulfill({json: {thread, messages: [], hasMore: false}});
    if (pathname === `/api/chat/threads/${threadId}/customer-context`) {
      return route.fulfill({json: {
        threadId, linkedCustomer: {id: 'cust-r2', name: 'Davao Solar Grid', contact: 'Leo', phone: '+63 917 888 0002', email: '', address: '', language: 'en', currency: 'USD', note: '', recentOrders: []},
        candidates: [], recentSuggestions: [],
      }});
    }
    if (pathname === '/api/crm/snapshot') {
      if (snapshotFail) return route.fulfill({status: 500, json: {error: 'snapshot failed'}});
      return route.fulfill({json: snapshot});
    }
    if (pathname === '/api/crm/customers/cust-r2/timeline') return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname === '/api/crm/customers/cust-r2/suggestions') {
      getCount++;
      if (suggestionsBehavior === 'hold_first' && getCount === 1) {
        await heldGetGate;
        return route.fulfill({json: {customerId: 'cust-r2', suggestions: [], latestJob: null, documents: []}});
      }
      if (suggestionsBehavior === 'empty') {
        return route.fulfill({json: {customerId: 'cust-r2', suggestions: [], latestJob: null, documents: []}});
      }
      if (suggestionsBehavior === 'job2') {
        return route.fulfill({json: {
          customerId: 'cust-r2', suggestions: [], documents: [],
          latestJob: {
            jobId: 'job-2', accountId, threadId, customerId: 'cust-r2',
            bindingGeneration: 'bg-2', evidenceVersion: 'ev-ver-2',
            profileHints: {}, stageHint: null, uncoveredScope: [],
            followupDraft: {
              summary: 'NEW JOB', detail: 'NEW NOTES',
              evidenceRefs: [{kind: 'message', platform: 'whatsapp', accountId, threadId, messageId: msg2}],
              evidenceExcerpts: [{quote: 'NEW SOURCE', location: 'chat'}],
            },
          },
        }});
      }
      return route.fulfill({json: {customerId: 'cust-r2', suggestions: [], latestJob: null, documents: []}});
    }
    if (pathname === `/api/crm/threads/${threadId}/extract` && request.method() === 'POST') {
      if (extractBehavior === 'invalid_only') {
        return route.fulfill({json: {
          jobId: 'job-inv-only', accountId, threadId, customerId: 'cust-r2',
          bindingGeneration: 'bg-2', evidenceVersion: 'ev-inv-only', upToDate: false,
          profileHints: {}, stageHint: null, uncoveredScope: [], suggestions: [], documents: [],
          followupDraft: {summary: '无依据草稿', detail: '仅展示不可提交', evidenceRefs: [], evidenceExcerpts: []},
        }});
      }
      return route.fulfill({json: {
        jobId: 'job-1', accountId, threadId, customerId: 'cust-r2',
        bindingGeneration: 'bg-2', evidenceVersion: 'ev-ver-1', upToDate: false,
        profileHints: {}, stageHint: null, uncoveredScope: [], suggestions: [], documents: [],
        followupDraft: {
          summary: 'JOB ONE', detail: 'OLD NOTES',
          evidenceRefs: [{kind: 'message', platform: 'whatsapp', accountId, threadId, messageId: msg1}],
          evidenceExcerpts: [{quote: 'OLD SOURCE', location: 'chat'}],
        },
      }});
    }
    if (pathname === '/api/crm/customers/cust-r2/actions' && request.method() === 'POST') {
      const body = request.postDataJSON();
      actionPayloads.push(body);
      if (actionBehavior === 'conflict_409') {
        return route.fulfill({status: 409, json: {error: 'CRM 信息已更新，请刷新后重试', versions: snapshot.versions}});
      }
      const oppCmd = body.commands.find(c => c.kind === 'save_opportunity');
      if (oppCmd) {
        snapshot = structuredClone(snapshot);
        snapshot.opportunities[0] = {...oppCmd.opportunity, version: snapshot.opportunities[0].version + 1};
        snapshot.versions.opportunities['opp:cust-r2'] = snapshot.opportunities[0].version;
      }
      return route.fulfill({json: {opId: body.opId, versions: snapshot.versions, eventIds: [body.opId], recordedAt: new Date().toISOString()}});
    }
    errors.push(`${request.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/chat?platform=whatsapp');
  const desk = page.locator('.chat-right-panel');
  const dialog = page.getByRole('dialog');
  await desk.getByRole('link', {name: 'Davao Solar Grid'}).waitFor();

  // R2 #4 & #3: Invalid-only draft opens read-only modal AND cancelling held GET clears archive documents loading
  await desk.getByRole('button', {name: '整理聊天要点'}).click();
  await dialog.getByText(/对应聊天依据已失效/).waitFor();
  assert.equal(await dialog.getByLabel(/同步保存跟进记录/).isDisabled(), true);
  releaseHeldGet();
  await dialog.getByRole('button', {name: '稍后处理'}).click();
  await dialog.waitFor({state: 'detached'});
  await desk.getByRole('button', {name: /整理草稿依据已失效/}).waitFor();

  await desk.getByRole('button', {name: /完整档案/}).click();
  await dialog.getByRole('tab', {name: /往来文档/}).click();
  await dialog.getByText('该客户暂无已上传的往来文档').waitFor();
  assert.equal(await dialog.getByText('正在读取往来文档…').count(), 0);
  await dialog.getByRole('button', {name: '关闭', exact: true}).click();
  await dialog.waitFor({state: 'detached'});

  // R2 #2: Half-failed conflict refresh (snapshot 500 + suggestions 200 empty) keeps draft & modal intact
  extractBehavior = 'job1';
  await desk.getByRole('button', {name: /重新整理聊天要点/}).click();
  await dialog.getByLabel('跟进摘要').waitFor();
  await dialog.getByLabel('跟进摘要').fill('EDITED JOB ONE');
  actionBehavior = 'conflict_409';
  await dialog.getByRole('button', {name: /确认采纳所选/}).click();
  await dialog.getByRole('button', {name: '刷新最新状态'}).waitFor();

  snapshotFail = true;
  suggestionsBehavior = 'empty';
  await dialog.getByRole('button', {name: '刷新最新状态'}).click();
  await dialog.getByText(/刷新最新状态失败/).waitFor();
  assert.equal(await dialog.getByLabel('跟进摘要').inputValue(), 'EDITED JOB ONE');
  assert.equal(await dialog.getByRole('button', {name: /确认采纳所选/}).isDisabled(), false);

  // R2 #1: Conflict refresh succeeds with job-2 -> keeps old edit unchecked & blocks binding old text to msg2
  snapshotFail = false;
  suggestionsBehavior = 'job2';
  await dialog.getByRole('button', {name: '刷新最新状态'}).click();
  await dialog.getByRole('button', {name: /刷新最新状态|刷新中/}).waitFor({state: 'detached'});
  assert.equal(await dialog.getByLabel('跟进摘要').inputValue(), 'EDITED JOB ONE');
  assert.equal(await dialog.getByLabel(/同步保存跟进记录/).isChecked(), false);
  assert.equal(await dialog.getByRole('button', {name: /确认采纳所选/}).isDisabled(), true);
  // Adopting latest draft cleanly switches text & version to job-2
  await dialog.getByRole('button', {name: '采用最新草稿'}).click();
  assert.equal(await dialog.getByLabel('跟进摘要').inputValue(), 'NEW JOB');
  assert.equal(await dialog.getByLabel(/同步保存跟进记录/).isChecked(), true);
  actionBehavior = 'ok';
  actionPayloads.length = 0;
  await dialog.getByRole('button', {name: /确认采纳所选/}).click();
  await dialog.waitFor({state: 'detached'});
  const committedEv = actionPayloads[0]?.commands.find(c => c.kind === 'record_event')?.event;
  assert.equal(committedEv?.summary, 'NEW JOB');
  assert.equal(committedEv?.evidenceRefs[0]?.messageId, msg2);

  // R2 #5: Lost at S2 -> reopen to S4 -> lost again via inline & followup MUST record lostFromStage='S4'
  actionPayloads.length = 0;
  await desk.getByLabel('商机阶段').selectOption('lost');
  await dialog.getByRole('button', {name: '价格不合适'}).click();
  await dialog.getByRole('button', {name: '确认标记输单'}).click();
  await dialog.waitFor({state: 'detached'});
  assert.equal(actionPayloads.at(-1).commands[0].opportunity.lostFromStage, 'S2');

  await desk.getByLabel('商机阶段').selectOption('S4');
  await page.locator('.toast[data-kind="success"]').waitFor();
  await desk.getByLabel('商机阶段').selectOption('lost');
  // Reopening after prior loss must require re-confirming loss reason (button disabled until chosen)
  assert.equal(await dialog.getByRole('button', {name: '确认标记输单'}).isDisabled(), true);
  await dialog.getByRole('button', {name: '价格不合适'}).click();
  await dialog.getByRole('button', {name: '确认标记输单'}).click();
  await dialog.waitFor({state: 'detached'});
  assert.equal(actionPayloads.at(-1).commands[0].opportunity.lostFromStage, 'S4');

  await desk.getByLabel('商机阶段').selectOption('S3');
  await page.waitForTimeout(200);
  await desk.getByRole('button', {name: /记跟进/}).click();
  await dialog.getByLabel(/跟进摘要/).fill('再次输单测试');
  await dialog.locator('summary').click();
  await dialog.getByLabel('商机阶段').selectOption('lost');
  await dialog.getByRole('button', {name: '价格不合适'}).click();
  await dialog.getByRole('button', {name: '保存跟进记录'}).click();
  await dialog.waitFor({state: 'detached'});
  const finalOpp = actionPayloads.at(-1).commands.find(c => c.kind === 'save_opportunity')?.opportunity;
  assert.equal(finalOpp?.lostFromStage, 'S3');
});

test('team account form keeps drafts, verifies registration once and keeps members out of admin setup', async context => {
  const page = await browser.newPage({viewport: {width: 360, height: 720}, colorScheme: 'dark'});
  context.after(() => page.close());
  page.setDefaultTimeout(5000);
  const member = {id: 'new-member', name: '小林', role: 'member'};
  const posts = [];
  let sessionReads = 0;
  await page.route('**/*', route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/api/session') {
      if (posts.length && ++sessionReads === 1) return route.abort();
      return route.fulfill({json: {configured: true, allowRegistration: true, user: posts.length ? member : null}});
    }
    if (pathname === '/api/register') {
      posts.push(request.postDataJSON());
      return route.fulfill({json: {user: member}});
    }
    if (pathname === '/api/state') return route.fulfill({json: {revision: 1, data: initialWorkspace()}});
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });
  await page.goto('https://vela.test/');
  const input = name => page.locator(`input[name="${name}"]`);
  const login = page.getByRole('tab', {name: '登录'});
  await input('identifier').fill('已有账号');
  await input('password').fill('old-login');
  await login.press('ArrowRight');
  await input('phone').fill('+84 901-234-567');
  assert.equal(await input('password').inputValue(), '');
  await input('phone').press('Escape');
  assert.equal(await input('identifier').inputValue(), '已有账号');
  await login.press('End');
  assert.equal(await input('phone').inputValue(), '+84 901-234-567');
  await input('name').fill('小林');
  await input('password').fill('pass1234');
  await input('confirm').fill('password');
  await input('confirm').press('Enter');
  await page.getByText('两次密码不一致').waitFor();
  assert.equal(posts.length, 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await input('phone').evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 16));
  await input('confirm').fill('pass1234');
  await input('confirm').press('Enter');
  await page.getByRole('button', {name: '重新确认登录'}).click();
  await page.getByRole('button', {name: '刷新公司列表'}).waitFor();
  assert.equal(await page.getByText('新建公司资料').count(), 0);
  assert.deepEqual(posts, [{name: '小林', phone: '+84901234567', password: 'pass1234'}]);
});

test('first-time admin on an empty database lands directly on the create-company wizard', async context => {
  let state = {revision: 0, data: null};
  const page = await browser.newPage({viewport: {width: 1280, height: 800}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') {
      return route.fulfill({json: {configured: true, openAccess: false, standalone: true, user: {id: 'local-admin', role: 'admin', name: '本机管理员'}}});
    }
    if (pathname === '/api/bots/me') {
      return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    }
    if (pathname === '/api/crm/snapshot') {
      return route.fulfill({json: makeBrowserCrmSnapshot([])});
    }
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: state});
    if (pathname === '/api/state' && req.method() === 'PUT') {
      const body = req.postDataJSON();
      state = {revision: state.revision + 1, data: body.data};
      return route.fulfill({json: state});
    }
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });
  await page.goto('https://vela.test/');
  await page.getByRole('heading', {name: '新建公司资料'}).waitFor();
  await page.getByLabel(/中文名称/).fill('新世纪外贸有限公司');
  await page.getByRole('button', {name: '保存公司资料'}).first().click();
  await page.getByRole('link', {name: /订单/}).first().waitFor();
  assert.equal(state.data?.companies?.length, 1);
  assert.equal(state.data?.companies?.[0]?.name, '新世纪外贸有限公司');
});

test('Bots & Copilot Orca geometry guard: 44px headers, single focus rings, 28/32px controls, serial PATCH, and 390/420px unclipped picker', async context => {
  const nowIso = new Date().toISOString();
  const botId = '11111111-1111-4111-8111-111111111111';
  const chatId = '22222222-2222-4222-8222-222222222222';
  const accId = '33333333-3333-4333-8333-333333333333';
  const threadId = '44444444-4444-4444-8444-444444444444';
  const custId = 'cust-1';

  const data = qaWorkspace();
  data.customers = [{
    id: custId, name: '胡志明太阳能源', contact: 'Minh', phone: '+84 901234567',
    email: 'minh@solar.vn', address: 'Ho Chi Minh City', note: '', disabled: false, version: 1, updated: nowIso,
  }];

  const mockBot = {
    id: botId, name: '外贸跟单助手', description: '跟进客户询价', avatar: 'robot', presetKind: 'crm',
    agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', effort: 'medium', thinkingEnabled: false,
    permissionMode: 'full-access', autoSyncUnbound: true,
    lookAround: {on: true, every: '2h', weekdaysOnly: true, focus: '', activeFrom: '09:00', activeTo: '22:00', timeZone: 'Asia/Shanghai'},
    tidyUp: {on: true, every: 'night', at: '23:00', autoApplyLowRisk: false},
    notifications: {muted: false, onFinish: true, onNeedYou: true},
    coreGrants: {
      schemaVersion: 2, enabled: true, writeMode: 'direct',
      modules: {overview: true, crm: true, orders: true, products: true, glossary: true, companies: true, templates: true, kb: true, chat: true, settings: true},
      allowAllAccounts: true, accountIds: [], allowAllCompanies: true, companyIds: [], allowAllCustomers: true, allowProposals: true,
    },
    enabledSkillIds: ['vela-builtin-vela-quote-assistant'], workspacePath: null, docRevision: 1, profileVersion: 1, scopeVersion: 1,
    paused: false, soul: 'SOUL', memory: 'MEMORY', enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso, updatedAt: nowIso,
  };

  let pendingPatchGate = null;
  let patchStartedCount = 0;
  const patchBodies = [];

  const holdNextPatch = () => {
    let resolveStarted;
    let release;
    const started = new Promise(r => { resolveStarted = r; });
    const hold = new Promise(r => { release = r; });
    pendingPatchGate = {resolveStarted, hold};
    return {started, release};
  };

  const parseShadowPx = sh => {
    if (!sh || sh === 'none' || /rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(sh)) return null;
    return [...sh.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map(m => Math.abs(Number(m[1])));
  };
  const hasVisibleShadow = sh => {
    const px = parseShadowPx(sh);
    return Boolean(px && px.some(v => v > 0));
  };
  const hasVisibleRing = sh => {
    const px = parseShadowPx(sh);
    return Boolean(px && px.length >= 4 && (px[2] > 0 || px[3] > 0));
  };

  const assertSingleFocusRing = async (inputSel, containerSel) => {
    await page.locator(inputSel).focus();
    await page.waitForFunction(sel => {
      const box = document.querySelector(sel);
      if (!box) return false;
      const sh = getComputedStyle(box).boxShadow;
      if (!sh || sh === 'none' || /rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(sh)) return false;
      const px = [...sh.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map(m => Math.abs(Number(m[1])));
      return px.length >= 4 && (px[2] > 0 || px[3] > 0);
    }, containerSel);
    const focusInfo = await page.evaluate(({inputSel, containerSel}) => {
      const input = document.querySelector(inputSel);
      const box = document.querySelector(containerSel);
      const is = input ? getComputedStyle(input) : null;
      const bs = box ? getComputedStyle(box) : null;
      return {
        isFocused: Boolean(input && document.activeElement === input),
        innerShadow: is?.boxShadow ?? null,
        innerOutlineStyle: is?.outlineStyle ?? null,
        innerOutlineWidth: is?.outlineWidth ?? null,
        outerShadow: bs?.boxShadow ?? null,
      };
    }, {inputSel, containerSel});
    assert.equal(focusInfo.isFocused, true, `${inputSel} must hold active focus`);
    assert.equal(hasVisibleShadow(focusInfo.innerShadow), false, `unexpected inner focus shadow on ${inputSel}: ${focusInfo.innerShadow}`);
    assert.ok(
      focusInfo.innerOutlineStyle === 'none' || focusInfo.innerOutlineWidth === '0px',
      `unexpected inner focus outline on ${inputSel}: ${focusInfo.innerOutlineStyle} ${focusInfo.innerOutlineWidth}`,
    );
    assert.ok(
      hasVisibleRing(focusInfo.outerShadow),
      `missing visible outer focus ring (blur/spread > 0) on ${containerSel}: ${focusInfo.outerShadow}`,
    );
  };

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(({companyId, botId}) => {
    localStorage.setItem('trade-kit-current-company', companyId);
    window.tradeKitDesktop = {
      bot: {
        getStatus: async () => ({available: true, generation: 1, cliState: 'ready', containment: 'windows_job_object', deviceBound: true, deviceFingerprintShort: 'a1b2c3d4e5f6', activeRunId: '', activePhase: 'idle', defaultEffort: 'medium', error: ''}),
        checkCli: async () => ({available: true, generation: 1, cliState: 'ready', containment: 'windows_job_object', deviceBound: true, deviceFingerprintShort: 'a1b2c3d4e5f6', activeRunId: '', activePhase: 'idle', defaultEffort: 'medium', error: ''}),
        setDefaultEffort: async () => ({available: true, generation: 1, cliState: 'ready', containment: 'windows_job_object', deviceBound: true, deviceFingerprintShort: 'a1b2c3d4e5f6', activeRunId: '', activePhase: 'idle', defaultEffort: 'medium', error: ''}),
        startSmokeTest: async () => ({ok: true}),
        cancelRun: async () => ({ok: true, cancelled: true}),
        revokeDevice: async () => ({available: true}),
        onStatus: () => () => {},
        onProgress: () => () => {},
        getSchedulerStatus: async () => ({state: 'idle', paused: false, serverBound: true, activeRunId: null}),
        getProviderAccounts: async () => ({
          available: true, autoSwitchEnabled: true, error: '',
          providers: [
            {
              id: 'codex', name: 'Codex', kind: 'cli', cliInstalled: true, cliVersion: '0.1', activeAccountId: 'acc-sys', defaultModelId: 'gpt-5.4',
              models: [
                {id: 'gpt-5.4', label: 'GPT-5.4', thinkingMode: 'effort', efforts: [{value: 'low', label: '低'}, {value: 'medium', label: '中'}, {value: 'high', label: '高'}], defaultEffort: 'medium', contextWindow: 200000},
                {id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', thinkingMode: 'effort', efforts: [{value: 'low', label: '低'}, {value: 'medium', label: '中'}, {value: 'high', label: '高'}], defaultEffort: 'medium', contextWindow: 200000},
              ],
              accounts: [{id: 'acc-sys', provider: 'codex', kind: 'system', label: '系统默认', email: 'qa@example.test', loggedIn: true, active: true, paused: false, priority: 0}],
              loginInProgress: false, pendingLoginUrl: null, error: '',
            },
            {
              id: 'glm', name: 'GLM (智谱)', kind: 'api', cliInstalled: false, cliVersion: '', activeAccountId: 'glm-1', defaultModelId: 'glm-4.7',
              models: [{id: 'glm-4.7', label: 'GLM-4.7', thinkingMode: 'boolean', efforts: [], defaultThinkingEnabled: true, contextWindow: 128000}],
              accounts: [{id: 'glm-1', provider: 'glm', kind: 'api_key', label: '主账号', maskedKey: 'glm-***11', loggedIn: true, active: true, paused: false, priority: 0}],
              loginInProgress: false, pendingLoginUrl: null, error: '',
            },
          ],
        }),
        refreshProviderAccounts: async () => ({available: true, autoSwitchEnabled: true, error: '', providers: []}),
        selectProviderAccount: async () => ({available: true, autoSwitchEnabled: true, error: '', providers: []}),
        listMcpServers: async () => ({available: true, servers: [], discovered: [], error: ''}),
        listBotSkills: async () => ({
          available: true, lastScannedAt: new Date().toISOString(), error: '',
          skills: ['vela-quote-assistant', 'vela-crm-analyst', 'vela-followup-strategist', 'vela-browser'].map(name => ({
            id: 'vela-builtin-' + name, name, source: 'builtin', sourceAgent: 'Vela', description: '技能说明',
            ready: name !== 'vela-browser', path: '/test/builtin-skills/' + name + '/SKILL.md',
          })),
        }),
        getAutoSendStatus: async () => ({available: true, paused: false, idleSeconds: 12, lastError: ''}),
        getBotHome: async () => ({botId, homeDir: '/tmp/vela', workDir: '/tmp/vela/work', customWorkDir: null, soulPath: '', memoryPath: '', docRevision: 1, localDrift: {soul: false, memory: false}}),
        syncBotHome: async () => ({botId, homeDir: '/tmp/vela', workDir: '/tmp/vela/work', customWorkDir: null, soulPath: '', memoryPath: '', docRevision: 1, localDrift: {soul: false, memory: false}}),
        getBotCapabilities: async () => ({provider: 'codex', mode: 'full-access', sandboxLabel: '完全访问', shellAllowed: true, fileWriteScope: 'host', coreMcpActive: true, browserToolsActive: true, writeMode: 'direct', externalMcpNames: [], skillNames: [], warnings: [], unavailableReasons: []}),
        startBotChatTurn: async () => ({ok: true}),
        cancelBotChatTurn: async () => ({ok: true, cancelled: true}),
        onBotChatEvent: () => () => {},
        onWorkspaceMutated: () => () => {},
        onBotNotificationClick: () => () => {},
      },
    };
  }, {companyId: data.companies[0].id, botId});

  await page.route('**/*', async route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot(data.customers)});
    if (pathname === '/api/bots/workspace') {
      return route.fulfill({json: {
        bots: [{...mockBot}],
        chats: [{id: chatId, botId, title: '主聊天', isHome: true, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}],
        automations: [],
      }});
    }
    if (req.method() === 'PATCH' && pathname === `/api/bots/profiles/${botId}`) {
      const body = req.postDataJSON();
      patchStartedCount += 1;
      const gate = pendingPatchGate;
      pendingPatchGate = null;
      if (gate) {
        gate.resolveStarted();
        await gate.hold;
      }
      if (body.agent !== undefined) mockBot.agent = body.agent;
      if (body.model !== undefined) mockBot.model = body.model;
      if (body.effort !== undefined) mockBot.effort = body.effort;
      if (body.reasoningEffort !== undefined) mockBot.reasoningEffort = body.reasoningEffort;
      if (body.thinkingEnabled !== undefined) mockBot.thinkingEnabled = body.thinkingEnabled;
      patchBodies.push(body);
      return route.fulfill({json: {...mockBot}});
    }
    if (pathname.endsWith('/messages') && pathname.startsWith('/api/bots/')) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/me') {
      return route.fulfill({json: {
        policy: {kind: 'crm_daily', enabled: true, localTime: '12:00', timeZone: 'Asia/Shanghai', nextDueAt: nowIso, version: 1, approvedAccounts: [{accountId: accId, aclEpoch: 1}], attachmentMode: 'authorized', allowedDevices: [], dailyCap: 15, updatedAt: nowIso},
        ownAccounts: [{id: accId, platform: 'whatsapp', label: '主力 WhatsApp', displayPhone: '+86 138 0000 1111', status: 'active', aclEpoch: 1, approved: true, approvalStale: false}],
        recentRuns: [], activeRun: null, pendingReviewCount: 0,
        quota: {workspaceUsed: 0, workspaceLimit: 100, personalAutoUsed: 0, personalAutoLimit: 15, dayKey: '2026-12-24'},
        killSwitch: {disabled: false, reason: ''}, missedSlotNotice: null, serverNow: nowIso, schemaVersion: 'crm-local-v2',
      }});
    }
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: [], totalPending: 0, counts: {crm: 0, prefill: 0, reply: 0, decision: 0}, nextCursor: null}});
    if (pathname === '/api/bots/decisions') return route.fulfill({json: {decisions: []}});
    if (pathname === '/api/bots/review') return route.fulfill({json: {items: [], groups: [], pendingCount: 0, nextCursor: null}});
    if (pathname === '/api/bots/prefills') return route.fulfill({json: {proposals: []}});
    if (pathname === '/api/bots/silent-followups') return route.fulfill({json: {dayKey: '2026-12-24', hints: []}});
    if (pathname === '/api/bots/takeover') {
      return route.fulfill({json: {
        accounts: [{
          accountId: accId, platform: 'whatsapp', label: '主力 WhatsApp', displayPhone: '+86 138 0000 1111',
          takeoverMode: 'auto_guarded', takeoverBotId: botId, takeoverVersion: 1, officialChannelReady: false,
          takeoverPolicy: {delaySeconds: 600, cooldownHours: 24, maxPerHour: 5, maxPerDay: 20, weekdaysOnly: false, activeFrom: '09:00', activeTo: '22:00', timeZone: 'Asia/Shanghai', deliveryChannel: 'browser_native', batchPreGenerate: true, idleThresholdSeconds: 60, jitterMinSeconds: 45, jitterMaxSeconds: 120, guardCommercialRisk: true, allowAutoSwitchChat: true, silentActivation: {enabled: false, silentDays: 7, dailyTime: '10:00', autoSendAfterMinutes: 10}},
        }],
      }});
    }
    if (pathname === '/api/settings/translation-config') return route.fulfill({json: {configured: false, source: 'none', baseUrl: '', model: '', keyHint: '', updatedAt: null}});
    if (pathname === '/api/chat/accounts') {
      return route.fulfill({json: {accounts: [{id: accId, memberId: 'qa', memberName: '测试员', waJid: '8613800001111@s.whatsapp.net', displayPhone: '+86 138 0000 1111', label: '主力 WhatsApp', status: 'active', lastCursor: 1, lastSeenAt: nowIso, createdAt: nowIso, updatedAt: nowIso}]}});
    }
    if (pathname === '/api/chat/threads') {
      return route.fulfill({json: {threads: [{id: threadId, waAccountId: accId, memberId: 'qa', memberName: '测试员', peerJid: '84901234567@s.whatsapp.net', peerPhone: '+84 901234567', peerName: 'Minh', isGroup: false, customerId: custId, customer: {id: custId, name: '胡志明太阳能源', phone: '+84 901234567', contact: 'Minh'}, customerCandidates: [], detectedLang: 'vi', lastMessageAt: nowIso, lastDirection: 'in', lastPreview: 'Hello', needsReply: true, messageCount: 1}], nextCursor: null}});
    }
    if (pathname === `/api/chat/threads/${threadId}/messages`) return route.fulfill({json: {messages: [], hasMore: false}});
    if (pathname === `/api/chat/threads/${threadId}/customer-context`) {
      return route.fulfill({json: {threadId, linkedCustomer: {id: custId, name: '胡志明太阳能源', contact: 'Minh', phone: '+84 901234567', email: 'minh@solar.vn', address: 'Ho Chi Minh City', registration: '', currency: 'USD', language: 'vi', note: '', recentOrders: []}, candidates: [], recentSuggestions: []}});
    }
    if (pathname === `/api/chat/threads/${threadId}/activity` && req.method() === 'POST') {
      return route.fulfill({json: {activityEpoch: 1}});
    }
    if (pathname === '/api/chat/reminders') return route.fulfill({json: {reminders: []}});
    if (pathname === `/api/crm/customers/${custId}/suggestions`) {
      return route.fulfill({json: {customerId: custId, suggestions: [], latestJob: null, documents: []}});
    }
    if (pathname === '/api/chat/suggestions' || pathname === `/api/chat/threads/${threadId}/suggestions`) {
      return route.fulfill({json: {suggestions: []}});
    }
    if (pathname === '/api/kb/assets' || pathname === '/api/kb/snapshot') return route.fulfill({json: {assets: [], items: []}});
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected route'}});
  });

  // 1. Desktop 1440x900 /bots geometry & single focus ring (wait for workspace panes & controls to mount)
  await page.goto('https://vela.test/bots');
  await page.locator('.bots-orca-shell').waitFor();
  await page.locator('.bots-orca-right-tabs').waitFor();
  await page.locator('.bots-pane-center .vela-mp-trigger').waitFor();
  await page.locator('.bots-orca-profile-actions button').first().waitFor();
  await assertSingleFocusRing('.bots-composer-input', '.bots-composer-box');
  const desktopMetrics = await page.evaluate(() => {
    const h = sel => Math.round(document.querySelector(sel)?.getBoundingClientRect().height ?? 0);
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      leftH: h('.bots-orca-left-head'),
      centerH: h('.bots-chat-topbar'),
      rightH: h('.bots-orca-right-tabs'),
      rightPaneW: Math.round(document.querySelector('.bots-pane-right')?.getBoundingClientRect().width ?? 0),
      triggerH: h('.vela-mp-trigger'),
      sendH: h('.bots-send-btn'),
      profileActionButtons: document.querySelectorAll('.bots-orca-profile-actions button').length,
    };
  });
  assert.equal(desktopMetrics.overflowX, false);
  assert.deepEqual([desktopMetrics.leftH, desktopMetrics.centerH, desktopMetrics.rightH], [44, 44, 44]);
  assert.equal(desktopMetrics.rightPaneW, 312);
  assert.deepEqual([desktopMetrics.triggerH, desktopMetrics.sendH], [28, 28]);
  assert.equal(desktopMetrics.profileActionButtons, 1);

  // 2. Deterministic gated forward & reverse rapid clicks (proves strict FIFO serialization under any CPU speed)
  await page.locator('.vela-mp-trigger').click();
  await page.locator('.vela-mp-popover').waitFor();
  patchBodies.length = 0;
  patchStartedCount = 0;
  const fwdGate = holdNextPatch();
  await page.locator('.vela-mp-option', {hasText: 'GPT-5.3 Codex'}).click();
  await fwdGate.started;
  await page.locator('.vela-mp-effort-pill', {hasText: /^低$/}).click();
  await page.waitForTimeout(40);
  assert.equal(patchStartedCount, 1, 'second PATCH must wait for first PATCH to complete');
  fwdGate.release();
  await page.waitForFunction(() => document.querySelector('.vela-mp-trigger')?.textContent?.includes('GPT-5.3 Codex') && document.querySelector('.vela-mp-trigger')?.textContent?.includes('Low'));
  assert.equal(patchStartedCount, 2);
  assert.deepEqual(patchBodies, [{agent: 'codex', model: 'gpt-5.3-codex', effort: 'medium'}, {effort: 'low'}]);

  await page.locator('.vela-mp-effort-pill', {hasText: /^中$/}).click();
  await page.waitForFunction(() => document.querySelector('.vela-mp-trigger')?.textContent?.includes('Medium'));
  patchBodies.length = 0;
  patchStartedCount = 0;
  const revGate = holdNextPatch();
  await page.locator('.vela-mp-effort-pill', {hasText: /^低$/}).click();
  await revGate.started;
  await page.locator('.vela-mp-option', {hasText: 'GPT-5.4'}).click();
  await page.waitForTimeout(40);
  assert.equal(patchStartedCount, 1, 'reverse model PATCH must wait for effort PATCH to complete');
  revGate.release();
  await page.waitForFunction(() => document.querySelector('.vela-mp-trigger')?.textContent?.includes('GPT-5.4') && document.querySelector('.vela-mp-trigger')?.textContent?.includes('Low'));
  assert.equal(patchStartedCount, 2);
  assert.deepEqual(patchBodies, [{effort: 'low'}, {agent: 'codex', model: 'gpt-5.4', effort: 'low'}]);
  await page.locator('.vela-mp-trigger').click();

  // 3. Auto-reply settings: 32px time inputs without clipping + equal-width segmented control
  await page.locator('.bots-right-tab', {hasText: '设置'}).click();
  await page.locator('.bot-inset-row-btn', {hasText: '工作流与技能'}).click();
  const workflows = page.getByRole('region', {name: /内建外贸工作流/});
  await workflows.getByText('聊天一键出单证').waitFor();
  for (const name of ['每日 CRM 整理与跟进', '沉默客户激活', '回复策略与话术建议']) {
    assert.equal(await workflows.getByText(name, {exact: true}).count(), 1);
  }
  assert.equal(await workflows.getByRole('link', {name: '生成单证预填'}).getAttribute('href'), '/chat');
  assert.equal(await workflows.getByRole('link', {name: '客户档案'}).getAttribute('href'), '/customers');
  await workflows.getByText('vela-quote-assistant · 已启用').waitFor();
  await workflows.getByText('vela-browser · 未就绪').waitFor();
  await workflows.getByText('vela-crm-analyst · 未启用').waitFor();
  await page.getByText('/test/builtin-skills/vela-followup-strategist/SKILL.md').waitFor();
  assert.equal(await workflows.evaluate(el => el.scrollWidth > el.clientWidth), false);
  await workflows.getByRole('button', {name: '需要你'}).click();
  await page.locator('.bots-needs-you').waitFor();
  await page.locator('.bots-right-tab', {hasText: '设置'}).click();
  await page.locator('.bot-inset-row-btn', {hasText: '自动回复'}).click();
  await page.locator('.bots-time-input').first().waitFor();
  const autoReplyMetrics = await page.evaluate(() => {
    const pane = document.querySelector('.bots-pane-right')?.getBoundingClientRect();
    const times = Array.from(document.querySelectorAll('.bots-time-input')).map(el => {
      const r = el.getBoundingClientRect();
      return {h: Math.round(r.height), clipped: Boolean(pane && r.right > pane.right + 1)};
    });
    const segWidths = Array.from(document.querySelectorAll('.bot-segmented.is-full .bot-seg-btn')).map(el => el.getBoundingClientRect().width);
    return {
      times,
      segCount: segWidths.length,
      segSpread: segWidths.length ? Math.max(...segWidths) - Math.min(...segWidths) : 999,
    };
  });
  assert.ok(autoReplyMetrics.times.length >= 2);
  assert.ok(autoReplyMetrics.times.every(t => t.h === 32 && !t.clipped));
  assert.equal(autoReplyMetrics.segCount, 3);
  assert.ok(autoReplyMetrics.segSpread <= 2, `segmented widths drifted: ${autoReplyMetrics.segSpread}px`);

  // 4. Narrow 420px & 390px viewports: zero overlap with app-topbar + unclipped center-clickable picker
  for (const width of [420, 390]) {
    await page.setViewportSize({width, height: 844});
    await page.waitForTimeout(150);
    await page.locator('.vela-mp-trigger').click();
    await page.locator('.vela-mp-popover').waitFor();
    const narrow = await page.evaluate(() => {
      const topbar = document.querySelector('.app-topbar')?.getBoundingClientRect();
      const chatHead = document.querySelector('.bots-chat-topbar')?.getBoundingClientRect();
      const pop = document.querySelector('.vela-mp-popover').getBoundingClientRect();
      const hit = name => {
        const btn = Array.from(document.querySelectorAll('.vela-mp-tab')).find(b => b.textContent?.includes(name));
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(el && btn.contains(el));
      };
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        topbarOverlap: Boolean(topbar && chatHead && topbar.height > 0 && chatHead.top < topbar.bottom - 1),
        left: Math.round(pop.left),
        right: Math.round(pop.right),
        innerW: window.innerWidth,
        codexHit: hit('Codex'),
        kimiHit: hit('Kimi'),
      };
    });
    assert.equal(narrow.overflowX, false, `${width}px overflowX`);
    assert.equal(narrow.topbarOverlap, false, `${width}px app-topbar overlaps chat header`);
    assert.ok(narrow.left >= 8 && narrow.right <= narrow.innerW - 8, `${width}px popover [${narrow.left}, ${narrow.right}] out of [8, ${narrow.innerW - 8}]`);
    assert.equal(narrow.codexHit, true, `${width}px Codex tab not center-clickable`);
    assert.equal(narrow.kimiHit, true, `${width}px Kimi tab not center-clickable`);
    await page.locator('.vela-mp-trigger').click();
  }

  // 5. Desktop 1440x900 /chat fused Bot bar (Plan A): 44px tab bar, 0 overflow, visible model name at 312px, language dropdown removed, account link inside model popover
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('https://vela.test/chat?platform=whatsapp');
  await page.locator('.chat-thread-item').first().click();
  await page.locator('.chat-rp-tab', {hasText: 'Bot'}).click();
  await page.locator('.chat-rp-dock .vela-mp-trigger').waitFor();
  await assertSingleFocusRing('.chat-rp-intent-input', '.chat-rp-suggest-composer');
  const copilot = await page.evaluate(() => {
    const h = sel => Math.round(document.querySelector(sel)?.getBoundingClientRect().height ?? 0);
    const label = document.querySelector('.chat-rp-dock .vela-mp-trigger-label');
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      tabsH: h('.chat-rp-tabs-bar'),
      langCount: document.querySelectorAll('.chat-rp-lang-select').length,
      footerCount: document.querySelectorAll('.chat-rp-copilot-footer').length,
      triggerH: h('.chat-rp-dock .vela-mp-trigger'),
      sendH: h('.chat-rp-send-btn'),
      modelLabelVisible: Boolean(label && getComputedStyle(label).display !== 'none' && label.getBoundingClientRect().width > 12),
    };
  });
  assert.equal(copilot.overflowX, false);
  assert.equal(copilot.tabsH, 44);
  assert.equal(copilot.langCount, 0);
  assert.equal(copilot.footerCount, 0);
  assert.deepEqual([copilot.triggerH, copilot.sendH], [26, 26]);
  assert.equal(copilot.modelLabelVisible, true);
  await page.locator('.chat-rp-dock .vela-mp-trigger').click();
  await page.locator('.vela-mp-account-section').waitFor();
  assert.equal(await page.locator('.vela-mp-account-section a.vela-mp-manage-link').getAttribute('href'), '/settings?section=ai-accounts');
});

test('M2 global right Bot sidebar, navigation convergence, fused chat Bot panel, openAccess isolation, and <=1440px concurrent yield', async context => {
  const nowIso = new Date().toISOString();
  const botId = '11111111-1111-4111-8111-111111111111';
  const homeChatId = '22222222-2222-4222-8222-222222222222';
  const scopedChatId = '33333333-3333-4333-8333-333333333333';
  const accId = '44444444-4444-4444-8444-444444444444';
  const threadAId = '55555555-5555-4555-8555-555555555555';
  const threadBId = '66666666-6666-4666-8666-666666666666';

  const data = qaWorkspace();
  data.customers = [
    {id: 'cust-a', name: 'Minh Solar Trading', contact: 'Minh', phone: '+84 901234567', email: '', address: '', note: '', disabled: false, version: 1, updated: nowIso},
    {id: 'cust-b', name: 'Somsak Lighting Co.', contact: 'Somsak', phone: '+66 812345678', email: '', address: '', note: '', disabled: false, version: 1, updated: nowIso},
  ];
  data.productLibrary = [
    {id: 'prod-1', name: '18W 投光灯', model: 'FL-18W', unit: '只', price: '7.40', images: [], params: [], version: 1, updated: nowIso},
  ];
  const snapshot = makeBrowserCrmSnapshot([
    {id: 'cust-a', name: 'Minh Solar Trading', stage: 'S2', tier: 'B'},
    {id: 'cust-b', name: 'Somsak Lighting Co.', stage: 'S3', tier: 'A'},
  ]);

  const mockBot = {
    id: botId, name: 'CRM 助手', description: '外贸助理', avatar: 'robot', presetKind: 'crm',
    agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', effort: 'medium', thinkingEnabled: false,
    permissionMode: 'full-access', autoSyncUnbound: true, docRevision: 1, profileVersion: 1, scopeVersion: 1,
    paused: false, soul: '', memory: '', enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso, updatedAt: nowIso,
  };
  const chats = [
    {id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso},
    {id: scopedChatId, botId, title: '当前页 · 客户管理', isHome: false, contextScopeKey: 'page:customers', codexThreadId: null, lastMessagePreview: '已有客户页历史记录', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso},
  ];
  const messagesByChat = {
    [homeChatId]: [],
    [scopedChatId]: [{id: 'msg-cust-1', botId, chatId: scopedChatId, role: 'assistant', content: '客户页历史上下文记录', status: 'done', createdAt: nowIso}],
  };

  const threadA = {
    id: threadAId, waAccountId: accId, memberId: 'qa', memberName: '测试员', platform: 'whatsapp',
    peerJid: '84901234567@s.whatsapp.net', peerPhone: '+84 901234567', peerName: 'Nguyen Minh',
    isGroup: false, customerId: 'cust-a',
    customer: {id: 'cust-a', name: 'Minh Solar Trading', phone: '+84 901234567', contact: 'Minh'},
    customerCandidates: [], detectedLang: 'en', lastMsgAt: nowIso, lastDirection: 'in',
    lastPreview: '500 pcs 18W floodlight', needsReply: true, messageCount: 1,
  };
  const threadB = {
    id: threadBId, waAccountId: accId, memberId: 'qa', memberName: '测试员', platform: 'whatsapp',
    peerJid: '66812345678@s.whatsapp.net', peerPhone: '+66 812345678', peerName: 'Somsak',
    isGroup: false, customerId: 'cust-b',
    customer: {id: 'cust-b', name: 'Somsak Lighting Co.', phone: '+66 812345678', contact: 'Somsak'},
    customerCandidates: [], detectedLang: 'en', lastMsgAt: nowIso, lastDirection: 'in',
    lastPreview: 'PI received', needsReply: false, messageCount: 1,
  };

  async function setupM2Page(viewport, {electron = false, openAccess = false} = {}) {
    const page = await browser.newPage({viewport});
    const errors = [];
    context.after(async () => {
      await page.close();
      assert.deepEqual(errors, []);
    });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(({companyId, isElectron}) => {
      localStorage.setItem('trade-kit-current-company', companyId);
      if (isElectron) {
        window.tradeKitDesktop = {platform: 'win32'};
      }
    }, {companyId: data.companies[0].id, isElectron: electron});
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      const {pathname, searchParams} = url;
      if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
      if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
      if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
      if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
      if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
      if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
      if (pathname.endsWith('/timeline')) return route.fulfill({json: {events: [], nextCursor: null}});
      if (pathname.endsWith('/suggestions')) return route.fulfill({json: {customerId: 'cust-a', suggestions: [], latestJob: null, documents: []}});
      if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 2, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
      if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [mockBot], chats, automations: []}});
      if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
      if (pathname === '/api/itineraries' && req.method() === 'GET') return route.fulfill({json: {items: [], owners: ['测试员']}});
      if (pathname === '/api/meeting-minutes' && req.method() === 'GET') return route.fulfill({json: {items: []}});
      if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
      if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: [], totalPending: 0, counts: {crm: 0, prefill: 0, reply: 0, decision: 0}, nextCursor: null}});
      if (pathname === '/api/bots/decisions') return route.fulfill({json: {decisions: []}});
      if (pathname === '/api/bots/review') return route.fulfill({json: {items: [], groups: [], pendingCount: 0, nextCursor: null}});
      if (pathname === '/api/bots/prefills') return route.fulfill({json: {proposals: []}});
      if (pathname === '/api/bots/silent-followups') return route.fulfill({json: {dayKey: '2026-12-25', hints: []}});
      if (pathname === '/api/bots/takeover') return route.fulfill({json: {accounts: []}});
      if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
      if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
      if (pathname === '/api/bots/chats/by-scope') {
        const key = searchParams.get('contextScopeKey');
        const found = chats.find(c => c.contextScopeKey === key) ?? null;
        return route.fulfill({json: {chat: found, messages: found ? (messagesByChat[found.id] ?? []) : []}});
      }
      const msgMatch = pathname.match(/^\/api\/bots\/chats\/([^/]+)\/messages$/);
      if (msgMatch) return route.fulfill({json: {messages: messagesByChat[msgMatch[1]] ?? []}});
      if (pathname === '/api/chat/accounts') return route.fulfill({json: {accounts: [{id: accId, memberId: 'qa', memberName: '测试员', platform: 'whatsapp', waJid: '8613800001111@s.whatsapp.net', displayPhone: '+86 138 0000 1111', label: '主号', status: 'active', lastSyncAt: nowIso, createdAt: nowIso}]}});
      if (pathname === '/api/chat/threads') return route.fulfill({json: {threads: [threadA, threadB], hasMore: false}});
      if (pathname === `/api/chat/threads/${threadAId}/messages`) return route.fulfill({json: {thread: threadA, messages: [], hasMore: false}});
      if (pathname === `/api/chat/threads/${threadBId}/messages`) return route.fulfill({json: {thread: threadB, messages: [], hasMore: false}});
      if (pathname === `/api/chat/threads/${threadAId}/customer-context`) return route.fulfill({json: {threadId: threadAId, linkedCustomer: {id: 'cust-a', name: 'Minh Solar Trading', contact: 'Minh', phone: '+84 901234567', email: '', address: '', language: 'en', currency: 'USD', note: '', recentOrders: []}, candidates: [], recentSuggestions: []}});
      if (pathname === `/api/chat/threads/${threadBId}/customer-context`) return route.fulfill({json: {threadId: threadBId, linkedCustomer: {id: 'cust-b', name: 'Somsak Lighting Co.', contact: 'Somsak', phone: '+66 812345678', email: '', address: '', language: 'en', currency: 'USD', note: '', recentOrders: []}, candidates: [], recentSuggestions: []}});
      if (pathname.endsWith('/activity')) return route.fulfill({json: {activityEpoch: 1}});
      if (pathname === '/api/chat/reminders') return route.fulfill({json: {reminders: []}});
      if (pathname === '/api/prospecting/workspace') return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches: []}});
      if (pathname === '/api/prospecting/outreach' || pathname === '/api/prospecting/leads') return route.fulfill({json: []});
      if (pathname === '/api/prospecting/followups') return route.fulfill({json: {followups: [], logs: []}});
      if (pathname === '/api/prospecting/analytics') return route.fulfill({json: {totalLeads: 0, draftCount: 0, sentCount: 0, unbouncedCount: 0, repliedCount: 0, bouncedCount: 0, unsubscribedCount: 0, replyRate: 0, repliedLeads: [], bouncedLeads: [], recentLogs: []}});
      errors.push(`unexpected route: ${req.method()} ${pathname}`);
      return route.fulfill({status: 404, json: {error: 'unexpected'}});
    });
    return page;
  }

  const countVisibleRightToggles = page =>
    page.evaluate(() => {
      return Array.from(document.querySelectorAll('[data-shell-right-toggle]')).filter(el => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      }).length;
    });

  // 1. Desktop Web 1440px: navigation order, /prospecting 5 tabs, single-entry uniqueness, 312px dock + concurrent yield + 54px rail
  const page = await setupM2Page({width: 1440, height: 900});
  await page.goto('https://vela.test/');
  await page.locator('#app-sidebar .sb-nav').waitFor();

  const navOrder = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#app-sidebar .sb-nav .sb-row .sb-row-label')).map(el => el.textContent?.trim()),
  );
  assert.deepEqual(navOrder, ['概览', '聊天', '获客', '客户', '订单', 'Bots', '资料库', '外贸知识库', '设置']);
  assert.equal(await page.locator('#app-sidebar .sb-nav .sb-sep').count(), 1);
  assert.equal(await page.locator('#app-sidebar .sb-footer').getByRole('button', {name: '设置'}).count(), 0);
  await page.locator('[data-shell-right-toggle="header"]').waitFor({state: 'visible'});
  assert.equal(await countVisibleRightToggles(page), 1);

  // Expand 获客 group in left sidebar -> verify 5 subnav items -> navigate to /prospecting + clean empty states + zero fake auto-send button
  await page.locator('#app-sidebar').getByRole('button', {name: '获客', exact: true}).click();
  const prospectingNavLinks = await page
    .locator('#app-sidebar .sb-group')
    .filter({has: page.getByRole('button', {name: '获客', exact: true})})
    .locator('a.sb-leaf')
    .allTextContents();
  assert.deepEqual(prospectingNavLinks, ['获客概览', '搜客', '自动流获客', '搜客清单', '线索跟进']);
  await page.locator('#app-sidebar').getByRole('link', {name: '获客概览', exact: true}).click();
  await page.waitForURL(/\/prospecting/);
  await page.locator('.prospecting-page .pr-bar').waitFor();
  assert.equal(await page.locator('.prospecting-subtab').count(), 0);
  await page.getByRole('button', {name: '开发信', exact: true}).click();
  await page.getByText('不会自动外发邮件').waitFor();
  assert.equal(await countVisibleRightToggles(page), 1);

  // Expand 客户 group -> navigate to 行程与纪要 (/itineraries) and then 客户列表 (/customers)
  await page.locator('#app-sidebar').getByRole('button', {name: '客户', exact: true}).click();
  await page.locator('#app-sidebar').getByRole('link', {name: '行程与纪要'}).click();
  await page.waitForURL(/\/itineraries/);
  await page.getByRole('heading', {name: '行程与纪要'}).waitFor();

  // CRM page at 1440px: open CRM drawer -> open global 312px Bot sidebar via shortcut -> CRM drawer yields automatically + 0 overflowX + zero desktop scrim
  await page.locator('#app-sidebar').getByRole('link', {name: '客户列表'}).click();
  await page.waitForURL(/\/customers/);
  await page.getByText('Minh Solar Trading').first().click();
  await page.locator('.crm-drawer').waitFor();
  assert.equal(await countVisibleRightToggles(page), 1);

  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor();
  await page.locator('.global-bot-sidebar .gbot-grip-dots').waitFor({state: 'visible'});
  await page.getByText('客户页历史上下文记录').waitFor();
  assert.equal(await page.locator('.crm-drawer').count(), 0, 'CRM drawer must yield at <=1440px when global 312px Bot sidebar opens');

  // Header toggle button also cleanly toggles global Bot sidebar when drawer has yielded
  await page.locator('[data-shell-right-toggle="header"]').click();
  assert.equal(await page.locator('.global-bot-sidebar').count(), 0);
  await page.locator('[data-shell-right-toggle="header"]').click();
  await page.locator('.global-bot-sidebar').waitFor();

  const dockMetrics = await page.evaluate(() => {
    const sb = document.querySelector('.global-bot-sidebar')?.getBoundingClientRect();
    const scrim = document.querySelector('.global-bot-scrim');
    const mainRightMargin = parseFloat(getComputedStyle(document.querySelector('.main-shell')).marginRight);
    return {
      width: sb ? Math.round(sb.width) : 0,
      scrimDisplay: scrim ? getComputedStyle(scrim).display : 'none',
      mainRightMargin: Math.round(mainRightMargin),
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  assert.equal(dockMetrics.width, 312);
  assert.equal(dockMetrics.scrimDisplay, 'none');
  assert.equal(dockMetrics.mainRightMargin, 312);
  assert.equal(dockMetrics.overflowX, 0);

  // Draft preserved across close/reopen via Ctrl+. and context tag removable/restorable
  await page.locator('.gbot-composer-input').fill('帮我查这家交期');
  await page.locator('.gbot-ctx-remove').click();
  await page.getByRole('button', {name: '带入当前对象'}).click();
  await page.keyboard.press('Control+.');
  assert.equal(await page.locator('.global-bot-sidebar').count(), 0);
  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor();
  assert.equal(await page.locator('.gbot-composer-input').inputValue(), '帮我查这家交期');

  // 54px collapsed left rail + 312px global Bot sidebar -> 0 horizontal overflow across 1440px and 1280px (light & dark)
  await page.locator('#app-sidebar').getByRole('button', {name: '收起侧边栏'}).click();
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({colorScheme: scheme});
    for (const width of [1440, 1280]) {
      await page.setViewportSize({width, height: 900});
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        0,
        `expected 0 overflow at ${width}px (${scheme})`,
      );
    }
  }
  await page.emulateMedia({colorScheme: 'light'});
  await page.setViewportSize({width: 1440, height: 900});

  // Collapsed 54px rail popover for 客户 reveals 客户列表 & 行程与纪要 without clipping
  await page.locator('#app-sidebar').getByRole('button', {name: '客户'}).click();
  await page.locator('#app-sidebar .sb-popover').getByRole('link', {name: '行程与纪要'}).waitFor();
  await page.keyboard.press('Escape');

  // Expand to /bots seamlessly carries active bot + scoped chat
  await page.locator('.global-bot-sidebar').getByRole('button', {name: '展开到 Bots 工作台'}).click();
  await page.waitForURL(/\/bots/);
  await page.locator('.bots-orca-shell').waitFor();
  assert.equal(await page.locator('.global-bot-sidebar').count(), 0);
  assert.equal(await countVisibleRightToggles(page), 1);

  // 2. Fused /chat 312px 客户信息 | Bot panel: zero double drawers, single textarea, zero fixed intent pills, no top grey bar, bind toggle & A/B draft isolation
  await page.goto('https://vela.test/chat?platform=whatsapp');
  await page.locator('.chat-thread-item', {hasText: 'Minh Solar Trading'}).click();
  assert.equal(await countVisibleRightToggles(page), 1);
  assert.equal(await page.locator('.global-bot-sidebar').count(), 0);

  const rightPanel = page.locator('.chat-right-panel');
  await rightPanel.getByRole('tab', {name: 'Bot'}).click();
  await rightPanel.locator('.chat-bot-pane').waitFor();
  const chatBotMetrics = await rightPanel.evaluate(el => {
    const text = el.textContent ?? '';
    return {
      width: Math.round(el.getBoundingClientRect().width),
      textareaCount: el.querySelectorAll('.chat-bot-pane textarea').length,
      hasTopCtxBar: el.querySelectorAll('.gbot-ctx-bar').length > 0,
      hasFixedPills: ['问数量与规格', '报交期与付款', '发样品测试', '礼貌跟进'].some(p => text.includes(p)),
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  assert.ok(chatBotMetrics.width >= 308 && chatBotMetrics.width <= 316, `chat right width: ${chatBotMetrics.width}`);
  assert.equal(chatBotMetrics.textareaCount, 1);
  assert.equal(chatBotMetrics.hasTopCtxBar, false);
  assert.equal(chatBotMetrics.hasFixedPills, false);
  assert.equal(chatBotMetrics.overflowX, 0);

  // Detach & restore chat binding via bottom toolbar icon
  await rightPanel.locator('[data-chat-bind-toggle="true"]').click();
  await rightPanel.locator('.chat-bot-detached-bar').waitFor();
  await rightPanel.getByRole('button', {name: '恢复绑定', exact: true}).click();
  assert.equal(await rightPanel.locator('.chat-bot-detached-bar').count(), 0);

  // Per-thread draft isolation A <-> B in unified chat Bot composer
  await rightPanel.locator('.chat-rp-intent-input').fill('Thread A private draft');
  await page.locator('.chat-thread-item', {hasText: 'Somsak Lighting Co.'}).click();
  assert.equal(await rightPanel.locator('.chat-rp-intent-input').inputValue(), '');
  await rightPanel.locator('.chat-rp-intent-input').fill('Thread B private draft');
  await page.locator('.chat-thread-item', {hasText: 'Minh Solar Trading'}).click();
  assert.equal(await rightPanel.locator('.chat-rp-intent-input').inputValue(), 'Thread A private draft');

  // 3. Presentation mode is removed; openAccess still completely hides 主动获客, Bots, global Bot sidebar, all toggles, and disables Ctrl+.
  assert.equal(await page.locator('#app-sidebar').getByRole('button', {name: /对外展示/}).count(), 0);
  const openAccessPage = await setupM2Page({width: 1440, height: 900}, {openAccess: true});
  await openAccessPage.goto('https://vela.test/records');
  await openAccessPage.locator('#app-sidebar').waitFor();
  assert.equal(await openAccessPage.locator('#app-sidebar').getByRole('button', {name: /对外展示/}).count(), 0);
  assert.equal(await openAccessPage.locator('#app-sidebar').getByRole('link', {name: '获客'}).count(), 0);
  assert.equal(await openAccessPage.locator('#app-sidebar').getByRole('link', {name: 'Bots'}).count(), 0);
  assert.equal(await openAccessPage.locator('#app-sidebar').getByRole('link', {name: '外贸知识库'}).count(), 0);
  assert.equal(await openAccessPage.locator('#app-sidebar').getByRole('button', {name: '外贸知识库'}).count(), 0);
  assert.equal(await countVisibleRightToggles(openAccessPage), 0);
  await openAccessPage.goto('https://vela.test/trade-guide');
  await openAccessPage.waitForURL(/^https:\/\/vela\.test\/$/);
  await openAccessPage.keyboard.press('Control+.');
  assert.equal(await openAccessPage.locator('.global-bot-sidebar').count(), 0);

  // 4. Mobile 390px single entry in AppTopbar + overlay + Escape restores focus + 0 overflowX
  const mobilePage = await setupM2Page({width: 390, height: 844});
  await mobilePage.goto('https://vela.test/prospecting');
  await mobilePage.locator('.prospecting-page .pr-bar').waitFor();
  assert.equal(await countVisibleRightToggles(mobilePage), 1);
  assert.equal(await mobilePage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
  await mobilePage.locator('[data-shell-right-toggle="topbar"]').click();
  await mobilePage.locator('.global-bot-sidebar').waitFor();
  for (const scheme of ['light', 'dark']) {
    await mobilePage.emulateMedia({colorScheme: scheme});
    assert.equal(
      await mobilePage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `expected 0 mobile overflow (${scheme})`,
    );
  }
  await mobilePage.emulateMedia({colorScheme: 'light'});
  await mobilePage.keyboard.press('Escape');
  await mobilePage.locator('.global-bot-sidebar').waitFor({state: 'detached'});
  const focusRestored = await mobilePage.evaluate(
    () => document.activeElement?.getAttribute('data-shell-right-toggle') === 'topbar',
  );
  assert.equal(focusRestored, true, 'Closing mobile Bot overlay via Escape must restore focus to AppTopbar trigger');

  // 5. Electron 1440px single entry strictly in DesktopTitlebar (0 Web header buttons)
  const electronPage = await setupM2Page({width: 1440, height: 900}, {electron: true});
  await electronPage.goto('https://vela.test/prospecting');
  await electronPage.locator('.prospecting-page .pr-bar').waitFor();
  await electronPage.locator('.desktop-titlebar').waitFor();
  assert.equal(await countVisibleRightToggles(electronPage), 1);
  assert.equal(await electronPage.locator('[data-shell-right-toggle="electron"]').count(), 1);
  assert.equal(await electronPage.locator('[data-shell-right-toggle="header"]').count(), 0);
  await electronPage.locator('[data-shell-right-toggle="electron"]').click();
  await electronPage.locator('.global-bot-sidebar').waitFor();
  assert.equal(await electronPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
});

test('M4 prospecting U04 market research, U05 7-bucket reconciliation, restore/undo, and controlled Maps <=1440px yield', async context => {
  const nowIso = '2026-12-25T10:00:00.000Z';
  const data = qaWorkspace();
  const botId = '11111111-1111-4111-8111-111111111111';
  const homeChatId = '22222222-2222-4222-8222-222222222222';
  const mockBot = {
    id: botId, name: 'CRM 助手', description: '外贸助理', avatar: 'robot', presetKind: 'crm',
    agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', effort: 'medium', thinkingEnabled: false,
    permissionMode: 'full-access', autoSyncUnbound: true, docRevision: 1, profileVersion: 1, scopeVersion: 1,
    paused: false, soul: '', memory: '', enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso, updatedAt: nowIso,
  };

  const reports = [];
  const batchesById = new Map();
  const batchOrder = [];
  const prospectingRequests = [];
  let inClientModePhase = false;

  const recalcCounts = hits => {
    const counts = {
      new_company: 0, known_new_evidence: 0, unchanged: 0,
      duplicate: 0, excluded: 0, pending_review: 0, error: 0,
    };
    for (const h of hits) counts[h.bucket] += 1;
    return counts;
  };

  const seedBatchId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const seedBatch = {
    id: seedBatchId,
    query: 'LED floodlight Vietnam',
    sourceMode: 'optional_api',
    effectiveSource: 'public_web',
    fallbackReason: '未配置专用服务，改用公开网页',
    rawHitCount: 7,
    mapsUrl: null,
    createdAt: nowIso,
    hits: [
      {
        id: 'h-new', companyName: 'Saigon Solar & Lighting Co.', domain: 'saigonsolar.vn', email: 'buy@saigonsolar.vn',
        country: '越南', url: 'https://saigonsolar.vn', excerpt: 'Commercial LED floodlights', lineRef: '官网目录',
        bucket: 'new_company', leadId: 'l-1', crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Saigon+Solar',
      },
      {
        id: 'h-ev', companyName: 'Bangkok Lumina Import', domain: 'lumina.co.th', email: 'sales@lumina.co.th',
        country: '泰国', url: 'https://lumina.co.th', excerpt: 'New warehouse catalog', lineRef: '港口名录',
        bucket: 'known_new_evidence', leadId: 'l-2', crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Bangkok+Lumina',
      },
      {
        id: 'h-un', companyName: 'Jakarta Sunpower', domain: 'sunpower.co.id', email: '',
        country: '印尼', url: 'https://sunpower.co.id', excerpt: 'Same catalog page', lineRef: '公开目录',
        bucket: 'unchanged', leadId: 'l-3', crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Jakarta+Sunpower',
      },
      {
        id: 'h-dup', companyName: 'Siam Solar Duplicate', domain: 'lumina.co.th', email: '',
        country: '泰国', url: 'https://lumina.co.th/branch', excerpt: 'Branch listing', lineRef: '公开目录',
        bucket: 'duplicate', leadId: null, crmCustomerId: null, duplicateOf: 'h-ev', restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Siam+Solar',
      },
      {
        id: 'h-ex-soft', companyName: 'Hanoi Bright Lighting', domain: 'hanoibright.vn', email: 'info@hanoibright.vn',
        country: '越南', url: 'https://hanoibright.vn', excerpt: 'Lighting store & engineering', lineRef: '公开搜索',
        bucket: 'excluded', exclusionReason: '规则初筛排除：疑似零售门店', hardExcluded: false,
        leadId: null, crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Hanoi+Bright',
      },
      {
        id: 'h-ex-dnc', companyName: 'DoNotContact Lighting', domain: 'dnc.vn', email: 'stop@dnc.vn',
        country: '越南', url: 'https://dnc.vn', excerpt: 'Unsubscribed buyer', lineRef: '公开搜索',
        bucket: 'excluded', exclusionReason: '永久禁联', hardExcluded: true,
        leadId: null, crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: 'https://www.google.com/maps/search/?api=1&query=DoNotContact',
      },
      {
        id: 'h-err', companyName: '', domain: '', email: '',
        country: '', url: '', excerpt: '', lineRef: '公开网页',
        bucket: 'error', error: '目标站点响应超时',
        leadId: null, crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: null,
      },
    ],
  };
  seedBatch.counts = recalcCounts(seedBatch.hits);
  batchesById.set(seedBatchId, seedBatch);
  batchOrder.push(seedBatchId);

  const toSummary = b => {
    const {hits: _hits, ...summary} = b;
    return summary;
  };

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);

  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const {pathname} = url;
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [mockBot], chats: [{id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}], automations: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname.startsWith('/api/bots/chats/') && pathname.endsWith('/messages')) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});

    if (pathname.startsWith('/api/prospecting/')) {
      prospectingRequests.push({method: req.method(), pathname, inClientModePhase});
      if (pathname === '/api/prospecting/workspace' && req.method() === 'GET') {
        return route.fulfill({json: {
          permissions: {canResearch: true, canProspect: true},
          reports,
          batches: batchOrder.map(id => toSummary(batchesById.get(id))),
        }});
      }
      if (pathname === '/api/prospecting/reports' && req.method() === 'POST') {
        const body = req.postDataJSON();
        const created = {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          productName: body.productName,
          region: body.region ?? '',
          customerProfile: body.customerProfile ?? '',
          keywords: body.keywords ?? [],
          hsCandidates: [
            {code: '940511', label: '专用 LED 顶灯或壁灯'},
            {code: '940542', label: '其他专用 LED 电灯具'},
          ],
          regionMetrics: [{region:'越南',estimatedVolume:'1,020 台',note:'2025 年进口'}],
          selectedHsCode: '940511',
          hsVersion: 1,
          hsHistory: [{code: '940511', version: 1, changedAt: nowIso}],
          stale: false,
          staleReason: null,
          status: 'needs_review',
          summary: `${body.productName} · 建议先核对目标市场的工程照明经销商。`,
          sources: [{url: 'https://www.wcoomd.org/en/topics/nomenclature.aspx', lineRef: 'HS 2022', excerpt: '940511 / 940542'}],
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        reports.unshift(created);
        return route.fulfill({status: 201, json: created});
      }
      const hsMatch = pathname.match(/^\/api\/prospecting\/reports\/([^/]+)\/hs$/);
      if (hsMatch && req.method() === 'PATCH') {
        const body = req.postDataJSON();
        const idx = reports.findIndex(r => r.id === hsMatch[1]);
        const cur = reports[idx];
        const next = {
          ...cur,
          selectedHsCode: body.code,
          hsVersion: cur.hsVersion + 1,
          stale: true,
          staleReason: 'HS 编码已调整，原报告待重算',
          hsHistory: [...cur.hsHistory, {code: body.code, version: cur.hsVersion + 1, changedAt: '2026-12-25T10:05:00.000Z'}],
          updatedAt: '2026-12-25T10:05:00.000Z',
        };
        reports[idx] = next;
        return route.fulfill({json: next});
      }
      if (pathname === '/api/prospecting/batches' && req.method() === 'POST') {
        const body = req.postDataJSON();
        if (body.sourceMode === 'customs_public') return route.fulfill({status:502,json:{error:'海关资料暂不可用'}});
        const newId = 'cccccccc-cccc-4ccc-8ccc-' + String(batchOrder.length).padStart(12,'0');
        const created = {
          id: newId,
          query: body.query,
          sourceMode: body.sourceMode,
          effectiveSource: body.sourceMode,
          fallbackReason: null,
          rawHitCount: 0,
          counts: recalcCounts([]),
          mapsUrl: body.sourceMode === 'controlled_maps'
            ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(body.query)
            : null,
          createdAt: '2026-12-25T10:10:00.000Z',
          hits: [],
        };
        batchesById.set(newId, created);
        batchOrder.unshift(newId);
        return route.fulfill({status: 201, json: created});
      }
      const batchMatch = pathname.match(/^\/api\/prospecting\/batches\/([^/]+)$/);
      if (batchMatch && req.method() === 'GET') {
        return route.fulfill({json: batchesById.get(batchMatch[1])});
      }
      const addMapsMatch = pathname.match(/^\/api\/prospecting\/batches\/([^/]+)\/maps$/);
      if (addMapsMatch && req.method() === 'POST') {
        const b = batchesById.get(addMapsMatch[1]);
        const entry = req.postDataJSON();
        const hit = {
          id: 'h-maps-added',
          companyName: entry.companyName,
          domain: entry.domain ?? '',
          email: entry.email ?? '',
          country: entry.country ?? '',
          url: entry.url,
          excerpt: entry.note,
          lineRef: '人工核对',
          bucket: entry.result === 'mismatch' ? 'excluded' : entry.result === 'uncertain' ? 'pending_review' : 'new_company',
          exclusionReason: entry.result === 'mismatch' ? entry.note : undefined,
          hardExcluded: false,
          leadId: entry.result === 'verified' ? 'l-maps-1' : null,
          crmCustomerId: null,
          duplicateOf: null,
          restoredFromExcluded: false,
          audit: [],
          mapsReviews: [{url: entry.url, result: entry.result, note: entry.note, memberId: 'qa', reviewedAt: nowIso}],
          mapsUrl: entry.url,
        };
        b.hits = [...b.hits, hit];
        b.rawHitCount = b.hits.length;
        b.counts = recalcCounts(b.hits);
        return route.fulfill({json: b});
      }
      const actionMatch = pathname.match(/^\/api\/prospecting\/batches\/([^/]+)\/hits\/([^/]+)\/(restore|undo)$/);
      if (actionMatch && req.method() === 'POST') {
        const b = batchesById.get(actionMatch[1]);
        const hitId = actionMatch[2];
        const action = actionMatch[3];
        b.hits = b.hits.map(h =>
          h.id !== hitId
            ? h
            : {
                ...h,
                bucket: action === 'restore' ? 'new_company' : 'excluded',
                restoredFromExcluded: action === 'restore',
                audit: [...h.audit, {action, memberId: 'qa', at: nowIso}],
              },
        );
        b.counts = recalcCounts(b.hits);
        return route.fulfill({json: b});
      }
    }

    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // 1. U04 /prospecting/research: productName-only submit, separated HS candidates, switch HS -> stale banner + preserved history
  await page.goto('https://vela.test/prospecting/research');
  await page.getByLabel(/产品名称/).fill('LED 投光灯');
  await page.getByRole('button', {name: '一键调研'}).click();
  await page.getByRole('table',{name:'地区行情'}).getByText('1,020 台').waitFor();
  await page.locator('.prospecting-report-detail').getByText('940511').first().waitFor();
  await page.locator('.prospecting-report-detail').getByText('940542').first().waitFor();
  await page.getByRole('button', {name: '切换为此编码'}).click();
  await page.locator('.prospecting-banner.is-warn').getByText(/旧口径待重算/).waitFor();
  await page.locator('.prospecting-history-list').getByText('v2').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

  // 2. U05 /prospecting/leads: navigate via left sidebar 搜客 subnav -> fallback transparency, 7-bucket expand/filter, exclusion restore + undo toast
  await page.locator('#app-sidebar').getByRole('link', {name: '搜客', exact: true}).click();
  await page.waitForURL(/\/prospecting\/leads/);
  await page.getByText(/未配置专用服务，改用公开网页/).waitFor();

  // Default collapsed bar shows 原始命中 + 4 core buckets (5 buttons)
  assert.equal(await page.locator('.prospecting-bucket-btn').count(), 5);
  await page.getByRole('button', {name: /展开全部 7 分桶/}).click();
  assert.equal(await page.locator('.prospecting-bucket-btn').count(), 8);
  await page.locator('.prospecting-equation-line').getByText(/原始命中 7/).waitFor();

  // Filter to excluded bucket -> verify hardExcluded cannot be restored, soft excluded restores + undo via Toast
  await page.locator('.prospecting-bucket-btn[data-bucket="excluded"]').click();
  await page.getByText('规则初筛排除：疑似零售门店').waitFor();
  await page.getByText('不可捞回').waitFor();
  assert.equal(await page.getByRole('button', {name: '移回新增'}).count(), 1);

  await page.getByRole('button', {name: '移回新增'}).click();
  const toast = page.locator('.toast');
  await toast.getByText(/已将「Hanoi Bright Lighting」移回新增企业/).waitFor();
  assert.equal(await page.locator('.prospecting-bucket-btn[data-bucket="excluded"] strong').textContent(), '1');
  assert.equal(await page.locator('.prospecting-bucket-btn[data-bucket="new_company"] strong').textContent(), '2');

  await toast.getByRole('button', {name: '撤销'}).click();
  await page.locator('.toast').getByText(/退回排除分桶/).waitFor();
  assert.equal(await page.locator('.prospecting-bucket-btn[data-bucket="excluded"] strong').textContent(), '2');
  assert.equal(await page.locator('.prospecting-bucket-btn[data-bucket="new_company"] strong').textContent(), '1');

  // Multi-source search via unified NewSearchTaskModal: customs_public 502 reports partial failure while keeping succeeded sources
  await page.getByRole('button', {name: '新建搜客任务'}).click();
  const multiModal = page.getByRole('dialog', {name: '新建搜客任务'});
  await multiModal.getByRole('button', {name: '结构化表单'}).click();
  await multiModal.locator('input[name="product"]').fill('LED wholesale HCMC');
  await multiModal.getByLabel('公开网页').uncheck();
  await multiModal.getByLabel('互联网检索').check();
  await multiModal.getByLabel('海关公开资料').check();
  await multiModal.getByLabel('Google Maps 摘要').check();
  await multiModal.getByRole('button', {name: '开始搜客'}).click();
  await page.locator('.toast').getByText(/海关公开资料 检索失败，其余来源已保存结果/).waitFor();

  // 3. Controlled Maps batch creation via compact toolbar button & manual entry + <=1440px concurrent yield across 1440 / 1000 / 390px
  await page.getByRole('button', {name: '人工 Maps 核对'}).click();
  const mapsModal = page.getByRole('dialog', {name: '新建搜客任务'});
  await mapsModal.locator('input[name="product"]').fill('LED wholesale HCMC');
  await mapsModal.getByRole('button', {name: '建立 Maps 核对批次'}).click();
  await page.locator('.prospecting-maps-drawer').waitFor();

  await page.locator('.prospecting-maps-drawer').getByLabel(/企业名称/).fill('Mekong Lighting Corp');
  await page.locator('.prospecting-maps-drawer').getByLabel(/人工核对备注/).fill('人工核对 Maps 门店在营');
  await page.locator('.prospecting-maps-drawer').getByRole('button', {name: '确认核对结果'}).click();
  await page.locator('.prospecting-table').getByText('Mekong Lighting Corp').waitFor();

  for (const viewport of [
    {width: 1440, height: 900},
    {width: 1000, height: 800},
    {width: 390, height: 844},
  ]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(100);
    // Maps drawer open -> 0 overflowX
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px with Maps drawer open must have 0 overflowX`,
    );

    // Opening global Bot sidebar at <=1440px must automatically yield Maps drawer -> 0 overflowX
    await page.keyboard.press('Control+.');
    await page.locator('.global-bot-sidebar').waitFor();
    await page.locator('.prospecting-maps-drawer').waitFor({state: 'detached'});
    assert.equal(
      await page.locator('.prospecting-maps-drawer').count(),
      0,
      `${viewport.width}px Maps drawer must yield when global Bot sidebar opens`,
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px with global Bot open must have 0 overflowX`,
    );

    // Re-opening Maps drawer while global Bot is open at <=1440px must auto-collapse global Bot sidebar
    if (viewport.width <= 760) {
      await page.keyboard.press('Escape');
      await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});
      await page.getByRole('button', {name: '登记 Maps 人工核对'}).click();
    } else {
      await page.getByRole('button', {name: '登记 Maps 人工核对'}).click();
      await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});
    }
    await page.locator('.prospecting-maps-drawer').waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px after re-opening Maps drawer must have 0 overflowX`,
    );
  }

  // 4. Presentation mode toggle is removed from sidebar
  await page.setViewportSize({width: 1440, height: 900});
  assert.equal(await page.locator('#app-sidebar').getByRole('button', {name: /对外展示/}).count(), 0);
});

test('M3 plan approval, partial retry, diff refresh after 409, pending badges and removal of business quick actions', async context => {
  const nowIso = new Date().toISOString();
  const futureExpiresAt = () => new Date(Date.now() + 15 * 60_000).toISOString();
  const expiredPreviewAt = new Date(Date.now() - 15 * 60_000).toISOString();
  const managerId = '11111111-1111-4111-8111-111111111111';
  const specialistId = '22222222-2222-4222-8222-222222222222';
  const homeChatId = '33333333-3333-4333-8333-333333333333';
  const planId = '44444444-4444-4444-8444-444444444444';
  const decisionId = '55555555-5555-4555-8555-555555555555';
  const previewPlanExpiredId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const previewPlanStaleId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const previewPlanFreshId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  const data = qaWorkspace();
  data.customers = [{
    id: 'cust-m3', name: 'Manila Power Co', contact: 'Ana', phone: '+63 917 000 1234',
    email: 'ana@manilapower.ph', address: '', note: '', disabled: false, version: 1, updated: nowIso,
  }];
  const snapshot = makeBrowserCrmSnapshot([
    {id: 'cust-m3', name: 'Manila Power Co', stage: 'S2', tier: 'A', cityPort: '马尼拉港'},
  ]);
  snapshot.profiles[0].needs = '已有人工需求';

  const fullGrants = {
    schemaVersion: 2, enabled: true, writeMode: 'direct',
    modules: {overview: true, crm: true, orders: true, products: true, glossary: true, companies: true, templates: true, kb: true, chat: true, settings: true},
    allowAllAccounts: true, accountIds: [], allowAllCompanies: true, companyIds: [], allowAllCustomers: true, allowProposals: true,
  };
  const bots = [
    {
      id: managerId, name: '总管 Bot', description: '', avatar: 'robot', presetKind: 'crm',
      agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false,
      soul: '', memory: '', enabledMcpIds: [], coreGrants: fullGrants, scopeVersion: 1,
      capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: nowIso, updatedAt: nowIso,
    },
    {
      id: specialistId, name: '专职 CRM Bot', description: '', avatar: 'briefcase', presetKind: 'custom',
      agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false,
      soul: '', memory: '', enabledMcpIds: [], coreGrants: fullGrants, scopeVersion: 1,
      capabilities: {crmSync: true, orderPrefill: true, browserAutomation: false}, createdAt: nowIso, updatedAt: nowIso,
    },
  ];

  let plan = {
    id: planId,
    managerBotId: managerId,
    chatId: homeChatId,
    contextScopeKey: null,
    goal: '核查客户资料并准备更新',
    budgetLimit: 4,
    maxDepth: 1,
    status: 'awaiting_approval',
    decisionId,
    approvedBy: null,
    approvedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    steps: [
      {
        stepIndex: 0,
        input: {specialistBotId: specialistId, targetModule: 'crm', objectId: 'cust-m3', actionKind: 'inspect'},
        output: null, status: 'pending', errorMessage: null, attemptCount: 0, retryable: false, startedAt: null, finishedAt: null,
      },
      {
        stepIndex: 1,
        input: {specialistBotId: specialistId, targetModule: 'crm', objectId: 'cust-m3', actionKind: 'preview', changes: {cycle: '月度补货'}},
        output: null, status: 'pending', errorMessage: null, attemptCount: 0, retryable: false, startedAt: null, finishedAt: null,
      },
    ],
  };

  let decisionPending = true;
  let genericDecisionResolveCalled = 0;
  let planResolveCalls = 0;
  let planRetryCalls = 0;
  let planDetailFetches = 0;
  let planPreviewCalls = 0;
  let sessionRole = 'admin';
  const previewRequestBodies = [];
  const appliedPreviewIds = [];
  let inClientModePhase = false;
  const internalRequestsInClientMode = [];

  const kbWorkspace = {
    company: {
      companyId: data.companies[0].id,
      pricingConfig: {fxRate: 7.2, defaultMarkupRate: 0.05, decimalPlaces: 2, defaultIncoterms: 'FOB China'},
      guardConfig: {colleagueWindowHours: 48, colleagueNames: [], banTerms: []},
      revision: 1,
      updatedAt: nowIso,
    },
    entries: [
      {
        id: 'kb-rule-1',
        companyId: data.companies[0].id,
        kind: 'rule',
        topic: '报价红线',
        title: '最低起订量红线',
        content: '单笔订单不低于 500 件',
        priority: 10,
        status: 'active',
        searchAliases: 'MOQ',
        sourceRef: '',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ],
    quotes: [],
    assets: [],
    skill: {estimatedPrefixTokens: 120, prefixBudgetTokens: 8000, prefixMode: 'full'},
  };

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);

  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const {pathname} = url;
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: sessionRole, name: '测试员'}}});
    if (pathname === '/api/kb/workspace') return route.fulfill({json: kbWorkspace});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
    if (pathname.endsWith('/timeline')) return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: true}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') {
      return route.fulfill({json: {
        bots,
        chats: [{id: homeChatId, botId: managerId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}],
        automations: [],
      }});
    }
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: [], totalPending: 0, counts: {crm: 0, prefill: 0, reply: 0, decision: decisionPending ? 1 : 0}, nextCursor: null}});
    if (pathname === '/api/bots/decisions') {
      return route.fulfill({json: {
        decisions: decisionPending ? [{
          id: decisionId, botId: managerId, kind: 'decision_propose', state: 'pending', version: 1,
          reason: plan.goal, payload: {planId, topic: plan.goal, stepCount: 2, budgetLimit: 4},
          sourceVersions: {}, createdAt: nowIso, expiresAt: futureExpiresAt(), decidedAt: null, receiptRef: null,
        }] : [],
      }});
    }
    if (pathname === `/api/bots/decisions/${decisionId}/resolve`) {
      genericDecisionResolveCalled += 1;
      return route.fulfill({status: 500, json: {error: 'plan decision must use /api/bots/plans/:id/resolve'}});
    }
    if (pathname === '/api/bots/decisions/pending') {
      if (inClientModePhase) internalRequestsInClientMode.push(pathname);
      assert.equal(req.headers()['x-bot-view'], 'internal');
      return route.fulfill({json: {
        count: decisionPending ? 1 : 0,
        decisions: decisionPending ? [{
          id: decisionId, botId: managerId, kind: 'decision_propose', state: 'pending', version: 1,
          reason: plan.goal, payload: {planId, topic: plan.goal, stepCount: 2, budgetLimit: 4},
          sourceVersions: {}, createdAt: nowIso, expiresAt: futureExpiresAt(), decidedAt: null, receiptRef: null,
        }] : [],
      }});
    }
    if (pathname === '/api/bots/plans' && req.method() === 'GET') {
      if (inClientModePhase) internalRequestsInClientMode.push(pathname);
      return route.fulfill({json: {plans: [plan]}});
    }
    if (pathname === `/api/bots/plans/${planId}` && req.method() === 'GET') {
      planDetailFetches += 1;
      return route.fulfill({json: plan});
    }
    if (pathname === `/api/bots/plans/${planId}/resolve` && req.method() === 'POST') {
      planResolveCalls += 1;
      decisionPending = false;
      plan = {...plan, status: 'approved', approvedBy: 'qa', approvedAt: nowIso};
      return route.fulfill({json: plan});
    }
    if (pathname === `/api/bots/plans/${planId}/execute` && req.method() === 'POST') {
      plan = {
        ...plan,
        status: 'partial_failed',
        steps: [
          {...plan.steps[0], status: 'succeeded', attemptCount: 1, output: {missingFields: ['cycle']}},
          {...plan.steps[1], status: 'failed', attemptCount: 1, retryable: true, errorMessage: '网络超时，可重试'},
        ],
      };
      return route.fulfill({json: plan});
    }
    if (pathname === `/api/bots/plans/${planId}/steps/1/retry` && req.method() === 'POST') {
      planRetryCalls += 1;
      if (planRetryCalls === 1) {
        return route.fulfill({status: 403, json: {code: 'SOURCE_DENIED', error: '权限版本已变更'}});
      }
      plan = {
        ...plan,
        status: 'completed',
        steps: [
          plan.steps[0],
          {
            ...plan.steps[1],
            status: 'succeeded',
            attemptCount: 2,
            retryable: false,
            errorMessage: null,
            output: {
              previewId: previewPlanExpiredId,
              expiresAt: expiredPreviewAt,
              targetModule: 'crm',
              objectId: 'cust-m3',
              diff: [{field: 'cycle', before: null, after: '月度补货', action: 'add', protectedByManual: false}],
            },
          },
        ],
      };
      return route.fulfill({json: plan});
    }
    if (pathname === '/api/bots/quick-actions/preview' && req.method() === 'POST') {
      if (inClientModePhase) internalRequestsInClientMode.push(pathname);
      const body = req.postDataJSON();
      previewRequestBodies.push(body);
      planPreviewCalls += 1;
      const nextId = planPreviewCalls === 1 ? previewPlanStaleId : previewPlanFreshId;
      return route.fulfill({json: {
        previewId: nextId, expiresAt: futureExpiresAt(),
        targetModule: 'crm', objectId: 'cust-m3',
        diff: [{field: 'cycle', before: null, after: body.changes.cycle, action: 'add', protectedByManual: false}],
      }});
    }
    if (pathname === '/api/bots/quick-actions/apply' && req.method() === 'POST') {
      const body = req.postDataJSON();
      assert.equal(body.confirmed, true);
      appliedPreviewIds.push(body.previewId);
      if (body.previewId === previewPlanStaleId) {
        return route.fulfill({status: 409, json: {error: '版本已变更，请重新预览'}});
      }
      return route.fulfill({json: {opId: body.previewId, tool: 'bot_quick_apply', status: 'committed', ids: ['cust-m3'], mutatedScopes: ['crm']}});
    }
    if (pathname === '/api/bots/review') return route.fulfill({json: {items: [], groups: [], pendingCount: 0, nextCursor: null}});
    if (pathname === '/api/bots/prefills') return route.fulfill({json: {proposals: []}});
    if (pathname === '/api/bots/silent-followups') return route.fulfill({json: {dayKey: '2026-12-25', hints: []}});
    if (pathname === '/api/bots/takeover') return route.fulfill({json: {accounts: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname.endsWith('/messages') && pathname.startsWith('/api/bots/')) return route.fulfill({json: {messages: []}});
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // 1. CRM pending badge shows count=1, opens modal; then verify /bots plan approval uses /plans/:id/resolve (never generic /decisions/:id/resolve), executes to partial_failed, and single-step retry preserves step 0 artifact
  await page.goto('https://vela.test/customers');
  const crmBadge = page.locator('[data-pending-module="crm"]').first();
  await crmBadge.waitFor();
  assert.equal(await crmBadge.getAttribute('data-pending-count'), '1');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

  await page.goto('https://vela.test/bots');
  await page.locator('.bots-needs-you').getByRole('button', {name: '核准计划'}).click();
  await page.locator('.bots-needs-you').getByRole('button', {name: '立即执行'}).click();

  // After execute returns partial_failed, step 0 artifact ('采购周期') is preserved and step 1 has '重试此步骤'
  // First retry returns 403 -> refreshes GET /api/bots/plans/:id and shows permission change prompt; second retry completes while preserving step 0 artifact
  const planCard = page.locator(`[data-plan-id="${planId}"]`);
  await planCard.getByText(/缺项：采购周期/).waitFor();
  await planCard.getByRole('button', {name: '重试此步骤'}).click();
  await planCard.getByRole('alert').getByText(/权限或授权版本已变更/).waitFor();
  assert.ok(planDetailFetches >= 1);
  await planCard.getByRole('button', {name: '重试此步骤'}).click();
  await planCard.getByText('已完成').first().waitFor();
  await planCard.getByText(/缺项：采购周期/).waitFor();
  assert.equal(genericDecisionResolveCalled, 0);
  assert.equal(planResolveCalls, 1);
  assert.equal(planRetryCalls, 2);

  // 1b. Plan diff artifact modal: expired initialPreview -> clickable 重新生成预览 -> 409 on confirm -> 重新生成预览 -> confirm apply succeeds
  await planCard.getByRole('button', {name: '核对差异并写入'}).click();
  const planModal = page.getByRole('dialog');
  await planModal.getByRole('alert').getByText(/当前预览已过期/).waitFor();
  const planConfirmBtn = planModal.getByRole('button', {name: '确认写入'});
  assert.equal(await planConfirmBtn.isDisabled(), true);

  await planModal.getByRole('alert').getByRole('button', {name: '重新生成预览'}).click();
  await planModal.locator('button:has-text("确认写入"):enabled').waitFor({timeout: 5000});
  await planModal.getByRole('alert').waitFor({state: 'detached'});
  assert.equal(await planConfirmBtn.isDisabled(), false);
  assert.deepEqual(previewRequestBodies.at(-1), {
    managerBotId: managerId,
    specialistBotId: specialistId,
    targetModule: 'crm',
    objectId: 'cust-m3',
    changes: {cycle: '月度补货'},
  });

  await planConfirmBtn.click();
  await planModal.getByRole('alert').getByText(/底层记录刚刚发生变化/).waitFor();
  assert.equal(await planConfirmBtn.isDisabled(), true);

  await planModal.getByRole('alert').getByRole('button', {name: '重新生成预览'}).click();
  await planModal.locator('button:has-text("确认写入"):enabled').waitFor({timeout: 5000});
  await planModal.getByRole('alert').waitFor({state: 'detached'});
  assert.equal(await planConfirmBtn.isDisabled(), false);
  await planConfirmBtn.click();
  await planModal.waitFor({state: 'detached'});
  assert.deepEqual(appliedPreviewIds, [previewPlanStaleId, previewPlanFreshId]);

  // Knowledge base entries no longer expose the dual-Bot action for either role.
  await page.goto('https://vela.test/knowledge');
  await page.getByText('最低起订量红线').waitFor();
  assert.equal(await page.getByRole('button', {name: '快捷更新'}).count(), 0);
  sessionRole = 'member';
  await page.reload();
  await page.getByText('最低起订量红线').waitFor();
  assert.equal(await page.getByRole('button', {name: '快捷更新'}).count(), 0);
  sessionRole = 'admin';

  // The CRM badge still clears after the plan is resolved.
  await page.goto('https://vela.test/customers');
  await page.getByText('Manila Power Co').first().click();
  const drawer = page.locator('.crm-drawer');
  await drawer.waitFor();
  assert.equal(await page.locator('[data-pending-module="crm"]').count(), 0);
  assert.equal(await drawer.getByRole('button', {name: /快捷更新/}).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

  // 3. Presentation mode toggle is removed from sidebar
  assert.equal(await page.locator('#app-sidebar').getByRole('button', {name: /对外展示/}).count(), 0);
});

test('M5 prospecting U06 four-dimension dossier, evidence revoke/restore cascade, atomic CRM modal (target select + conflicts + 409 re-preview), and <=1440px Bot concurrency', async context => {
  const nowIso = new Date().toISOString();
  const data = qaWorkspace();
  data.customers = [
    {
      id: 'cust-1', name: 'Saigon Solar Old', address: '', contact: 'Minh', phone: '+84 28 3841',
      registration: '', email: 'info@saigonsolar.vn', note: '', disabled: false, version: 1, updated: nowIso,
    },
    {
      id: 'cust-2', name: 'Saigon Solar HCMC', address: '', contact: 'Lan', phone: '+84 28 3842',
      registration: '', email: 'sales@saigonsolar.vn', note: '', disabled: false, version: 1, updated: nowIso,
    },
  ];
  let workspaceRevision = 1;
  let stateGetCount = 0;

  const botId = '11111111-1111-4111-8111-111111111111';
  const homeChatId = '22222222-2222-4222-8222-222222222222';
  const mockBot = {
    id: botId, name: 'CRM 助手', description: '外贸助理', avatar: 'robot', presetKind: 'crm',
    agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', effort: 'medium', thinkingEnabled: false,
    permissionMode: 'full-access', autoSyncUnbound: true, docRevision: 1, profileVersion: 1, scopeVersion: 1,
    paused: false, soul: '', memory: '', enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso, updatedAt: nowIso,
  };

  const lead1Id = '11111111-2222-4333-8444-555555555551';
  const lead2Id = '11111111-2222-4333-8444-555555555552';
  const evImpId = 'eeeeeeee-1111-4111-8111-111111111113';

  const dossiers = new Map([
    [lead1Id, {
      id: lead1Id,
      companyName: 'Saigon Solar & Lighting Co.',
      domain: 'saigonsolar.vn',
      email: 'purchasing@saigonsolar.vn',
      country: '越南',
      sourceBatchId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      crmCustomerId: null,
      linkedCrmCustomerId: null,
      linkedCrm: null,
      convertedAt: null,
      dossierUpdatedAt: nowIso,
      status: 'active',
      dnc: false,
      dimensions: {
        company_identity: 'verified',
        product_fit: 'verified',
        direct_import_signal: 'verified',
        contact_channel: 'verified',
      },
      outreachEligibility: {eligible: true, reason: null},
      evidences: [
        {
          id: 'eeeeeeee-1111-4111-8111-111111111111', leadId: lead1Id, dimensionKey: 'company_identity',
          sourceKind: 'company_registry', sourceType: 'public_web', verdict: 'supports',
          url: 'https://dangkykinhdoanh.gov.vn/0314889210', excerpt: '越南企业注册核验存续，税号 0314889210',
          lineRef: '注册页', status: 'active', createdAt: nowIso, revokedAt: null, revokedReason: null,
          restoredAt: null, history: [],
        },
        {
          id: 'eeeeeeee-1111-4111-8111-111111111112', leadId: lead1Id, dimensionKey: 'product_fit',
          sourceKind: 'public_web', sourceType: 'public_web', verdict: 'supports',
          url: 'https://saigonsolar.vn/products', excerpt: '主营 IP66 LED 投光灯与工商业太阳能灯具',
          lineRef: '产品页', status: 'active', createdAt: nowIso, revokedAt: null, revokedReason: null,
          restoredAt: null, history: [],
        },
        {
          id: evImpId, leadId: lead1Id, dimensionKey: 'direct_import_signal',
          sourceKind: 'trade_record', sourceType: 'public_web', verdict: 'supports',
          url: 'https://trade.example.com/bl-saigon-2026', excerpt: '海关提单显示直接自中国进口 HS 940542 投光灯 2 票',
          lineRef: 'B/L #2026', status: 'active', createdAt: nowIso, revokedAt: null, revokedReason: null,
          restoredAt: null, history: [],
        },
        {
          id: 'eeeeeeee-1111-4111-8111-111111111114', leadId: lead1Id, dimensionKey: 'contact_channel',
          sourceKind: 'public_web', sourceType: 'public_web', verdict: 'supports',
          url: 'https://saigonsolar.vn/contact', excerpt: '采购部联系邮箱 purchasing@saigonsolar.vn',
          lineRef: '联系页', status: 'active', createdAt: nowIso, revokedAt: null, revokedReason: null,
          restoredAt: null, history: [],
        },
      ],
    }],
    [lead2Id, {
      id: lead2Id,
      companyName: 'Bangkok Lumina Import',
      domain: 'lumina.co.th',
      email: 'sales@lumina.co.th',
      country: '泰国',
      sourceBatchId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      crmCustomerId: null,
      linkedCrmCustomerId: null,
      linkedCrm: null,
      convertedAt: null,
      dossierUpdatedAt: nowIso,
      status: 'active',
      dnc: true,
      dimensions: {
        company_identity: 'verified',
        product_fit: 'pending',
        direct_import_signal: 'not_found',
        contact_channel: 'conflict',
      },
      outreachEligibility: {eligible: false, reason: '永久禁联、产品匹配待核、直接进口未查到、联系方式冲突'},
      evidences: [],
    }],
  ]);

  let diffVersionCounter = 0;
  let currentCrmVersionToken = 'tok-v1';
  let convertAttempts = 0;
  const convertPayloads = [];

  const toLeadSummary = d => {
    const {evidences: _ev, ...summary} = d;
    return summary;
  };

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);

  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') {
      stateGetCount++;
      return route.fulfill({json: {revision: workspaceRevision, data}});
    }
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [mockBot], chats: [{id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname.startsWith('/api/bots/chats/') && pathname.endsWith('/messages')) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot(data.customers.map(c => ({id: c.id, name: c.name})))});

    if (pathname === '/api/prospecting/workspace' && req.method() === 'GET') {
      return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches: []}});
    }
    if (pathname === '/api/prospecting/leads' && req.method() === 'GET') {
      return route.fulfill({json: [toLeadSummary(dossiers.get(lead1Id)), toLeadSummary(dossiers.get(lead2Id))]});
    }
    const dossierMatch = pathname.match(/^\/api\/prospecting\/leads\/([^/]+)\/dossier$/);
    if (dossierMatch && req.method() === 'GET') {
      return route.fulfill({json: dossiers.get(dossierMatch[1])});
    }
    const revokeMatch = pathname.match(/^\/api\/prospecting\/leads\/([^/]+)\/evidences\/([^/]+)\/(revoke|restore)$/);
    if (revokeMatch && req.method() === 'POST') {
      const d = dossiers.get(revokeMatch[1]);
      const evId = revokeMatch[2];
      const action = revokeMatch[3];
      const body = req.postDataJSON() ?? {};
      const at = new Date().toISOString();
      d.evidences = d.evidences.map(ev =>
        ev.id !== evId
          ? ev
          : action === 'revoke'
            ? {
                ...ev,
                status: 'revoked',
                revokedAt: at,
                revokedReason: body.reason || '人工撤销',
                history: [...ev.history, {action: 'revoke', at, memberId: 'qa', reason: body.reason || '人工撤销'}],
              }
            : {
                ...ev,
                status: 'active',
                restoredAt: at,
                history: [...ev.history, {action: 'restore', at, memberId: 'qa'}],
              },
      );
      const impActive = d.evidences.some(ev => ev.dimensionKey === 'direct_import_signal' && ev.status === 'active');
      d.dimensions = {
        ...d.dimensions,
        direct_import_signal: impActive ? 'verified' : 'pending',
      };
      d.outreachEligibility = impActive
        ? {eligible: true, reason: null}
        : {eligible: false, reason: '直接进口待核'};
      d.dossierUpdatedAt = at;
      return route.fulfill({json: d});
    }
    const diffMatch = pathname.match(/^\/api\/prospecting\/leads\/([^/]+)\/crm-diff$/);
    if (diffMatch && req.method() === 'POST') {
      const body = req.postDataJSON() ?? {};
      diffVersionCounter++;
      currentCrmVersionToken = `tok-v${diffVersionCounter}`;
      const candidates = [
        {id: 'cust-1', name: 'Saigon Solar Old', email: 'info@saigonsolar.vn'},
        {id: 'cust-2', name: 'Saigon Solar HCMC', email: 'sales@saigonsolar.vn'},
      ];
      if (!body.targetCustomerId) {
        return route.fulfill({json: {
          mode: 'link_existing',
          targetCustomerId: 'cust-1',
          candidates,
          requiresTargetSelection: true,
          dnc: false,
          crmVersionToken: currentCrmVersionToken,
          fields: [
            {field: 'name', action: 'conflict_choice', protectedByManual: true, crmValue: 'Saigon Solar Old', prospectValue: 'Saigon Solar & Lighting Co.'},
            {field: 'email', action: 'conflict_choice', protectedByManual: true, crmValue: 'info@saigonsolar.vn', prospectValue: 'purchasing@saigonsolar.vn'},
            {field: 'note', action: 'fill_empty', protectedByManual: false, crmValue: '', prospectValue: '官网 saigonsolar.vn\n国家/地区 越南'},
          ],
        }});
      }
      const chosen = candidates.find(c => c.id === body.targetCustomerId) ?? candidates[1];
      return route.fulfill({json: {
        mode: 'link_existing',
        targetCustomerId: chosen.id,
        candidates,
        requiresTargetSelection: false,
        dnc: false,
        crmVersionToken: currentCrmVersionToken,
        fields: [
          {field: 'name', action: 'conflict_choice', protectedByManual: true, crmValue: chosen.name, prospectValue: 'Saigon Solar & Lighting Co.'},
          {field: 'email', action: 'conflict_choice', protectedByManual: true, crmValue: chosen.email, prospectValue: 'purchasing@saigonsolar.vn'},
          {field: 'note', action: 'fill_empty', protectedByManual: false, crmValue: '', prospectValue: '官网 saigonsolar.vn\n国家/地区 越南'},
        ],
      }});
    }
    const convertMatch = pathname.match(/^\/api\/prospecting\/leads\/([^/]+)\/convert-crm$/);
    if (convertMatch && req.method() === 'POST') {
      convertAttempts++;
      const body = req.postDataJSON();
      convertPayloads.push(body);
      if (convertAttempts === 1) {
        return route.fulfill({status: 409, json: {error: '客户资料已变化，请重新预览并确认'}});
      }
      assert.equal(body.crmVersionToken, currentCrmVersionToken);
      const d = dossiers.get(convertMatch[1]);
      const at = new Date().toISOString();
      workspaceRevision++;
      d.linkedCrmCustomerId = body.targetCustomerId;
      d.crmCustomerId = body.targetCustomerId;
      d.linkedCrm = {id: body.targetCustomerId, name: 'Saigon Solar HCMC', email: 'purchasing@saigonsolar.vn'};
      d.convertedAt = at;
      return route.fulfill({json: {
        opId: body.opId,
        leadId: d.id,
        crmCustomerId: body.targetCustomerId,
        mode: 'link_existing',
        appliedFields: {email: 'purchasing@saigonsolar.vn', note: '官网 saigonsolar.vn\n国家/地区 越南'},
        convertedAt: at,
        workspaceRevision,
        dnc: false,
      }});
    }

    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // 1. Navigate to /prospecting/dossier and verify 4-cell status matrix + queue switch
  await page.goto('https://vela.test/prospecting/dossier');
  await page.locator('.prospecting-dossier-queue button', {hasText: 'Saigon Solar & Lighting Co.'}).click();
  await page.locator('.prospecting-dossier-detail h3', {hasText: 'Saigon Solar & Lighting Co.'}).waitFor();
  assert.equal(await page.locator('.prospecting-dim-cell').count(), 4);
  await page.locator('.prospecting-dim-cell[data-dimension="direct_import_signal"]').getByText('已核').waitFor();
  await page.locator('.prospecting-dossier-detail').getByText('开发信可定稿').waitFor();

  // Check second lead renders 冲突 / 待核 / 未查到 + 永久禁联
  await page.locator('.prospecting-dossier-queue button', {hasText: 'Bangkok Lumina Import'}).click();
  await page.locator('.prospecting-dossier-detail h3', {hasText: 'Bangkok Lumina Import'}).waitFor();
  await page.locator('.prospecting-dim-cell[data-dimension="company_identity"]').getByText('已核').waitFor();
  await page.locator('.prospecting-dim-cell[data-dimension="product_fit"]').getByText('待核').waitFor();
  await page.locator('.prospecting-dim-cell[data-dimension="direct_import_signal"]').getByText('未查到').waitFor();
  await page.locator('.prospecting-dim-cell[data-dimension="contact_channel"]').getByText('冲突').waitFor();
  await page.locator('.prospecting-banner.is-danger').getByText(/永久禁联/).waitFor();

  // Switch back to Saigon Solar for revoke -> cascade -> restore verification
  await page.locator('.prospecting-dossier-queue button', {hasText: 'Saigon Solar & Lighting Co.'}).click();
  await page.locator('.prospecting-dossier-detail h3', {hasText: 'Saigon Solar & Lighting Co.'}).waitFor();

  // 2. Revoke direct_import_signal evidence -> strikethrough '已撤销（可恢复）' + dimension falls back to 待核 + eligibility invalidated -> Restore recovers both
  const impRow = page.locator(`.prospecting-ev-row[data-evidence-id="${evImpId}"]`);
  await impRow.getByRole('button', {name: '撤销证据'}).click();
  await impRow.getByLabel('撤销原因（选填）').fill('提单收货人待二次核实');
  await impRow.getByRole('button', {name: '确认撤销'}).click();

  await impRow.getByText('已撤销（可恢复）').waitFor();
  await page.locator('.prospecting-dim-cell[data-dimension="direct_import_signal"]').getByText('待核').waitFor();
  await page.locator('.prospecting-dossier-detail').getByText('开发信定稿受阻').waitFor();
  await page.locator('.prospecting-banner.is-warn').getByText(/定稿资格已失效/).waitFor();

  await impRow.getByRole('button', {name: '恢复证据'}).click();
  await page.locator('.prospecting-dim-cell[data-dimension="direct_import_signal"]').getByText('已核').waitFor();
  await page.locator('.prospecting-dossier-detail').getByText('开发信可定稿').waitFor();

  // 3. Single-layer '转入 CRM' modal: requiresTargetSelection -> conflict choices gate -> 409 drift -> re-preview -> atomic write + workspace sync
  const stateGetsBeforeConvert = stateGetCount;
  await page.getByRole('button', {name: '转入 CRM', exact: true}).click();
  const modal = page.getByRole('dialog', {name: /转入 CRM/});
  await modal.waitFor();

  const confirmBtn = modal.getByRole('button', {name: '确认转入 CRM'});
  await modal.getByText('选择要关联的已有 CRM 客户', {exact: true}).waitFor();
  assert.equal(await confirmBtn.isDisabled(), true);

  // Pick second candidate -> triggers re-preview with concrete 4-category diff
  await modal.locator('.prospecting-crm-candidate', {hasText: 'Saigon Solar HCMC'}).click();
  await modal.locator('[data-diff-category="conflict_choice"]').waitFor();
  await modal.locator('[data-diff-category="fill_empty"]').waitFor();
  assert.equal(await confirmBtn.isDisabled(), true, 'Confirm must stay disabled until every conflict field is decided');

  // Decide first conflict -> still disabled
  await modal.getByRole('radiogroup', {name: '客户名称冲突拍板'}).getByLabel('保留 CRM 原值').check();
  assert.equal(await confirmBtn.isDisabled(), true);

  // Decide second conflict -> confirm enables
  await modal.getByRole('radiogroup', {name: '联系邮箱冲突拍板'}).getByLabel('采用潜客值').check();
  await modal.locator('button:enabled', {hasText: '确认转入 CRM'}).waitFor();

  // First submit hits 409 version drift -> locks confirm and shows '重新生成预览'
  await confirmBtn.click();
  await modal.getByText('客户资料已变化，请重新预览并确认').waitFor();
  assert.equal(await confirmBtn.isDisabled(), true);

  // Click '重新生成预览' -> reloads fresh token, resets decisions, re-confirm succeeds
  await modal.getByRole('button', {name: '重新生成预览'}).click();
  await modal.getByRole('button', {name: '重新生成预览'}).waitFor({state: 'detached'});
  await modal.getByRole('radiogroup', {name: '客户名称冲突拍板'}).waitFor();
  assert.equal(await confirmBtn.isDisabled(), true);
  await modal.getByRole('radiogroup', {name: '客户名称冲突拍板'}).getByLabel('保留 CRM 原值').check();
  await modal.getByRole('radiogroup', {name: '联系邮箱冲突拍板'}).getByLabel('采用潜客值').check();
  await modal.locator('button:enabled', {hasText: '确认转入 CRM'}).waitFor();
  await confirmBtn.click();

  await modal.waitFor({state: 'detached'});
  await page.locator('.prospecting-dossier-detail').getByText('已关联 CRM：Saigon Solar HCMC').waitFor();
  assert.equal(await page.getByRole('button', {name: '已转入 CRM'}).isDisabled(), true);
  assert.equal(convertPayloads.length, 2);
  assert.notEqual(convertPayloads[0].opId, convertPayloads[1].opId, 'Re-preview after 409 must mint a fresh opId');
  assert.ok(stateGetCount > stateGetsBeforeConvert, 'Successful CRM conversion must emit workspaceMutationBus to refresh workspace state');

  // 4. Responsive 1440px / 1000px / 390px with concurrent global 312px Bot sidebar -> 0 horizontal overflow
  for (const viewport of [
    {width: 1440, height: 900},
    {width: 1000, height: 800},
    {width: 390, height: 844},
  ]) {
    await page.setViewportSize(viewport);
    await page.locator('.prospecting-dim-matrix').waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px dossier view must have 0 horizontal overflow`,
    );

    await page.keyboard.press('Control+.');
    await page.locator('.global-bot-sidebar').waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px dossier + global Bot sidebar must have 0 horizontal overflow`,
    );

    if (viewport.width <= 760) {
      await page.keyboard.press('Escape');
    } else {
      await page.keyboard.press('Control+.');
    }
    await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});
  }
});

test('M6 prospecting U07 dual-draft + 8 gates + zero auto-send, U08 +3/+7 followups + 409 intercept + permanent DNC, and <=1440px Bot concurrency', async context => {
  const now = new Date();
  const nowIso = now.toISOString();
  const [step3, step7] = computeFollowupSchedule(nowIso);
  const due3Iso = step3.dueAt;
  const due7Iso = step7.dueAt;
  const data = qaWorkspace();
  const botId = '11111111-1111-4111-8111-111111111111';
  const homeChatId = '22222222-2222-4222-8222-222222222222';
  const mockBot = {
    id: botId, name: 'CRM 助手', description: '外贸助理', avatar: 'robot', presetKind: 'crm',
    agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', effort: 'medium', thinkingEnabled: false,
    permissionMode: 'full-access', autoSyncUnbound: true, docRevision: 1, profileVersion: 1, scopeVersion: 1,
    paused: false, soul: '', memory: '', enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso, updatedAt: nowIso,
  };

  const leadId = '33333333-4444-4555-8666-777777777771';
  const draftId = '44444444-4444-4555-8666-777777777771';
  const fu3Id = '55555555-4444-4555-8666-777777777771';
  const fu7Id = '55555555-4444-4555-8666-777777777772';
  const verifiedEmail = 'purchasing@saigonsolar.vn';

  const lead = {
    id: leadId,
    companyName: 'Saigon Solar & Lighting Co.',
    domain: 'saigonsolar.vn',
    email: verifiedEmail,
    country: '越南',
    sourceBatchId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    crmCustomerId: null,
    linkedCrmCustomerId: null,
    linkedCrm: null,
    convertedAt: null,
    dossierUpdatedAt: nowIso,
    status: 'active',
    dnc: false,
    dimensions: {
      company_identity: 'verified',
      product_fit: 'verified',
      direct_import_signal: 'verified',
      contact_channel: 'verified',
    },
    outreachEligibility: {eligible: true, reason: null},
  };

  let draft = null;
  let finalizeCalls = 0;
  let markSentCalls = 0;
  let markSentOpId = null;
  let resolveCalls = 0;
  let followups = [];
  let logs = [];

  function buildGates(current) {
    const hasContact = Boolean(current.recipientName.trim()) && current.recipientEmail.trim().toLowerCase() === verifiedEmail;
    return [
      {code: 'dnc', status: lead.dnc ? 'blocked' : 'passed', reason: lead.dnc ? '已永久禁联，不能继续联系' : '未命中禁联名单'},
      {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
      {code: 'unsubscribed_or_refused', status: lead.dnc ? 'blocked' : 'passed', reason: lead.dnc ? '对方已退订或明确拒绝联系' : '无退订或拒联记录'},
      {code: 'sender_company_mismatch', status: current.senderCompanyId === data.companies[0].id ? 'passed' : 'blocked', reason: current.senderCompanyId === data.companies[0].id ? '发件公司有效且一致' : '发件公司缺失、停用或已切换，请核对落款'},
      {code: 'dossier_not_eligible', status: 'passed', reason: '背调四维均已核实'},
      {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
      {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
      {code: 'missing_recipient_or_email', status: hasContact ? 'passed' : 'blocked', reason: hasContact ? '收件人和邮箱已核对' : '请填写收件人和已核实的联系邮箱，目前只能保存内部草稿'},
    ];
  }

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => {
    localStorage.setItem('trade-kit-current-company', id);
    window.__copiedTexts = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async text => {
          window.__copiedTexts.push(text);
        },
      },
    });
  }, data.companies[0].id);

  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [mockBot], chats: [{id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname.startsWith('/api/bots/chats/') && pathname.endsWith('/messages')) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});
    if (pathname === '/api/prospecting/workspace' && req.method() === 'GET') {
      return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches: []}});
    }
    if (pathname === '/api/prospecting/leads' && req.method() === 'GET') {
      return route.fulfill({json: [lead]});
    }
    if (pathname === '/api/prospecting/outreach' && req.method() === 'GET') {
      return route.fulfill({json: draft ? [draft] : []});
    }
    if (pathname === `/api/prospecting/leads/${leadId}/outreach` && req.method() === 'GET') {
      return route.fulfill({json: draft});
    }
    if (pathname === `/api/prospecting/leads/${leadId}/outreach/draft` && req.method() === 'POST') {
      const body = req.postDataJSON() ?? {};
      const modelSubject = 'Purchasing enquiries for Saigon Solar & Lighting Co.';
      const modelBody = 'Hello,\n\nStandard lead time is 15 days for IP66 LED floodlights.\n\nBest regards';
      const next = {
        id: draftId,
        leadId,
        modelSubject,
        modelBody,
        senderCompanyId: body.senderCompanyId ?? draft?.senderCompanyId ?? data.companies[0].id,
        recipientName: body.recipientName ?? draft?.recipientName ?? '',
        recipientEmail: (body.recipientEmail ?? draft?.recipientEmail ?? '').trim().toLowerCase(),
        editedSubject: body.editedSubject ?? draft?.editedSubject ?? modelSubject,
        editedBody: body.editedBody ?? draft?.editedBody ?? modelBody,
        status: 'internal_draft',
        invalidatedReason: null,
        version: (draft?.version ?? 0) + 1,
        createdAt: draft?.createdAt ?? nowIso,
        updatedAt: new Date().toISOString(),
        lead,
        gates: [],
      };
      next.gates = buildGates(next);
      draft = next;
      return route.fulfill({json: draft});
    }
    if (pathname === `/api/prospecting/outreach/${draftId}/finalize` && req.method() === 'POST') {
      finalizeCalls++;
      if (finalizeCalls === 1) {
        const blockedGates = buildGates(draft).map(g =>
          g.code === 'over_commitment'
            ? {...g, status: 'blocked', reason: '请移除最低价、交期保证或免责赔偿承诺'}
            : g,
        );
        return route.fulfill({status: 422, json: {error: '请移除最低价、交期保证或免责赔偿承诺', gates: blockedGates}});
      }
      draft = {
        ...draft,
        status: 'ready_for_manual_send',
        version: draft.version + 1,
        updatedAt: new Date().toISOString(),
        gates: buildGates(draft),
      };
      return route.fulfill({json: draft});
    }
    if (pathname === `/api/prospecting/outreach/${draftId}/mark-sent` && req.method() === 'POST') {
      markSentCalls++;
      const body = req.postDataJSON();
      markSentOpId = body.opId;
      draft = {
        ...draft,
        status: 'manually_sent',
        version: draft.version + 1,
        updatedAt: new Date().toISOString(),
        gates: buildGates(draft),
      };
      const log = {
        id: 'log-first-touch',
        leadId,
        draftId,
        opId: body.opId,
        eventKind: 'manual_first_touch',
        contactEmail: draft.recipientEmail,
        note: '',
        occurredAt: nowIso,
        createdAt: nowIso,
      };
      logs = [log, ...logs];
      followups = [
        {
          id: fu3Id, leadId, draftId, contactLogId: log.id, stepKind: 'day_3', dueAt: due3Iso,
          status: 'scheduled', cancelReason: null, resolvedAt: null, createdAt: nowIso, updatedAt: nowIso,
          lead, stopped: false,
        },
        {
          id: fu7Id, leadId, draftId, contactLogId: log.id, stepKind: 'day_7', dueAt: due7Iso,
          status: 'scheduled', cancelReason: null, resolvedAt: null, createdAt: nowIso, updatedAt: nowIso,
          lead, stopped: false,
        },
      ];
      return route.fulfill({json: log});
    }
    if (pathname === '/api/prospecting/followups' && req.method() === 'GET') {
      return route.fulfill({json: {followups, logs}});
    }
    if (pathname === '/api/prospecting/analytics' && req.method() === 'GET') {
      const sentCount = logs.some(l => l.eventKind === 'manual_first_touch' || l.eventKind === 'auto_sent') ? 1 : 0;
      return route.fulfill({
        json: {
          totalLeads: 1,
          draftCount: draft ? 1 : 0,
          sentCount,
          unbouncedCount: sentCount,
          repliedCount: 0,
          bouncedCount: 0,
          unsubscribedCount: logs.some(l => l.eventKind === 'unsubscribed') ? 1 : 0,
          replyRate: 0,
          repliedLeads: [],
          bouncedLeads: [],
          recentLogs: logs,
        },
      });
    }
    if (pathname === `/api/prospecting/followups/${fu3Id}/resolve` && req.method() === 'POST') {
      resolveCalls++;
      if (resolveCalls === 1) {
        followups = followups.map(item =>
          item.id === fu3Id
            ? {...item, status: 'cancelled', cancelReason: '已回信', resolvedAt: new Date().toISOString(), stopped: true}
            : item,
        );
        return route.fulfill({status: 409, json: {error: '已停发或已处理，请刷新跟进列表'}});
      }
      return route.fulfill({json: followups[0]});
    }
    if (pathname === `/api/prospecting/leads/${leadId}/contact-events` && req.method() === 'POST') {
      const body = req.postDataJSON();
      if (body.eventKind === 'unsubscribed' || body.eventKind === 'refused') {
        lead.dnc = true;
        followups = followups.map(item =>
          item.status === 'scheduled'
            ? {...item, status: 'blocked_dnc', cancelReason: '已退订', resolvedAt: new Date().toISOString(), lead: {...lead}, stopped: true}
            : {...item, lead: {...lead}},
        );
      }
      const evLog = {
        id: 'log-unsub',
        leadId,
        draftId,
        opId: body.opId,
        eventKind: body.eventKind,
        contactEmail: verifiedEmail,
        note: body.note ?? '',
        occurredAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };
      logs = [evLog, ...logs];
      return route.fulfill({json: evLog});
    }

    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // 1. Open /prospecting/outreach -> generate initial dual draft without email -> saves as internal_draft and blocks finalize/mark-sent
  await page.goto('https://vela.test/prospecting/outreach');
  await page.getByRole('button', {name: '生成并保存初始双稿'}).click();
  await page.locator('.prospecting-gate-col').waitFor();
  assert.equal(await page.locator('.prospecting-gate-col .prospecting-gate-item').count(), 8);
  await page.locator('.prospecting-gate-col [data-gate-code="missing_recipient_or_email"][data-gate-status="blocked"]').waitFor();
  assert.equal(await page.getByRole('button', {name: '通过门禁并定稿'}).isDisabled(), true);
  assert.equal(await page.getByRole('button', {name: '登记为已手工联系'}).isDisabled(), true);
  assert.equal(await page.getByRole('button', {name: /自动发信|一键发送|自动群发/}).count(), 0);

  // 2. Edit manual body & toggle Diff -> read-only model initial draft stays intact with diff highlight
  await page.getByLabel('邮件正文').fill('Hello Mr. Minh,\n\nStandard lead time is 12 days for IP66 LED floodlights.\n\nBest regards');
  await page.getByRole('button', {name: '对照初稿 Diff'}).click();
  await page.locator('.prospecting-editor-pane.is-model').getByText('模型初稿（只读保留）').waitFor();
  await page.locator('.prospecting-diff-del', {hasText: '15'}).waitFor();

  // 3. Fill recipient name & verified email -> save internal draft -> finalize hits 422 -> re-save & finalize -> copy does NOT call mark-sent -> mark manually sent
  await page.getByLabel('收件人姓名').fill('Mr. Minh');
  await page.getByLabel('收件邮箱').fill(verifiedEmail);
  await page.getByRole('button', {name: '保存内部草稿'}).click();
  await page.locator('button:has-text("通过门禁并定稿"):enabled').waitFor();

  // First finalize returns 422 with over_commitment gate blocked
  await page.getByRole('button', {name: '通过门禁并定稿'}).click();
  await page.locator('.prospecting-gate-col [data-gate-code="over_commitment"][data-gate-status="blocked"]').waitFor();
  await page.locator('.prospecting-banner.is-danger').getByText(/请移除最低价/).waitFor();

  // Save again to clear 422 gate and finalize cleanly
  await page.getByRole('button', {name: '保存内部草稿'}).click();
  await page.locator('button:has-text("通过门禁并定稿"):enabled').waitFor();
  await page.getByRole('button', {name: '通过门禁并定稿'}).click();
  await page.locator('button:has-text("登记为已手工联系"):enabled').waitFor();

  // Copy & mailto do NOT mutate contact state
  await page.getByRole('button', {name: '复制正文'}).click();
  await page.locator('.prospecting-copy-status').getByText(/不会更改联系状态/).waitFor();
  const mailtoHref = await page.getByRole('link', {name: '用本地邮箱打开（不改联系状态）'}).getAttribute('href');
  assert.ok(mailtoHref?.startsWith('mailto:purchasing%40saigonsolar.vn?subject='));
  assert.equal(markSentCalls, 0);

  // Mark manually sent -> enters U08
  await page.getByRole('button', {name: '登记为已手工联系'}).click();
  await page.getByRole('button', {name: '查看 +3/+7 跟进队列'}).first().waitFor();
  assert.equal(markSentCalls, 1);
  assert.ok(markSentOpId);

  // 4. Responsive 1440 / 1000 / 390px on U07 with concurrent global 312px Bot sidebar -> 0 overflow & gate column yields to top strip
  for (const viewport of [
    {width: 1440, height: 900},
    {width: 1000, height: 800},
    {width: 390, height: 844},
  ]) {
    await page.setViewportSize(viewport);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px outreach view must have 0 horizontal overflow`,
    );

    await page.keyboard.press('Control+.');
    await page.locator('.global-bot-sidebar').waitFor();
    await page.locator('.prospecting-gate-topstrip').waitFor();
    assert.equal(await page.locator('.prospecting-gate-col').count(), 0);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px outreach + global Bot sidebar must have 0 horizontal overflow`,
    );
    await page.keyboard.press(viewport.width <= 760 ? 'Escape' : 'Control+.');
    await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});
  }

  // 5. Jump to /prospecting/followups -> verify D+3/D+7 queue, 409 concurrent intercept, and permanent DNC unsubscribe stopping remaining followups
  await page.setViewportSize({width: 1440, height: 900});
  await page.getByRole('button', {name: '查看 +3/+7 跟进队列'}).first().click();
  await page.waitForURL(/\/prospecting\/followups/);
  await page.locator(`tr[data-followup-id="${fu3Id}"]`).getByText('D+3 工作日').waitFor();
  await page.locator(`tr[data-followup-id="${fu7Id}"]`).getByText('D+7 工作日').waitFor();
  await page.locator('li[data-log-kind="manual_first_touch"]').waitFor();

  // Trigger 409 concurrent intercept on D+3 complete -> refreshes queue and shows warning banner
  await page.locator(`tr[data-followup-id="${fu3Id}"]`).getByRole('button', {name: '标为已完成'}).click();
  await page.locator('.prospecting-banner.is-warn').getByText(/已拦截/).waitFor();
  await page.locator(`tr[data-followup-id="${fu3Id}"][data-followup-status="cancelled"]`).waitFor();

  // Open 登记联系结果 -> select 退订 -> requires secondary DNC confirmation -> stops D+7 immediately
  await page.getByRole('button', {name: '登记联系结果'}).click();
  const eventModal = page.getByRole('dialog', {name: '登记联系结果'});
  await eventModal.getByLabel('联系结果').selectOption('unsubscribed');
  await eventModal.getByText(/将永久写入获客与 CRM 双向禁联名单/).waitFor();
  const confirmDncBtn = eventModal.getByRole('button', {name: '确认永久禁联并登记'});
  assert.equal(await confirmDncBtn.isDisabled(), true);
  await eventModal.getByLabel(/我已确认对方退订或明确拒联/).check();
  await eventModal.locator('button:has-text("确认永久禁联并登记"):enabled').waitFor();
  await confirmDncBtn.click();
  await eventModal.waitFor({state: 'detached'});

  await page.locator(`tr[data-followup-id="${fu7Id}"][data-followup-status="blocked_dnc"]`).waitFor();
  await page.locator(`tr[data-followup-id="${fu7Id}"]`).getByText('禁联拦截').waitFor();
  await page.locator('li[data-log-kind="unsubscribed"]').waitFor();

  // 6. Responsive 1440 / 1000 / 390px on U08 with concurrent global Bot sidebar -> 0 horizontal overflow
  for (const viewport of [
    {width: 1440, height: 900},
    {width: 1000, height: 800},
    {width: 390, height: 844},
  ]) {
    await page.setViewportSize(viewport);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px followups view must have 0 horizontal overflow`,
    );

    await page.keyboard.press('Control+.');
    await page.locator('.global-bot-sidebar').waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px followups + global Bot sidebar must have 0 horizontal overflow`,
    );
    await page.keyboard.press(viewport.width <= 760 ? 'Escape' : 'Control+.');
    await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});
  }
});

test('M6 multi-lead regressions: target lead routing, createOnly 409, delayed-GET switch isolation, 409 save conflict retention, list refresh DNC sync, and DNC confirm scoping', async context => {
  const nowIso = new Date().toISOString();
  const [step3, step7] = computeFollowupSchedule(nowIso);
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const botId = '11111111-1111-4111-8111-111111111112';
  const homeChatId = '22222222-2222-4222-8222-222222222223';
  const mockBot = {
    id: botId, name: 'CRM 助手', description: '外贸助理', avatar: 'robot', presetKind: 'crm',
    agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', effort: 'medium', thinkingEnabled: false,
    permissionMode: 'full-access', autoSyncUnbound: true, docRevision: 1, profileVersion: 1, scopeVersion: 1,
    paused: false, soul: '', memory: '', enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso, updatedAt: nowIso,
  };

  const alphaId = '33333333-4444-4555-8666-777777777801';
  const bravoId = '33333333-4444-4555-8666-777777777802';
  const charlieId = '33333333-4444-4555-8666-777777777803';
  const alphaDraftId = '44444444-4444-4555-8666-777777777801';
  const bravoDraftId = '44444444-4444-4555-8666-777777777802';
  const charlieDraftId = '44444444-4444-4555-8666-777777777803';

  const makeLead = (id, companyName, domain, email) => ({
    id,
    companyName,
    domain,
    email,
    country: '越南',
    sourceBatchId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
    crmCustomerId: null,
    linkedCrmCustomerId: null,
    linkedCrm: null,
    convertedAt: null,
    dossierUpdatedAt: nowIso,
    status: 'active',
    dnc: false,
    dimensions: {
      company_identity: 'verified',
      product_fit: 'verified',
      direct_import_signal: 'verified',
      contact_channel: 'verified',
    },
    outreachEligibility: {eligible: true, reason: null},
  });

  const alpha = makeLead(alphaId, 'Alpha Industrial Co.', 'alpha.test', 'buy@alpha.test');
  const bravo = makeLead(bravoId, 'Bravo Solar Ltd.', 'bravo.test', 'buy@bravo.test');
  const charlie = makeLead(charlieId, 'Charlie Lighting Corp.', 'charlie.test', 'buy@charlie.test');
  const leads = [alpha, bravo, charlie];

  function buildGatesForLead(targetLead, draftFields) {
    const hasContact =
      Boolean(draftFields.recipientName.trim()) &&
      draftFields.recipientEmail.trim().toLowerCase() === targetLead.email;
    return [
      {code: 'dnc', status: targetLead.dnc ? 'blocked' : 'passed', reason: targetLead.dnc ? '已永久禁联，不能继续联系' : '未命中禁联名单'},
      {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
      {code: 'unsubscribed_or_refused', status: targetLead.dnc ? 'blocked' : 'passed', reason: targetLead.dnc ? '对方已退订或明确拒绝联系' : '无退订或拒联记录'},
      {code: 'sender_company_mismatch', status: draftFields.senderCompanyId === companyId ? 'passed' : 'blocked', reason: draftFields.senderCompanyId === companyId ? '发件公司有效且一致' : '发件公司不一致'},
      {code: 'dossier_not_eligible', status: targetLead.dnc ? 'blocked' : 'passed', reason: targetLead.dnc ? '永久禁联' : '背调四维均已核实'},
      {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
      {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
      {code: 'missing_recipient_or_email', status: hasContact ? 'passed' : 'blocked', reason: hasContact ? '收件人和邮箱已核对' : '请填写收件人和已核实的联系邮箱，目前只能保存内部草稿'},
    ];
  }

  function makeDraftRecord(id, targetLead, overrides = {}) {
    const base = {
      id,
      leadId: targetLead.id,
      modelSubject: `Purchasing enquiries for ${targetLead.companyName}`,
      modelBody: `Hello,\n\nStandard lead time is 15 days for ${targetLead.companyName}.\n\nBest regards`,
      senderCompanyId: companyId,
      recipientName: 'Mr. Buyer',
      recipientEmail: targetLead.email,
      editedSubject: `Purchasing enquiries for ${targetLead.companyName}`,
      editedBody: `Hello Mr. Buyer,\n\nStandard lead time is 15 days for ${targetLead.companyName}.\n\nBest regards`,
      status: 'internal_draft',
      invalidatedReason: null,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      lead: {...targetLead},
      gates: [],
      ...overrides,
    };
    base.gates = buildGatesForLead(targetLead, base);
    return base;
  }

  const draftsByLead = new Map([
    [bravoId, makeDraftRecord(bravoDraftId, bravo, {version: 1, status: 'internal_draft'})],
    [charlieId, makeDraftRecord(charlieDraftId, charlie, {version: 2, status: 'ready_for_manual_send'})],
  ]);

  let holdBravoGet = false;
  let releaseBravoGet = null;
  let bravoGetHeldResolve = null;
  let bravoGetHeld = new Promise(resolve => {
    bravoGetHeldResolve = resolve;
  });

  const batchPayloads = [];
  const savePayloads = [];
  let markSentCalls = 0;
  let simulateBravoConflictOnce = true;
  const followups = [
    {
      id: '55555555-4444-4555-8666-777777777801',
      leadId: alphaId,
      draftId: alphaDraftId,
      contactLogId: 'log-alpha-1',
      stepKind: 'day_3',
      dueAt: step3.dueAt,
      status: 'scheduled',
      cancelReason: null,
      resolvedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      lead: alpha,
      stopped: false,
    },
    {
      id: '55555555-4444-4555-8666-777777777802',
      leadId: bravoId,
      draftId: bravoDraftId,
      contactLogId: 'log-bravo-1',
      stepKind: 'day_7',
      dueAt: step7.dueAt,
      status: 'scheduled',
      cancelReason: null,
      resolvedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      lead: bravo,
      stopped: false,
    },
  ];
  const logs = [];

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    if (releaseBravoGet) releaseBravoGet();
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => {
    localStorage.setItem('trade-kit-current-company', id);
  }, companyId);

  await page.route('**/*', async route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [mockBot], chats: [{id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname.startsWith('/api/bots/chats/') && pathname.endsWith('/messages')) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});
    if (pathname === '/api/prospecting/workspace' && req.method() === 'GET') {
      return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches: []}});
    }
    if (pathname === '/api/prospecting/leads' && req.method() === 'GET') {
      return route.fulfill({json: leads.map(item => ({...item,sourceTypes:['customs_public'],
        outreachStatus:draftsByLead.get(item.id)?.status ?? null}))});
    }
    if (pathname === '/api/prospecting/outreach/batch-generate' && req.method() === 'POST') {
      const input = req.postDataJSON();
      batchPayloads.push(input);
      return route.fulfill({json:{items:input.leadIds.map(leadId => leadId === bravoId ?
        {leadId,ok:true,generation:'existing',draft:draftsByLead.get(bravoId)} : {leadId,ok:false,error:'暂未生成'})}});
    }
    if (pathname === `/api/prospecting/leads/${alphaId}/dossier` && req.method() === 'GET') {
      return route.fulfill({json: {...alpha, evidences: []}});
    }
    if (pathname === `/api/prospecting/leads/${bravoId}/dossier` && req.method() === 'GET') {
      return route.fulfill({json: {...bravo, evidences: []}});
    }
    if (pathname === `/api/prospecting/leads/${charlieId}/dossier` && req.method() === 'GET') {
      return route.fulfill({json: {...charlie, evidences: []}});
    }
    if (pathname === '/api/prospecting/outreach' && req.method() === 'GET') {
      // Return existing drafts first (bravo, charlie) so alpha is NOT sidebarItems[0]
      return route.fulfill({json: [...draftsByLead.values()]});
    }
    for (const targetLead of leads) {
      if (pathname === `/api/prospecting/leads/${targetLead.id}/outreach` && req.method() === 'GET') {
        if (targetLead.id === bravoId && holdBravoGet) {
          bravoGetHeldResolve();
          await new Promise(resolve => {
            releaseBravoGet = resolve;
          });
          holdBravoGet = false;
        }
        return route.fulfill({json: draftsByLead.get(targetLead.id) ?? null});
      }
      if (pathname === `/api/prospecting/leads/${targetLead.id}/outreach/draft` && req.method() === 'POST') {
        const body = req.postDataJSON() ?? {};
        savePayloads.push({leadId: targetLead.id, body});
        if (targetLead.id === alphaId && body.createOnly === true) {
          // Simulate another tab having already created & finalized alpha v2 before this click
          const existingFinalized = makeDraftRecord(alphaDraftId, alpha, {
            version: 2,
            status: 'ready_for_manual_send',
            editedBody: 'OTHER_TAB_FINALIZED_ALPHA_V2',
          });
          draftsByLead.set(alphaId, existingFinalized);
          return route.fulfill({status: 409, json: {error: '该企业已存在开发信草稿，请刷新查看最新版本'}});
        }
        if (targetLead.id === bravoId && simulateBravoConflictOnce && body.version === 1) {
          simulateBravoConflictOnce = false;
          const remoteV2 = makeDraftRecord(bravoDraftId, bravo, {
            version: 2,
            status: 'internal_draft',
            editedBody: 'REMOTE_CHANGED',
          });
          draftsByLead.set(bravoId, remoteV2);
          return route.fulfill({status: 409, json: {error: '开发信草稿已更新，请刷新后重试'}});
        }
        const prev = draftsByLead.get(targetLead.id);
        if (prev && body.version !== prev.version) {
          return route.fulfill({status: 409, json: {error: '开发信草稿版本已过期'}});
        }
        const next = makeDraftRecord(prev?.id ?? `draft-${targetLead.id}`, targetLead, {
          ...prev,
          senderCompanyId: body.senderCompanyId ?? prev?.senderCompanyId ?? companyId,
          recipientName: body.recipientName ?? prev?.recipientName ?? 'Mr. Buyer',
          recipientEmail: (body.recipientEmail ?? prev?.recipientEmail ?? targetLead.email).trim().toLowerCase(),
          editedSubject: body.editedSubject ?? prev?.editedSubject ?? `Purchasing enquiries for ${targetLead.companyName}`,
          editedBody: body.editedBody ?? prev?.editedBody ?? 'Body',
          status: 'internal_draft',
          version: (prev?.version ?? 0) + 1,
          updatedAt: new Date().toISOString(),
        });
        draftsByLead.set(targetLead.id, next);
        return route.fulfill({json: next});
      }
      if (pathname === `/api/prospecting/leads/${targetLead.id}/contact-events` && req.method() === 'POST') {
        const body = req.postDataJSON();
        if (body.eventKind === 'unsubscribed' || body.eventKind === 'refused') {
          targetLead.dnc = true;
          for (const item of followups) {
            if (item.leadId === targetLead.id && item.status === 'scheduled') {
              item.status = 'blocked_dnc';
              item.cancelReason = body.eventKind === 'unsubscribed' ? '已退订' : '已拒联';
              item.resolvedAt = new Date().toISOString();
              item.stopped = true;
              item.lead = {...targetLead};
            }
          }
        }
        const log = {
          id: `log-${Date.now()}`,
          leadId: targetLead.id,
          draftId: null,
          opId: body.opId,
          eventKind: body.eventKind,
          contactEmail: targetLead.email,
          note: body.note ?? '',
          occurredAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        };
        logs.unshift(log);
        return route.fulfill({json: log});
      }
    }
    if (pathname.startsWith('/api/prospecting/outreach/') && pathname.endsWith('/mark-sent') && req.method() === 'POST') {
      markSentCalls++;
      return route.fulfill({status: 500, json: {error: 'unexpected mark-sent in regression'}});
    }
    if (pathname === '/api/prospecting/followups' && req.method() === 'GET') {
      return route.fulfill({json: {followups, logs}});
    }
    if (pathname === '/api/prospecting/analytics' && req.method() === 'GET') {
      return route.fulfill({
        json: {
          totalLeads: 3,
          draftCount: 2,
          sentCount: 0,
          unbouncedCount: 0,
          repliedCount: 0,
          bouncedCount: 0,
          unsubscribedCount: 0,
          replyRate: 0,
          repliedLeads: [],
          bouncedLeads: [],
          recentLogs: logs,
        },
      });
    }

    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // PAUL-8 / PAUL-12: Chatwoot 3-pane filters intersect, partial success lands on the retained draft, retry only failed rows.
  await page.goto('https://vela.test/prospecting/dossier');
  await page.getByRole('combobox',{name:'国家或地区'}).selectOption('越南');
  await page.getByRole('combobox',{name:'来源'}).selectOption('customs_public');
  await page.getByRole('button',{name:'有邮箱'}).click();
  await page.getByRole('combobox',{name:'产品匹配度'}).selectOption('verified');
  await page.getByRole('combobox',{name:'发信状态'}).selectOption('none');
  assert.equal(await page.locator('.prospecting-cw-lead-row').count(),1);
  await page.getByLabel('全选当前可生成的客户').check();
  await page.getByRole('button',{name:'重置'}).click();
  const generate = page.getByRole('button',{name:/^生成开发信/});
  assert.equal(await generate.isDisabled(),true);
  await page.getByLabel('选择 Alpha Industrial Co.').check();
  await page.getByLabel('选择 Bravo Solar Ltd.').check();
  await generate.click();
  await page.waitForURL('https://vela.test/prospecting/outreach?lead='+bravoId);
  await page.locator('.prospecting-outreach-bar h2',{hasText:'Bravo Solar Ltd.'}).waitFor();
  assert.deepEqual(batchPayloads[0],{leadIds:[alphaId,bravoId],currentCompanyId:companyId,senderCompanyId:companyId});
  await page.getByRole('button',{name:'查看失败客户'}).click();
  await generate.click();
  await page.getByText('本次未生成开发信，请核对后重试').waitFor();
  assert.deepEqual(batchPayloads[1].leadIds,[alphaId]);
  assert.equal(await page.getByLabel('选择 Alpha Industrial Co.').isChecked(),true);

  // 1. BLOCKER 6: U06 dossier for draftless alpha -> click 「写开发信」 -> lands strictly on alpha (NOT bravo/charlie)
  await page.goto(`https://vela.test/prospecting/dossier?lead=${alphaId}`);
  await page.locator('.prospecting-dossier-detail h3', {hasText: 'Alpha Industrial Co.'}).waitFor();
  await page.locator('.prospecting-dossier-detail button:has-text("写开发信"):enabled').click();
  await page.waitForURL(/\/prospecting\/outreach/);
  await page.locator('.prospecting-outreach-bar h2', {hasText: 'Alpha Industrial Co.'}).waitFor();
  await page.getByText('尚未为「Alpha Industrial Co.」生成首封开发信').waitFor();

  // Direct URL /prospecting/outreach?lead=<alphaId> also lands strictly on alpha
  await page.goto(`https://vela.test/prospecting/outreach?lead=${alphaId}`);
  await page.locator('.prospecting-outreach-bar h2', {hasText: 'Alpha Industrial Co.'}).waitFor();
  await page.getByText('尚未为「Alpha Industrial Co.」生成首封开发信').waitFor();

  // 2. BLOCKER 7: Clicking 「生成并保存初始双稿」 sends createOnly: true; 409 loads existing finalized v2 draft without downgrading it
  await page.locator('button:has-text("生成并保存初始双稿"):enabled').click();
  await page.locator('.prospecting-banner.is-info').getByText('该企业已有最新草稿，已为你载入当前版本').waitFor();
  await page.locator('.prospecting-outreach-bar').getByText('已定稿 · 待手工发送').waitFor();
  await page.locator('.prospecting-outreach-bar').getByText(/版本 v2/).waitFor();
  assert.equal(savePayloads[0]?.leadId, alphaId);
  assert.equal(savePayloads[0]?.body?.createOnly, true);
  assert.equal(await page.getByLabel('邮件正文').inputValue(), 'OTHER_TAB_FINALIZED_ALPHA_V2');

  // 3. BLOCKER 1: Switch from finalized charlie to bravo with deferred GET -> isolates charlie form & disables/removes actions
  await page.locator('.prospecting-outreach-queue button', {hasText: 'Charlie Lighting Corp.'}).click();
  await page.locator('.prospecting-outreach-bar h2', {hasText: 'Charlie Lighting Corp.'}).waitFor();
  await page.locator('button:has-text("登记为已手工联系"):enabled').waitFor();
  assert.equal(await page.getByLabel('收件邮箱').inputValue(), 'buy@charlie.test');

  holdBravoGet = true;
  await page.locator('.prospecting-outreach-queue button', {hasText: 'Bravo Solar Ltd.'}).click();
  await bravoGetHeld;

  await page.locator('.prospecting-outreach-bar h2', {hasText: 'Bravo Solar Ltd.'}).waitFor();
  await page.getByText('正在读取开发信草稿与 8 项发前门禁…').waitFor();
  assert.equal(await page.locator('input[name="recipientEmail"]').count(), 0);
  assert.equal(await page.locator('button:has-text("登记为已手工联系"):enabled').count(), 0);
  assert.equal(await page.locator('button:has-text("复制正文"):enabled').count(), 0);
  assert.equal(await page.locator('a[href^="mailto:"]').count(), 0);
  assert.equal(markSentCalls, 0);

  // Release bravo GET -> bravo v1 loads cleanly
  releaseBravoGet();
  releaseBravoGet = null;
  await page.locator('input[name="recipientEmail"]').waitFor();
  assert.equal(await page.getByLabel('收件邮箱').inputValue(), 'buy@bravo.test');
  await page.locator('.prospecting-outreach-bar').getByText(/版本 v1/).waitFor();

  // 4. BLOCKER 4: Save 409 preserves local unsaved body + alert banner, then retries with v2 cleanly
  await page.getByLabel('邮件正文').fill('LOCAL_UNSAVED_DO_NOT_LOSE');
  await page.locator('button:has-text("保存内部草稿"):enabled').click();
  const conflictBanner = page.locator('[data-outreach-conflict="true"][role="alert"]');
  await conflictBanner.waitFor();
  await conflictBanner.getByText(/v2/).waitFor();
  assert.equal(await page.getByLabel('邮件正文').inputValue(), 'LOCAL_UNSAVED_DO_NOT_LOSE');

  await conflictBanner.locator('button:has-text("保留我的本地编辑，基于最新版重试保存"):enabled').click();
  await conflictBanner.waitFor({state: 'detached'});
  await page.locator('.prospecting-outreach-bar').getByText(/版本 v3/).waitFor();
  assert.equal(await page.getByLabel('邮件正文').inputValue(), 'LOCAL_UNSAVED_DO_NOT_LOSE');
  const retryPayload = savePayloads.at(-1);
  assert.equal(retryPayload?.leadId, bravoId);
  assert.equal(retryPayload?.body?.version, 2);
  assert.equal(retryPayload?.body?.editedBody, 'LOCAL_UNSAVED_DO_NOT_LOSE');

  // 5. BLOCKER 5: List refresh syncs selected lead's remote DNC/invalidation and immediately disables mark-sent
  await page.locator('.prospecting-outreach-queue button', {hasText: 'Charlie Lighting Corp.'}).click();
  await page.locator('.prospecting-outreach-bar h2', {hasText: 'Charlie Lighting Corp.'}).waitFor();
  await page.locator('.prospecting-outreach-bar').getByText('已定稿 · 待手工发送').waitFor();
  await page.locator('button:has-text("登记为已手工联系"):enabled').waitFor();

  // Another client records refused -> charlie becomes DNC + invalidated
  charlie.dnc = true;
  draftsByLead.set(
    charlieId,
    makeDraftRecord(charlieDraftId, charlie, {
      version: 3,
      status: 'invalidated',
      invalidatedReason: '已拒联',
    }),
  );
  await page.locator('.prospecting-outreach-queue button:has-text("刷新"):enabled').click();
  await page.locator('.prospecting-outreach-bar').getByText('草稿已失效').waitFor();
  await page.locator('.prospecting-banner.is-danger').getByText(/已拒联/).waitFor();
  assert.equal(await page.locator('.prospecting-outreach-bar').getByText('已定稿 · 待手工发送').count(), 0);
  assert.equal(await page.getByRole('button', {name: '登记为已手工联系'}).isDisabled(), true);

  // 6. BLOCKER 3: U08 permanent DNC confirmation resets immediately on lead switch & eventKind switch
  await page.goto('https://vela.test/prospecting/followups');
  await page.locator('button:has-text("登记联系结果"):enabled').click();
  const eventModal = page.getByRole('dialog', {name: '登记联系结果'});
  await eventModal.getByLabel('潜客企业').selectOption(alphaId);
  await eventModal.getByLabel('联系结果').selectOption('unsubscribed');
  const dncCheckbox = eventModal.locator('.prospecting-dnc-checkbox input[type="checkbox"]');
  const dncSubmit = eventModal.getByRole('button', {name: '确认永久禁联并登记'});

  await dncCheckbox.check();
  await eventModal.locator('button:has-text("确认永久禁联并登记"):enabled').waitFor();
  assert.equal(await dncCheckbox.isChecked(), true);

  // Switch lead alpha -> bravo: checkbox must immediately uncheck and submit must disable
  await eventModal.getByLabel('潜客企业').selectOption(bravoId);
  assert.equal(await dncCheckbox.isChecked(), false);
  assert.equal(await dncSubmit.isDisabled(), true);

  // Check for bravo + unsubscribed, then switch eventKind -> refused: must uncheck & disable again
  await dncCheckbox.check();
  await eventModal.locator('button:has-text("确认永久禁联并登记"):enabled').waitFor();
  await eventModal.getByLabel('联系结果').selectOption('refused');
  assert.equal(await dncCheckbox.isChecked(), false);
  assert.equal(await dncSubmit.isDisabled(), true);

  // Explicitly confirm bravo + refused -> only bravo becomes DNC, alpha stays non-DNC
  await dncCheckbox.check();
  await eventModal.locator('button:has-text("确认永久禁联并登记"):enabled').waitFor();
  await dncSubmit.click();
  await eventModal.waitFor({state: 'detached'});
  assert.equal(alpha.dnc, false);
  assert.equal(bravo.dnc, true);
});

test('M6 R2 outreach concurrency regressions (4A editBaseVersion conflict, 4B save-refresh recovery, 4C retry retention, 5A monotonic DNC merge)', async context => {
  const nowIso = new Date().toISOString();
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const botId = '11111111-1111-4111-8111-111111111113';
  const homeChatId = '22222222-2222-4222-8222-222222222224';
  const mockBot = {
    id: botId, name: 'CRM 助手', description: '外贸助理', avatar: 'robot', presetKind: 'crm',
    agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', effort: 'medium', thinkingEnabled: false,
    permissionMode: 'full-access', autoSyncUnbound: true, docRevision: 1, profileVersion: 1, scopeVersion: 1,
    paused: false, soul: '', memory: '', enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso, updatedAt: nowIso,
  };

  const dirtyLeadId = '33333333-4444-4555-8666-777777777901';
  const splitLeadId = '33333333-4444-4555-8666-777777777902';
  const dirtyDraftId = '44444444-4444-4555-8666-777777777901';
  const splitDraftId = '44444444-4444-4555-8666-777777777902';

  const makeLead = (id, companyName, domain, email) => ({
    id,
    companyName,
    domain,
    email,
    country: '越南',
    sourceBatchId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
    crmCustomerId: null,
    linkedCrmCustomerId: null,
    linkedCrm: null,
    convertedAt: null,
    dossierUpdatedAt: nowIso,
    status: 'active',
    dnc: false,
    dimensions: {
      company_identity: 'verified',
      product_fit: 'verified',
      direct_import_signal: 'verified',
      contact_channel: 'verified',
    },
    outreachEligibility: {eligible: true, reason: null},
  });

  const dirtyLead = makeLead(dirtyLeadId, 'Dirty Delta Co.', 'dirty.test', 'buy@dirty.test');
  const splitLead = makeLead(splitLeadId, 'Split Order Corp.', 'split.test', 'buy@split.test');
  const leads = [dirtyLead, splitLead];

  function buildGatesForLead(targetLead, draftFields) {
    const hasContact =
      Boolean(draftFields.recipientName.trim()) &&
      draftFields.recipientEmail.trim().toLowerCase() === targetLead.email;
    return [
      {code: 'dnc', status: targetLead.dnc ? 'blocked' : 'passed', reason: targetLead.dnc ? '已永久禁联，不能继续联系' : '未命中禁联名单'},
      {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
      {code: 'unsubscribed_or_refused', status: targetLead.dnc ? 'blocked' : 'passed', reason: targetLead.dnc ? '对方已退订或明确拒绝联系' : '无退订或拒联记录'},
      {code: 'sender_company_mismatch', status: draftFields.senderCompanyId === companyId ? 'passed' : 'blocked', reason: draftFields.senderCompanyId === companyId ? '发件公司有效且一致' : '发件公司不一致'},
      {code: 'dossier_not_eligible', status: targetLead.dnc ? 'blocked' : 'passed', reason: targetLead.dnc ? '永久禁联' : '背调四维均已核实'},
      {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
      {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
      {code: 'missing_recipient_or_email', status: hasContact ? 'passed' : 'blocked', reason: hasContact ? '收件人和邮箱已核对' : '请填写收件人和已核实的联系邮箱，目前只能保存内部草稿'},
    ];
  }

  function makeDraftRecord(id, targetLead, overrides = {}) {
    const base = {
      id,
      leadId: targetLead.id,
      modelSubject: `Purchasing enquiries for ${targetLead.companyName}`,
      modelBody: `Hello,\n\nStandard lead time is 15 days for ${targetLead.companyName}.\n\nBest regards`,
      senderCompanyId: companyId,
      recipientName: 'Mr. Buyer',
      recipientEmail: targetLead.email,
      editedSubject: `Purchasing enquiries for ${targetLead.companyName}`,
      editedBody: `Hello Mr. Buyer,\n\nStandard lead time is 15 days for ${targetLead.companyName}.\n\nBest regards`,
      status: 'internal_draft',
      invalidatedReason: null,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      lead: {...targetLead},
      gates: [],
      ...overrides,
    };
    base.gates = buildGatesForLead(targetLead, base);
    return base;
  }

  const draftsByLead = new Map([
    [dirtyLeadId, makeDraftRecord(dirtyDraftId, dirtyLead, {version: 1, status: 'internal_draft'})],
    [splitLeadId, makeDraftRecord(splitDraftId, splitLead, {version: 2, status: 'ready_for_manual_send'})],
  ]);

  const saveRequests = [];
  let failDirtyGetOnce = false;
  let holdSavePost = false;
  let releaseSavePost = null;
  let savePostHeldResolve = null;
  let savePostHeld = new Promise(resolve => {
    savePostHeldResolve = resolve;
  });

  let holdSplitDetailV2 = false;
  let releaseSplitDetailV2 = null;
  let splitDetailHeldResolve = null;
  let splitDetailHeld = new Promise(resolve => {
    splitDetailHeldResolve = resolve;
  });
  let splitDetailSettledResolve = null;
  let splitDetailSettled = new Promise(resolve => {
    splitDetailSettledResolve = resolve;
  });

  let holdListUntilReleased = false;
  let releaseListGet = null;

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    if (releaseSavePost) releaseSavePost();
    if (releaseSplitDetailV2) releaseSplitDetailV2();
    if (releaseListGet) releaseListGet();
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => {
    localStorage.setItem('trade-kit-current-company', id);
  }, companyId);

  await page.route('**/*', async route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [mockBot], chats: [{id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname.startsWith('/api/bots/chats/') && pathname.endsWith('/messages')) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});
    if (pathname === '/api/prospecting/workspace' && req.method() === 'GET') {
      return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches: []}});
    }
    if (pathname === '/api/prospecting/leads' && req.method() === 'GET') {
      if (holdListUntilReleased) {
        await new Promise(resolve => {
          const prev = releaseListGet;
          releaseListGet = () => {
            if (prev) prev();
            resolve();
          };
        });
      }
      return route.fulfill({json: leads.map(item => ({...item}))});
    }
    if (pathname === '/api/prospecting/outreach' && req.method() === 'GET') {
      if (holdListUntilReleased) {
        await new Promise(resolve => {
          const prev = releaseListGet;
          releaseListGet = () => {
            if (prev) prev();
            resolve();
          };
        });
      }
      return route.fulfill({json: [...draftsByLead.values()]});
    }
    if (pathname === `/api/prospecting/leads/${dirtyLeadId}/outreach` && req.method() === 'GET') {
      if (failDirtyGetOnce) {
        failDirtyGetOnce = false;
        return route.abort('failed');
      }
      return route.fulfill({json: draftsByLead.get(dirtyLeadId) ?? null});
    }
    if (pathname === `/api/prospecting/leads/${splitLeadId}/outreach` && req.method() === 'GET') {
      if (holdSplitDetailV2) {
        const snapshotV2 = structuredClone(draftsByLead.get(splitLeadId));
        holdSplitDetailV2 = false;
        splitDetailHeldResolve();
        await new Promise(resolve => {
          releaseSplitDetailV2 = resolve;
        });
        await route.fulfill({json: snapshotV2});
        splitDetailSettledResolve();
        return;
      }
      return route.fulfill({json: draftsByLead.get(splitLeadId) ?? null});
    }
    if (pathname === `/api/prospecting/leads/${dirtyLeadId}/outreach/draft` && req.method() === 'POST') {
      const body = req.postDataJSON() ?? {};
      const current = draftsByLead.get(dirtyLeadId);
      if (holdSavePost) {
        holdSavePost = false;
        savePostHeldResolve();
        await new Promise(resolve => {
          releaseSavePost = resolve;
        });
      }
      if (current && body.version !== current.version) {
        saveRequests.push({version: body.version, status: 409, body});
        return route.fulfill({status: 409, json: {error: '开发信草稿已更新，请刷新后重试'}});
      }
      const next = makeDraftRecord(dirtyDraftId, dirtyLead, {
        ...current,
        senderCompanyId: body.senderCompanyId ?? current.senderCompanyId,
        recipientName: body.recipientName ?? current.recipientName,
        recipientEmail: (body.recipientEmail ?? current.recipientEmail).trim().toLowerCase(),
        editedSubject: body.editedSubject ?? current.editedSubject,
        editedBody: body.editedBody ?? current.editedBody,
        status: 'internal_draft',
        version: current.version + 1,
        updatedAt: new Date().toISOString(),
      });
      draftsByLead.set(dirtyLeadId, next);
      saveRequests.push({version: body.version, status: 200, body});
      return route.fulfill({json: next});
    }
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // --- 4A: Edit body on v1 -> remote upgrades subject & body to v2 -> refresh surfaces conflict & normal save still sends v1 (409) ---
  await page.goto(`https://vela.test/prospecting/outreach?lead=${dirtyLeadId}`);
  await page.locator('.prospecting-outreach-bar h2', {hasText: 'Dirty Delta Co.'}).waitFor();
  await page.locator('.prospecting-outreach-bar').getByText(/版本 v1/).waitFor();

  await page.getByLabel('邮件正文').fill('LOCAL_UNSAVED_DO_NOT_LOSE');

  // Another client updates subject + body to v2
  draftsByLead.set(
    dirtyLeadId,
    makeDraftRecord(dirtyDraftId, dirtyLead, {
      version: 2,
      editedSubject: 'REMOTE_SUBJECT',
      editedBody: 'REMOTE_CHANGED',
    }),
  );

  // Click queue Refresh -> conflict alert appears immediately, local edits preserved
  await page.locator('.prospecting-outreach-queue button:has-text("刷新"):enabled').click();
  const conflictBanner = page.locator('[data-outreach-conflict="true"][role="alert"]');
  await conflictBanner.waitFor();
  await conflictBanner.getByText(/v2/).waitFor();
  assert.equal(await page.getByLabel('邮件正文').inputValue(), 'LOCAL_UNSAVED_DO_NOT_LOSE');

  // Clicking normal 「保存内部草稿」 MUST send editBaseVersion=1 (409), NOT silently send version=2
  const normalSaveResp = page.waitForResponse(
    res =>
      res.url().includes(`/api/prospecting/leads/${dirtyLeadId}/outreach/draft`) &&
      res.request().method() === 'POST',
  );
  await page.locator('button:has-text("保存内部草稿"):enabled').click();
  await normalSaveResp;
  await page.locator('.prospecting-outreach-foot button:has-text("保存内部草稿"):enabled').waitFor();
  await conflictBanner.waitFor();
  assert.equal(saveRequests.length, 1);
  assert.equal(saveRequests[0].version, 1);
  assert.equal(saveRequests[0].status, 409);
  assert.equal(draftsByLead.get(dirtyLeadId).version, 2);
  assert.equal(draftsByLead.get(dirtyLeadId).editedSubject, 'REMOTE_SUBJECT');
  assert.equal(await page.getByLabel('邮件正文').inputValue(), 'LOCAL_UNSAVED_DO_NOT_LOSE');

  // --- 4C: Under 409 conflict, Refresh fails on detail GET -> click main error bar 「重试」 -> local body & conflict alert preserved ---
  failDirtyGetOnce = true;
  await page.locator('.prospecting-outreach-queue button:has-text("刷新"):enabled').click();
  const detailErrBanner = page.locator(
    '.prospecting-outreach-main > .prospecting-banner.is-danger[role="alert"]:not([data-outreach-conflict="true"])',
  );
  await detailErrBanner.waitFor();
  await detailErrBanner.getByRole('button', {name: '重试'}).click();
  await detailErrBanner.waitFor({state: 'detached'});

  await conflictBanner.waitFor();
  assert.equal(await page.getByLabel('邮件正文').inputValue(), 'LOCAL_UNSAVED_DO_NOT_LOSE');

  // --- 4B: Explicit retry save with held POST disables Refresh during write and recovers cleanly afterwards ---
  holdSavePost = true;
  await conflictBanner.locator('button:has-text("保留我的本地编辑，基于最新版重试保存"):enabled').click();
  await savePostHeld;

  assert.equal(
    await page.locator('.prospecting-outreach-queue button:has-text("刷新")').isDisabled(),
    true,
    'Refresh button must be disabled while save POST is in flight',
  );
  assert.equal(
    await page.locator('.prospecting-outreach-foot button:has-text("正在保存…")').isDisabled(),
    true,
  );

  releaseSavePost();
  releaseSavePost = null;
  await conflictBanner.waitFor({state: 'detached'});
  await page.locator('.prospecting-outreach-bar').getByText(/版本 v3/).waitFor();
  await page.locator('.prospecting-outreach-foot button:has-text("保存内部草稿"):enabled').waitFor();
  await page.locator('.prospecting-outreach-queue button:has-text("刷新"):enabled').waitFor();
  assert.equal(saveRequests.at(-1)?.version, 2);
  assert.equal(saveRequests.at(-1)?.status, 200);

  // Follow-up edit + save works without sticking in 正在保存…
  await page.getByLabel('邮件正文').fill('SAVE NEXT');
  await page.locator('.prospecting-outreach-foot button:has-text("保存内部草稿"):enabled').click();
  await page.locator('.prospecting-outreach-bar').getByText(/版本 v4/).waitFor();
  await page.locator('.prospecting-outreach-foot button:has-text("保存内部草稿"):enabled').waitFor();
  assert.equal(await page.getByLabel('邮件正文').inputValue(), 'SAVE NEXT');

  // --- 5A: Out-of-order refresh where list gets refused invalidated v3 BEFORE delayed ready_for_manual_send v2 detail arrives ---
  await page.locator('.prospecting-outreach-queue button', {hasText: 'Split Order Corp.'}).click();
  await page.locator('.prospecting-outreach-bar h2', {hasText: 'Split Order Corp.'}).waitFor();
  await page.locator('.prospecting-outreach-bar').getByText('已定稿 · 待手工发送').waitFor();
  await page.locator('button:has-text("登记为已手工联系"):enabled').waitFor();

  // Trigger refresh: detail GET captures v2 and pauses; list GET waits until refused v3 is committed
  holdSplitDetailV2 = true;
  holdListUntilReleased = true;
  await page.locator('.prospecting-outreach-queue button:has-text("刷新"):enabled').click();
  await splitDetailHeld;

  // While refreshing, mark-sent MUST already be disabled
  assert.equal(
    await page.getByRole('button', {name: '登记为已手工联系'}).isDisabled(),
    true,
    'Mark-sent must be disabled while refresh is in progress',
  );

  // Another client records refused -> DB becomes invalidated v3 + dnc=true
  splitLead.dnc = true;
  draftsByLead.set(
    splitLeadId,
    makeDraftRecord(splitDraftId, splitLead, {
      version: 3,
      status: 'invalidated',
      invalidatedReason: '已拒联',
    }),
  );

  // Release list GET first -> v3 invalidated/DNC immediately projects to sidebar AND main panel
  holdListUntilReleased = false;
  if (releaseListGet) {
    releaseListGet();
    releaseListGet = null;
  }
  await page.locator('.prospecting-outreach-bar').getByText('草稿已失效').waitFor();
  await page.locator('.prospecting-outreach-bar').getByText('永久禁联').waitFor();
  await page.locator('.prospecting-outreach-bar').getByText(/版本 v3/).waitFor();
  assert.equal(await page.locator('.prospecting-outreach-bar').getByText('已定稿 · 待手工发送').count(), 0);
  assert.equal(await page.getByRole('button', {name: '登记为已手工联系'}).isDisabled(), true);

  // Now release the stale v2 detail GET and let it settle
  releaseSplitDetailV2();
  releaseSplitDetailV2 = null;
  await splitDetailSettled;
  await page.locator('.prospecting-outreach-queue button:has-text("刷新"):enabled').waitFor();

  // Both sidebar row AND main panel MUST remain invalidated v3 + DNC, and mark-sent MUST remain disabled
  const splitRow = page.locator('.prospecting-outreach-queue button', {hasText: 'Split Order Corp.'});
  await splitRow.getByText('禁联').waitFor();
  await splitRow.getByText('v3').waitFor();
  await page.locator('.prospecting-outreach-bar').getByText('草稿已失效').waitFor();
  await page.locator('.prospecting-outreach-bar').getByText(/版本 v3/).waitFor();
  assert.equal(await page.locator('.prospecting-outreach-bar').getByText('已定稿 · 待手工发送').count(), 0);
  assert.equal(await page.getByRole('button', {name: '登记为已手工联系'}).isDisabled(), true);
});

test('UI Distill Plan A: chat 312px stream without dual-Bot binding, Bots Home automations/settings and R1 regressions', async context => {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const olderIso = new Date(nowMs - 10 * 60_000).toISOString();
  const botId = '11111111-1111-4111-8111-111111111111';
  const homeChatId = '22222222-2222-4222-8222-222222222222';
  const scopedChatId = '22222222-2222-4222-8222-222222222223';
  const accId = '33333333-3333-4333-8333-333333333333';
  const threadId = '44444444-4444-4444-8444-444444444444';
  const sugOldId = '55555555-5555-4555-8555-555555555554';
  const sug1Id = '55555555-5555-4555-8555-555555555555';
  const fullCoreGrants = {
    schemaVersion: 2,
    enabled: true,
    writeMode: 'direct',
    modules: {
      overview: true,
      crm: true,
      orders: true,
      products: true,
      glossary: true,
      companies: true,
      templates: true,
      kb: true,
      chat: true,
      settings: true,
      prospecting: true,
    },
    allowAllAccounts: true,
    accountIds: [],
    allowAllCompanies: true,
    companyIds: [],
    allowAllCustomers: true,
    allowProposals: true,
  };
  const data = qaWorkspace();
  data.customers = [
    {
      id: 'cust-distill',
      name: 'Minh Solar Trading',
      address: 'Ho Chi Minh City',
      contact: 'Nguyen Minh',
      phone: '+84 90 384 1120',
      registration: '',
      email: 'minh@solar.vn',
      note: '高意向客户',
      language: 'en',
      currency: 'USD',
      disabled: false,
      version: 1,
      updated: nowIso,
    },
  ];
  const snapshot = makeBrowserCrmSnapshot([
    {id: 'cust-distill', name: 'Minh Solar Trading', stage: 'S2', status: 'open', tier: 'B', owner: '测试员', mustReply: true, tags: []},
  ]);
  const mockBot = {
    id: botId,
    name: '外贸业务总管',
    description: '全权处理外贸工作区任务',
    avatar: 'robot',
    presetKind: 'crm',
    agent: 'codex',
    model: 'gpt-5.4',
    reasoningEffort: 'medium',
    effort: 'medium',
    thinkingEnabled: false,
    permissionMode: 'full-access',
    coreGrants: fullCoreGrants,
    autoSyncUnbound: true,
    docRevision: 1,
    profileVersion: 1,
    scopeVersion: 1,
    paused: false,
    soul: '',
    memory: '',
    enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const longAutomationName = '越南市场太阳能灯每周潜客巡检与每日重点客户跟进整理';
  const automations = [
    {
      id: 'auto-1',
      botId,
      kind: 'crm_daily',
      name: '每日晚间聊天建档与跟进整理',
      prompt: '整理今日单聊',
      scheduleKind: 'daily',
      localTime: '21:30',
      daysOfWeek: [1, 2, 3, 4, 5],
      intervalMinutes: 60,
      timeZone: 'Asia/Shanghai',
      enabled: true,
      running: false,
      lastRunAt: nowIso,
      lastStatus: '上次已完成',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'auto-2',
      botId,
      kind: 'custom_prompt',
      name: longAutomationName,
      prompt: '巡检潜客',
      scheduleKind: 'interval',
      localTime: '09:00',
      daysOfWeek: [1],
      intervalMinutes: 60,
      timeZone: 'Asia/Shanghai',
      enabled: true,
      running: false,
      lastRunAt: nowIso,
      lastStatus: '未能完成 · 公开源超时',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  const recentSuggestions = [
    {
      id: sug1Id,
      threadId,
      triggerMessageId: null,
      userIntent: '报 12 天交期，FOB 报 USD 7.40/pc',
      targetLang: 'en',
      adoptedIndex: 0,
      provider: 'codex',
      createdAt: nowIso,
      suggestions: [
        {
          strategy: '直接报价 + 交期承诺',
          foreignText: 'For 500 pcs of 18W IP66 floodlight, we can confirm 12-day lead time. Best FOB price is USD 7.40/pc.',
          chineseMeaning: '500 只 18W IP66 投光灯可确认 12 天交期，FOB 优惠价 USD 7.40/只。',
        },
      ],
      metadata: {
        citations: [{tier: 'quote', label: '报价底线 · 18W 投光灯', detail: '首报 USD 7.40 / 底价 USD 6.80'}],
        metrics: {latencyMs: 85300, model: 'gpt-5.4'},
      },
    },
    {
      id: sugOldId,
      threadId,
      triggerMessageId: null,
      userIntent: 'OLDER_INTENT',
      targetLang: 'en',
      adoptedIndex: null,
      provider: 'codex',
      createdAt: olderIso,
      suggestions: [
        {
          strategy: '历史初报',
          foreignText: 'OLDER_SAMPLE',
          chineseMeaning: '历史旧方案中文释义',
        },
      ],
      metadata: {citations: []},
    },
  ];
  const thread = {
    id: threadId,
    waAccountId: accId,
    memberId: 'qa',
    memberName: '测试员',
    platform: 'whatsapp',
    peerJid: '84903841120@s.whatsapp.net',
    peerPhone: '+84 90 384 1120',
    peerName: 'Nguyen Minh',
    isGroup: false,
    customerId: 'cust-distill',
    customer: {id: 'cust-distill', name: 'Minh Solar Trading', phone: '+84 90 384 1120', contact: 'Nguyen Minh'},
    customerCandidates: [],
    detectedLang: 'en',
    lastMsgAt: nowIso,
    lastDirection: 'in',
    lastPreview: '500 pcs 18W floodlight lead time?',
    needsReply: true,
    messageCount: 1,
  };

  let preparePayloads = [];
  let adoptRequests = [];
  let commitSeq = 0;
  let nextPrepareAction = null;
  const scopedMessages = [];
  let scopedChatCreated = false;

  function armNextPrepare(mode = 'hold') {
    let startedResolve;
    let releaseResolve;
    const started = new Promise(resolve => { startedResolve = resolve; });
    const gate = new Promise(resolve => { releaseResolve = resolve; });
    nextPrepareAction = {mode, startedResolve, gate};
    return {started, release: val => releaseResolve(val)};
  }

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));

  await page.addInitScript(({companyId}) => {
    localStorage.setItem('trade-kit-current-company', companyId);
    window.__copiedTexts = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async text => {
          window.__copiedTexts.push(text);
        },
      },
    });
    let resolveChatTurn = null;
    window.__releaseChatTurn = () => {
      resolveChatTurn?.({ok: true, text: '并发对话已完成'});
      resolveChatTurn = null;
    };
    window.__cancelledChatTurnIds = [];
    window.tradeKitDesktop = {
      bot: {
        getStatus: async () => ({
          available: true,
          generation: 1,
          cliState: 'ready',
          cliPath: 'codex',
          cliVersion: '1.0.0',
          loggedIn: true,
          running: false,
          deviceBound: true,
          deviceFingerprintShort: 'dev-1',
          defaultEffort: 'medium',
        }),
        checkCli: async () => ({cliState: 'ready', loggedIn: true}),
        setDefaultEffort: async () => ({ok: true}),
        startSmokeTest: async () => ({ok: true}),
        cancelRun: async () => ({ok: true}),
        revokeDevice: async () => ({ok: true}),
        onStatus: () => () => {},
        onProgress: () => () => {},
        getProviderAccounts: async () => ({
          providers: [
            {
              id: 'codex',
              activeAccountId: 'acc-main',
              defaultModelId: 'gpt-5.4',
              models: [
                {
                  id: 'gpt-5.4',
                  label: 'GPT-5.4',
                  thinkingMode: 'effort',
                  efforts: [{value: 'low', label: 'Low'}, {value: 'medium', label: 'Medium'}],
                  defaultEffort: 'medium',
                },
              ],
              accounts: [
                {id: 'acc-main', kind: 'oauth', label: '主账号', email: 'main@vela.test', loggedIn: true, active: true, paused: false},
              ],
            },
            {
              id: 'claude',
              activeAccountId: 'acc-claude',
              defaultModelId: 'claude-sonnet-4-6',
              models: [
                {
                  id: 'claude-sonnet-4-6',
                  label: 'Claude Sonnet 4.6',
                  thinkingMode: 'effort',
                  efforts: [{value: 'medium', label: 'Medium'}, {value: 'high', label: 'High'}],
                  defaultEffort: 'high',
                },
              ],
              accounts: [
                {id: 'acc-claude', kind: 'oauth', label: 'Claude 账号', email: 'claude@vela.test', loggedIn: true, active: true, paused: false},
              ],
            },
          ],
        }),
        startBotChatTurn: async () => new Promise(resolve => {
          resolveChatTurn = resolve;
        }),
        cancelBotChatTurn: async input => {
          window.__cancelledChatTurnIds.push(input?.chatId ?? 'unknown');
          resolveChatTurn?.({ok: false, code: 'cancelled', error: '已取消'});
          resolveChatTurn = null;
          return {ok: true};
        },
        runChatSuggest: async () => ({
          ok: true,
          provider: 'codex',
          model: 'gpt-5.4',
          latencyMs: 920,
          rawReply: JSON.stringify({suggestions: []}),
        }),
        cancelChatSuggest: async () => ({ok: true}),
        selectProviderAccount: async () => ({ok: true}),
      },
    };
  }, {companyId: data.companies[0].id});

  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const {pathname} = url;
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
    if (pathname.endsWith('/timeline')) return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname.endsWith('/suggestions')) return route.fulfill({json: {customerId: 'cust-distill', suggestions: [], latestJob: null, documents: []}});
    if (pathname === '/api/chat/accounts') return route.fulfill({json: {accounts: [{id: accId, memberId: 'qa', memberName: '测试员', platform: 'whatsapp', waJid: '8613800008801@s.whatsapp.net', displayPhone: '+86 138 0000 8801', label: '主号', status: 'active', lastSyncAt: nowIso, createdAt: nowIso}]}});
    if (pathname === '/api/chat/threads') return route.fulfill({json: {threads: [thread], hasMore: false}});
    if (pathname === `/api/chat/threads/${threadId}/messages`) return route.fulfill({json: {thread, messages: [], hasMore: false}});
    if (pathname === `/api/chat/threads/${threadId}/customer-context`) {
      return route.fulfill({
        json: {
          threadId,
          linkedCustomer: {...data.customers[0], recentOrders: []},
          candidates: [],
          recentSuggestions,
        },
      });
    }
    if (pathname === '/api/chat/reminders') return route.fulfill({json: {reminders: []}});
    if (pathname.startsWith('/api/chat/suggestions/') && pathname.endsWith('/adopt') && req.method() === 'POST') {
      const sid = pathname.split('/')[4];
      const body = JSON.parse(req.postData() || '{}');
      adoptRequests.push({suggestionId: sid, adoptedIndex: body.adoptedIndex});
      const target = recentSuggestions.find(s => s.id === sid);
      if (target) target.adoptedIndex = body.adoptedIndex;
      return route.fulfill({json: {suggestion: target ?? recentSuggestions[0]}});
    }
    if (pathname === '/api/chat/suggest/prepare' && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      preparePayloads.push(body);
      const action = nextPrepareAction;
      nextPrepareAction = null;
      if (action) {
        action.startedResolve();
        const outcome = await action.gate;
        if (outcome === 'error') {
          return route.fulfill({status: 500, json: {error: '模型服务暂时不可用'}});
        }
      }
      return route.fulfill({
        json: {
          blocked: false,
          prepared: {
            threadId,
            waAccountId: accId,
            customerId: 'cust-distill',
            targetLang: 'en',
            userIntent: body.userIntent || '',
            companyId: data.companies[0].id,
            deepMode: Boolean(body.deepMode),
            forceTakeover: false,
            triggerMessage: null,
            systemPrompt: 'sys',
            userPayload: {},
            schema: {},
            prefixMode: 'inline',
            rulesTruncated: false,
            shortened: false,
          },
        },
      });
    }
    if (pathname === '/api/chat/suggest/commit' && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      commitSeq += 1;
      const created = {
        id: `66666666-6666-4666-8666-66666666666${commitSeq}`,
        threadId,
        triggerMessageId: null,
        userIntent: body.userIntent || '',
        targetLang: 'en',
        adoptedIndex: null,
        provider: 'codex',
        createdAt: new Date(Date.now() + commitSeq * 1000).toISOString(),
        suggestions: [
          {
            strategy: '跟进样品',
            foreignText: `Sample reply #${commitSeq}: ${body.userIntent || 'auto'}`,
            chineseMeaning: `第 ${commitSeq} 轮方案中文释义`,
          },
        ],
        metadata: {citations: [{tier: 'fact', label: '样品规则', detail: '3 天发样'}]},
      };
      recentSuggestions.unshift(created);
      return route.fulfill({json: {suggestion: created}});
    }
    if (pathname === '/api/bots/me') {
      return route.fulfill({
        json: {
          pendingReviewCount: 1,
          policy: {enabled: true, localTime: '21:30', timeZone: 'Asia/Shanghai', attachmentMode: 'off', approvedAccounts: [], version: 1},
          ownAccounts: [],
          activeRun: null,
          killSwitch: {disabled: false, reason: ''},
        },
      });
    }
    if (pathname === '/api/bots/workspace') {
      return route.fulfill({
        json: {
          bots: [mockBot],
          chats: [
            {id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso},
            ...(scopedChatCreated
              ? [{id: scopedChatId, botId, title: '聊天 · Minh Solar Trading', isHome: false, contextScopeKey: `chat:${threadId}`, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}]
              : []),
          ],
          automations,
        },
      });
    }
    if (pathname === `/api/bots/profiles/${botId}/chats` && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      scopedChatCreated = true;
      return route.fulfill({
        json: {
          id: scopedChatId,
          botId,
          title: body.title || '聊天',
          isHome: false,
          contextScopeKey: body.contextScopeKey || null,
          codexThreadId: null,
          lastMessagePreview: '',
          lastMessageAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      });
    }
    if (pathname === `/api/bots/chats/${scopedChatId}/messages` && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      const msg = {
        id: `msg-${scopedMessages.length + 1}`,
        chatId: scopedChatId,
        role: body.role || 'user',
        content: body.content || '',
        status: body.status || 'done',
        createdAt: nowIso,
      };
      scopedMessages.push(msg);
      return route.fulfill({
        json: {
          message: msg,
          chat: {id: scopedChatId, botId, title: '聊天 · Minh Solar Trading', isHome: false, contextScopeKey: `chat:${threadId}`, codexThreadId: null, lastMessagePreview: msg.content, lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso},
        },
      });
    }
    if (pathname === `/api/bots/chats/${scopedChatId}/messages` && req.method() === 'GET') {
      return route.fulfill({json: {messages: scopedMessages}});
    }
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: [
      {jobId: 'job-1', customerId: 'cust-distill', customerName: 'Minh Solar Trading', appliedFields: ['客户画像'], appliedAt: nowIso, canUndo: true},
    ]}});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: [
      {key: 'silent_outbox:d1', sourceId: 'd1', sourceKind: 'silent_outbox', sourceVersion: '1', title: 'Minh Solar Trading',
        meta: {threadId, platform: 'whatsapp', draftText: 'Would you like a sample?', autoSendEligible: false}},
    ], totalPending: 1, counts: {crm: 0, prefill: 0, reply: 1, decision: 0}, nextCursor: null}});
    if (pathname === '/api/bots/decisions') return route.fulfill({json: {decisions: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/prefills') return route.fulfill({json: {proposals: [
      {runId: 'p1', customerName: 'Minh Solar Trading', appliedQuoteId: 'order-1'},
    ]}});
    if (pathname === '/api/bots/takeover') return route.fulfill({json: {accounts: []}});
    if (pathname === '/api/bots/review') {
      return route.fulfill({
        json: {
          items: [
            {
              id: 'rev-1',
              kind: 'stage_hint',
              customerId: 'cust-distill',
              customerName: 'Minh Solar Trading',
              peerName: 'Nguyen Minh',
              stageHint: 'S3',
              createdAt: nowIso,
            },
          ],
          groups: [],
          pendingCount: 1,
          nextCursor: null,
        },
      });
    }
    if (pathname === '/api/bots/silent-followups') {
      return route.fulfill({
        json: {
          dayKey: '2026-12-25',
          hints: [
            {id: 'sil-1', customerId: 'cust-distill', customerName: 'Manila Green Grid', reason: '沉默 14 天 · 曾问 50W 样品'},
            {id: 'sil-2', customerId: 'cust-distill', customerName: 'Jakarta Sunpower', reason: '沉默 19 天 · 报价后未复'},
          ],
        },
      });
    }
    if (pathname === `/api/bots/chats/${homeChatId}/messages`) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/bots/chats/by-scope') {
      return route.fulfill({
        json: scopedChatCreated
          ? {chat: {id: scopedChatId, botId, title: '聊天 · Minh Solar Trading', isHome: false, contextScopeKey: `chat:${threadId}`, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}, messages: scopedMessages}
          : {chat: null, messages: []},
      });
    }
    if (pathname.startsWith('/api/bots/automations/') && req.method() === 'PATCH') {
      const id = pathname.split('/').pop();
      const body = JSON.parse(req.postData() || '{}');
      const target = automations.find(a => a.id === id);
      if (target && typeof body.enabled === 'boolean') target.enabled = body.enabled;
      return route.fulfill({json: target ?? {}});
    }
    return route.fulfill({status: 200, json: {}});
  });

  // Linked contacts use the regular customer controls.
  await page.goto('https://vela.test/chat?platform=whatsapp');
  await page.locator('.chat-thread-item', {hasText: 'Minh Solar Trading'}).click();
  const rightPanel = page.locator('.chat-right-panel');
  await rightPanel.getByRole('link', {name: 'Minh Solar Trading'}).waitFor();
  const activation = page.getByRole('button', {name: '载入激活草稿'});
  await activation.click();
  assert.equal(await page.locator('.chat-translate-input').inputValue(), 'Would you like a sample?');
  assert.equal(await activation.isDisabled(), true);

  assert.equal(await rightPanel.locator('.chat-filing-bar.is-filed').count(), 0);
  assert.equal(await rightPanel.getByRole('button', {name: /快捷改绑|快捷更新/}).count(), 0);

  // 2. Switch to Bot tab: verify 312px width, 0 overflow, zero dual-mode switch, zero adoptedIndex coloring, AND BLOCKER 6 real DOM Range measurement on GPT-5.4 & Claude Sonnet 4.6
  await rightPanel.getByRole('tab', {name: 'Bot'}).click();
  await rightPanel.locator('.chat-rc-line').first().waitFor();
  assert.equal(await rightPanel.locator('.chat-bot-mode-btn').count(), 0, 'dual-mode switch must be removed');
  assert.equal(await rightPanel.locator('.chat-rc-line.is-used').count(), 0, 'adoptedIndex must never color cards green');

  async function measureModelTriggerFit() {
    return rightPanel.evaluate(el => {
      const label = el.querySelector('.chat-rp-dock .vela-mp-trigger-label');
      const trigger = el.querySelector('.chat-rp-dock .vela-mp-trigger');
      if (!label || !trigger) return null;
      const range = document.createRange();
      range.selectNodeContents(label);
      return {
        text: label.textContent?.trim() ?? '',
        triggerWidth: Math.round(trigger.getBoundingClientRect().width),
        clientWidth: label.clientWidth,
        scrollWidth: label.scrollWidth,
        rangeWidth: range.getBoundingClientRect().width,
        display: getComputedStyle(label).display,
      };
    });
  }

  const chatDistillMetrics = await rightPanel.evaluate(el => {
    const scroll = el.querySelector('.chat-rp-scroll');
    const textarea = el.querySelector('.chat-rp-intent-input');
    return {
      width: Math.round(el.getBoundingClientRect().width),
      panelOverflowX: el.scrollWidth - el.clientWidth,
      scrollOverflowX: scroll ? scroll.scrollWidth - scroll.clientWidth : -1,
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      textareaResize: textarea ? getComputedStyle(textarea).resize : '',
      langSelectCount: el.querySelectorAll('.chat-rp-lang-select').length,
      recordMetaCount: el.querySelectorAll('.chat-rp-suggestion-record-meta').length,
      metricsFooterCount: el.querySelectorAll('.chat-rp-metrics-footer').length,
      oldFooterCount: el.querySelectorAll('.chat-rp-copilot-footer').length,
    };
  });
  assert.ok(chatDistillMetrics.width >= 308 && chatDistillMetrics.width <= 316);
  assert.equal(chatDistillMetrics.panelOverflowX, 0);
  assert.equal(chatDistillMetrics.scrollOverflowX, 0);
  assert.equal(chatDistillMetrics.docOverflowX, 0);
  assert.equal(chatDistillMetrics.textareaResize, 'none');
  assert.equal(chatDistillMetrics.langSelectCount, 0);
  assert.equal(chatDistillMetrics.recordMetaCount, 0);
  assert.equal(chatDistillMetrics.metricsFooterCount, 0);
  assert.equal(chatDistillMetrics.oldFooterCount, 0);

  // BLOCKER 6: GPT-5.4 fits without truncation (DOM Range <= clientWidth)
  const gptFit = await measureModelTriggerFit();
  assert.ok(gptFit && gptFit.display !== 'none' && gptFit.text === 'GPT-5.4');
  assert.ok(gptFit.rangeWidth <= gptFit.clientWidth + 0.5, `GPT-5.4 truncated: range=${gptFit.rangeWidth} client=${gptFit.clientWidth}`);
  assert.ok(gptFit.scrollWidth <= gptFit.clientWidth, `GPT-5.4 scrollWidth=${gptFit.scrollWidth} > clientWidth=${gptFit.clientWidth}`);

  // Switch to Claude Sonnet 4.6 and verify zero truncation via DOM Range
  await rightPanel.locator('.chat-rp-dock .vela-mp-trigger').click();
  await rightPanel.getByRole('tab', {name: 'Claude'}).click();
  await rightPanel.getByRole('option', {name: 'Claude Sonnet 4.6'}).click();
  const claudeFit = await measureModelTriggerFit();
  assert.ok(claudeFit && claudeFit.text === 'Claude Sonnet 4.6', `Expected Claude Sonnet 4.6, got ${claudeFit?.text}`);
  assert.ok(claudeFit.rangeWidth <= claudeFit.clientWidth + 0.5, `Claude Sonnet 4.6 truncated: range=${claudeFit.rangeWidth} client=${claudeFit.clientWidth}`);
  assert.ok(claudeFit.scrollWidth <= claudeFit.clientWidth, `Claude Sonnet 4.6 scrollWidth=${claudeFit.scrollWidth} > clientWidth=${claudeFit.clientWidth}`);

  // Switch back to GPT-5.4
  await rightPanel.locator('.chat-rp-dock .vela-mp-trigger').click();
  await rightPanel.getByRole('tab', {name: 'Codex'}).click();
  await rightPanel.getByRole('option', {name: 'GPT-5.4', exact: true}).click();

  // Collapsible 参考依据 on legacy suggestion round
  const citeBtn = rightPanel.getByRole('button', {name: /参考依据 \(1\)/});
  assert.equal(await citeBtn.getAttribute('aria-expanded'), 'false');
  await citeBtn.click();
  assert.equal(await citeBtn.getAttribute('aria-expanded'), 'true');
  await rightPanel.getByText('报价底线 · 18W 投光灯').waitFor();

  // BLOCKER 4 / NIT 2: Earlier legacy suggestion round is read-only & collapsed by default; expanding and copying marks line 已复制 WITHOUT firing /adopt writeback
  const olderTurn = rightPanel.locator(`.chat-bot-turn[data-suggestion-id="${sugOldId}"]`);
  await olderTurn.locator('.chat-rc-peek').click();
  await olderTurn.getByRole('button', {name: '复制第 1 句外文'}).click();
  await olderTurn.locator('.chat-rc-line.is-used .chat-rc-mark', {hasText: '已复制'}).waitFor();
  assert.equal(adoptRequests.length, 0, 'read-only legacy history cards must not fire /adopt');
  assert.equal(await page.evaluate(() => window.__copiedTexts.includes('OLDER_SAMPLE')), true);

  // Unified Bot composer sends directly into Bot chat turn without mode switch
  const intentInput = rightPanel.locator('.chat-rp-intent-input');
  await intentInput.fill('CHAT_TURN_B');
  await intentInput.press('Enter');
  await rightPanel.locator('.chat-rc-exchange.is-running').waitFor();
  assert.equal(await page.evaluate(() => window.__cancelledChatTurnIds.length), 0);
  await page.evaluate(() => window.__releaseChatTurn());
  await rightPanel.getByText('并发对话已完成').waitFor();

  // 3. Bots right pane Home Plan A + BLOCKER 7 long automation wrapping & zero hover shift + full-access BotSettingsView
  await page.goto('https://vela.test/bots');
  await page.locator('.bots-orca-home').waitFor();
  const recent = page.getByRole('region', {name: '最近自动整理'});
  await recent.getByText(/客户画像/).waitFor();
  assert.equal(await recent.getByRole('link', {name: '查看客户'}).getAttribute('href'), '/customers?customer=cust-distill');
  assert.equal(await recent.getByRole('link', {name: '查看聊天'}).getAttribute('href'), '/chat?platform=whatsapp&thread=' + threadId);
  assert.equal(await recent.getByRole('link', {name: '查看订单'}).getAttribute('href'), '/orders/order-1/preview');
  const botsHomeMetrics = await page.locator('.bots-pane-right').evaluate(el => {
    const body = el.querySelector('.bots-orca-right-body');
    const filterTabs = Array.from(el.querySelectorAll('.bots-ny-filter-btn')).map(b => b.textContent?.trim() ?? '');
    const autoRows = Array.from(el.querySelectorAll('.bots-auto-row'));
    const switches = el.querySelectorAll('.bots-auto-switch[role="switch"]');
    return {
      width: Math.round(el.getBoundingClientRect().width),
      paneOverflowX: el.scrollWidth - el.clientWidth,
      bodyOverflowX: body ? body.scrollWidth - body.clientWidth : -1,
      filterTabCount: filterTabs.length,
      silentStripCount: el.querySelectorAll('.bots-ny-silent-bar').length,
      silentListInitiallyHidden: el.querySelectorAll('.bots-ny-silent-list').length === 0,
      idleOrchRowCount: el.querySelectorAll('.bot-orch-section.is-idle .bot-orch-trigger-btn').length,
      autoRowCount: autoRows.length,
      switchCount: switches.length,
      primaryBlueButtonsInNeedsYou: el.querySelectorAll('.bots-needs-you .btn.primary').length,
    };
  });
  assert.equal(botsHomeMetrics.width, 312);
  assert.equal(botsHomeMetrics.paneOverflowX, 0);
  assert.equal(botsHomeMetrics.bodyOverflowX, 0);
  assert.equal(botsHomeMetrics.filterTabCount, 2);
  assert.equal(botsHomeMetrics.silentStripCount, 1);
  assert.equal(botsHomeMetrics.silentListInitiallyHidden, true);
  assert.equal(botsHomeMetrics.idleOrchRowCount, 1);
  assert.equal(botsHomeMetrics.autoRowCount, 2);
  assert.equal(botsHomeMetrics.switchCount, 2);
  assert.equal(botsHomeMetrics.primaryBlueButtonsInNeedsYou, 0);

  // BLOCKER 7: Long automation name wraps naturally with zero ellipsis truncation and zero hover shift
  const longAutoRow = page.locator('.bots-auto-row', {hasText: longAutomationName});
  const longAutoName = longAutoRow.locator('.bots-auto-name');
  const idleBox = await longAutoName.evaluate(el => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(r.width),
      height: Math.round(r.height),
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
      textOverflow: cs.textOverflow,
      whiteSpace: cs.whiteSpace,
    };
  });
  assert.notEqual(idleBox.textOverflow, 'ellipsis');
  assert.notEqual(idleBox.whiteSpace, 'nowrap');
  assert.ok(idleBox.scrollWidth <= idleBox.clientWidth + 1, `Long auto name overflowed: scroll=${idleBox.scrollWidth} client=${idleBox.clientWidth}`);
  assert.ok(idleBox.height >= 28, `Long auto name should wrap to >=2 lines, height=${idleBox.height}`);
  await longAutoRow.hover();
  const hoverBox = await longAutoName.evaluate(el => {
    const r = el.getBoundingClientRect();
    return {x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height)};
  });
  assert.deepEqual(hoverBox, {x: idleBox.x, y: idleBox.y, width: idleBox.width, height: idleBox.height});

  // Expand silent clients strip and toggle automation linear switch
  await page.locator('.bots-ny-silent-toggle').click();
  await page.locator('.bots-ny-silent-list').getByText('Manila Green Grid').waitFor();
  const crmAutoSwitch = page.locator('.bots-auto-switch[role="switch"][aria-label*="每日晚间聊天建档与跟进整理"]');
  assert.equal(await crmAutoSwitch.getAttribute('aria-checked'), 'true');
  await crmAutoSwitch.click();
  await page.waitForFunction(() => document.querySelector('.bots-auto-switch[role="switch"][aria-label*="每日晚间聊天建档与跟进整理"]')?.getAttribute('aria-checked') === 'false');
  await page.locator('.bots-home-meta-count', {hasText: '1/2'}).waitFor();

  // BotSettingsView: full access info block for full-access Bot
  await page.locator('.bots-right-tab', {hasText: '设置'}).click();
  await page.locator('.bots-settings-view').getByText('已对 Agent 开放全部工作区数据与工具').waitFor();
  await page.locator('.bot-inset-row-btn', {hasText: '工作区能力'}).click();
  await page.locator('.bots-settings-view').getByText('访问权限：完全访问').waitFor();
  assert.equal(await page.locator('.bots-settings-view').getByText('高级数据权限').count(), 0);

  // Presentation mode button completely gone
  assert.equal(await page.locator('#app-sidebar').getByRole('button', {name: /对外展示/}).count(), 0);
});

test('remove-policy-gates (Bots Web mode): direct CRM run without approvedAccounts gate, minimal schedule save without modals, and V2 full-access upgrade', async context => {
  const nowIso = new Date().toISOString();
  const restrictedBotId = '11111111-1111-4111-8111-111111111199';
  const homeChatId = '22222222-2222-4222-8222-222222222299';
  const activeAccId = '33333333-3333-4333-8333-333333333399';
  const data = qaWorkspace();
  let botState = {
    id: restrictedBotId,
    name: '历史受限助手',
    description: '尚未升级的历史 Bot',
    avatar: 'robot',
    presetKind: 'crm',
    agent: 'codex',
    model: 'gpt-5.4',
    reasoningEffort: 'medium',
    effort: 'medium',
    thinkingEnabled: false,
    permissionMode: 'full-access',
    coreGrants: {
      schemaVersion: 2,
      enabled: false,
      writeMode: 'propose',
      modules: {
        overview: false, crm: true, orders: true, products: true, glossary: false,
        companies: false, templates: false, kb: true, chat: true, settings: false, prospecting: false,
      },
      allowAllAccounts: false,
      accountIds: [],
      allowAllCompanies: false,
      companyIds: [],
      allowAllCustomers: false,
      allowProposals: true,
    },
    autoSyncUnbound: true,
    docRevision: 1,
    profileVersion: 1,
    scopeVersion: 2,
    paused: false,
    soul: '',
    memory: '',
    enabledMcpIds: [],
    capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  let policyState = {
    enabled: false,
    localTime: '21:30',
    timeZone: 'Asia/Shanghai',
    attachmentMode: 'authorized',
    approvedAccounts: [],
    version: 3,
  };
  let ownAccounts = [
    {
      id: activeAccId,
      platform: 'whatsapp',
      label: '在线主号',
      displayPhone: '+86 138 0000 9999',
      status: 'active',
      aclEpoch: 4,
      approved: true,
      approvalStale: false,
    },
  ];
  let crmAutomation = {
    id: 'auto-crm-web',
    botId: restrictedBotId,
    kind: 'crm_daily',
    name: '每日客户整理',
    prompt: '整理今日单聊',
    scheduleKind: 'daily',
    localTime: '21:30',
    daysOfWeek: [1, 2, 3, 4, 5],
    intervalMinutes: 60,
    timeZone: 'Asia/Shanghai',
    enabled: false,
    running: false,
    lastRunAt: nowIso,
    lastStatus: '上次已完成',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const policyPatches = [];
  const grantPatches = [];
  const runPosts = [];

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));

  await page.addInitScript(({companyId}) => {
    localStorage.setItem('trade-kit-current-company', companyId);
  }, {companyId: data.companies[0].id});

  await page.route('**/*', async route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') {
      return route.fulfill({
        json: {
          pendingReviewCount: 0,
          policy: policyState,
          ownAccounts,
          activeRun: null,
          killSwitch: {disabled: false, reason: ''},
        },
      });
    }
    if (pathname === '/api/bots/runs' && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      runPosts.push(body);
      return route.fulfill({json: {run: {id: 'run-crm-1', kind: 'crm_daily', state: 'waiting_device'}, deduplicated: false}});
    }
    if (pathname === '/api/bots/me/policy' && req.method() === 'PATCH') {
      const body = JSON.parse(req.postData() || '{}');
      policyPatches.push(body);
      policyState = {
        ...policyState,
        enabled: body.enabled ?? policyState.enabled,
        localTime: body.localTime ?? policyState.localTime,
        version: policyState.version + 1,
      };
      return route.fulfill({json: {policy: policyState}});
    }
    if (pathname === `/api/bots/profiles/${restrictedBotId}/grants` && req.method() === 'PATCH') {
      const body = JSON.parse(req.postData() || '{}');
      grantPatches.push(body);
      botState = {...botState, coreGrants: body.coreGrants, scopeVersion: (botState.scopeVersion ?? 2) + 1};
      return route.fulfill({json: {bot: botState, scopeVersion: botState.scopeVersion}});
    }
    if (pathname === '/api/bots/workspace') {
      return route.fulfill({
        json: {
          bots: [botState],
          chats: [{id: homeChatId, botId: restrictedBotId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}],
          automations: [crmAutomation],
        },
      });
    }
    if (pathname === '/api/bots/automations/auto-crm-web' && req.method() === 'PATCH') {
      const body = JSON.parse(req.postData() || '{}');
      crmAutomation = {...crmAutomation, ...body};
      return route.fulfill({json: crmAutomation});
    }
    if (pathname === `/api/bots/chats/${homeChatId}/messages`) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: [], totalPending: 0, counts: {crm: 0, prefill: 0, reply: 0, decision: 0}, nextCursor: null}});
    if (pathname === '/api/bots/decisions') return route.fulfill({json: {decisions: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/prefills') return route.fulfill({json: {proposals: []}});
    if (pathname === '/api/bots/takeover') return route.fulfill({json: {accounts: []}});
    if (pathname === '/api/bots/review') return route.fulfill({json: {items: [], groups: [], pendingCount: 0, nextCursor: null}});
    if (pathname === '/api/bots/silent-followups') return route.fulfill({json: {dayKey: '2026-12-25', hints: []}});
    return route.fulfill({status: 200, json: {}});
  });

  await page.goto('https://vela.test/bots');
  await page.locator('.bots-orca-home').waitFor();

  // 1. Even with policy.approvedAccounts = [], clicking run on daily CRM starts directly without jumping to Settings
  const autoRow = page.locator('.bots-auto-row', {hasText: '每日客户整理'});
  await autoRow.hover();
  await autoRow.getByRole('button', {name: /立即运行/}).click();
  await page.waitForFunction(() => document.querySelector('.bots-orca-home') !== null);
  assert.equal(runPosts.length, 1);
  assert.equal(runPosts[0].kind, 'crm_daily');
  assert.equal(await page.locator('.bots-settings-view').count(), 0);

  // 1b. Toggling daily CRM automation switch on Home in Web mode sends minimal schedule patch (no desktopConfirmed / approvedAccounts / attachmentMode)
  const homeAutoSwitch = autoRow.locator('.bots-auto-switch[role="switch"]');
  await homeAutoSwitch.click();
  await page.waitForFunction(() => document.querySelector('.bots-auto-switch[role="switch"]')?.getAttribute('aria-checked') === 'true');
  assert.equal(policyPatches.length, 1);
  assert.deepEqual(policyPatches[0], {expectedVersion: 3, enabled: true, localTime: '21:30'});
  assert.equal('approvedAccounts' in policyPatches[0], false);
  assert.equal('attachmentMode' in policyPatches[0], false);
  assert.equal('desktopConfirmed' in policyPatches[0], false);

  // 2. Settings -> 工作区能力: zero legacy account approval button, zero attachment switch, zero consent modals, direct Web save
  await page.locator('.bots-right-tab', {hasText: '设置'}).click();
  const settingsView = page.locator('.bots-settings-view');
  await settingsView.waitFor();
  await settingsView.getByText(/受限访问（未完全开放）/).waitFor();
  await settingsView.locator('.bot-inset-row-btn', {hasText: '工作流与技能'}).click();
  await settingsView.getByText('vela-quote-assistant · 需桌面端').waitFor();
  await settingsView.getByRole('button', {name: '返回设置'}).click();
  await settingsView.locator('.bot-inset-row-btn', {hasText: '工作区能力'}).click();
  await settingsView.getByText('访问权限：受限访问（未完全开放）').waitFor();
  assert.equal(await settingsView.getByRole('button', {name: '授权聊天账号'}).count(), 0);
  assert.equal(await settingsView.getByText('解析聊天附件').count(), 0);
  assert.equal(await settingsView.getByText('CRM 整理账号').count(), 0);

  const dailyRow = settingsView.locator('.bot-inset-row', {hasText: '每日定时整理'});
  await dailyRow.locator('input[type="checkbox"]').uncheck({force: true});
  await settingsView.locator('input[type="time"]').fill('09:30');
  await settingsView.getByRole('button', {name: '保存整理设置'}).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await settingsView.getByText('整理设置已保存').waitFor();
  assert.equal(policyPatches.length, 2);
  assert.deepEqual(policyPatches[1], {expectedVersion: 4, enabled: false, localTime: '09:30'});
  assert.equal('approvedAccounts' in policyPatches[1], false);
  assert.equal('attachmentMode' in policyPatches[1], false);
  assert.equal('desktopConfirmed' in policyPatches[1], false);

  // 3. Explicit V2 restricted Bot can still upgrade to full access cleanly
  await settingsView.getByRole('button', {name: '开启完全访问'}).click();
  await settingsView.getByText('访问权限：完全访问').waitFor();
  assert.equal(grantPatches.length, 1);
  assert.equal(grantPatches[0].expectedScopeVersion, 2);
  assert.equal(grantPatches[0].coreGrants.enabled, true);
  assert.equal(grantPatches[0].coreGrants.writeMode, 'direct');

  // 4. With zero active chat accounts, clicking run shows plain connect-account hint and stays on Home
  ownAccounts = [];
  await page.reload();
  await page.locator('.bots-orca-home').waitFor();
  const autoRow2 = page.locator('.bots-auto-row', {hasText: '每日客户整理'});
  await autoRow2.hover();
  await autoRow2.getByRole('button', {name: /立即运行/}).click();
  await page.getByText('暂无已连接的聊天账号，请先在「聊天」页连接 WhatsApp、Zalo 或 Meta 账号后再运行。').waitFor();
  assert.equal(await page.locator('.bots-settings-view').count(), 0);
  assert.equal(runPosts.length, 1);
});

test('Chat prefill retries in place, syncs the workspace and opens the order directly', async context => {
  const nowIso = new Date().toISOString();
  const accId = '33333333-3333-4333-8333-333333333371';
  const threadId = '44444444-4444-4444-8444-444444444471';
  const custId = 'cust-prefill-1';
  const data = qaWorkspace();
  const order = createOrder(data.templates[0], data, data.companies[0].id);
  let polls = 0, revision = 1;
  let failed = true;
  data.customers = [{
    id: custId,
    name: '胡志明太阳能源',
    address: 'Ho Chi Minh City',
    contact: 'Minh',
    phone: '+84 901234567',
    registration: '',
    email: 'minh@solar.vn',
    note: '',
    disabled: false,
    version: 1,
    updated: nowIso,
  }];

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));

  await page.addInitScript(({companyId}) => {
    localStorage.setItem('trade-kit-current-company', companyId);
    if (localStorage.getItem('test-prefill-web-mode') === '1') return;
    window.__prefillNextResult = {ok: false, error: '当前单聊暂无可提取的报价明细，请补充对话后再试。'};
    window.tradeKitDesktop = {
      bot: {
        getStatus: async () => ({
          available: true,
          generation: 1,
          cliState: 'ready',
          cliPath: 'codex',
          cliVersion: '1.0.0',
          loggedIn: true,
          running: false,
          deviceBound: true,
          deviceFingerprintShort: 'dev-1',
          defaultEffort: 'medium',
        }),
        checkCli: async () => ({cliState: 'ready', loggedIn: true}),
        setDefaultEffort: async () => ({ok: true}),
        startSmokeTest: async () => ({ok: true}),
        cancelRun: async () => ({ok: true}),
        revokeDevice: async () => ({ok: true}),
        bindServerDevice: async () => ({ok: true, deviceId: 'dev-1', fingerprintShort: 'dev-1'}),
        savePolicyWithDevice: async () => ({ok: true}),
        getSchedulerStatus: async () => ({available: true, serverBound: true, deviceId: 'dev-1', state: 'idle', paused: false}),
        setSchedulerPaused: async paused => ({available: true, serverBound: true, deviceId: 'dev-1', state: 'idle', paused}),
        triggerOwnRun: async () => window.__prefillNextResult,
        onStatus: () => () => {},
        onProgress: () => () => {},
        onSchedulerStatus: () => () => {},
        getProviderAccounts: async () => ({available: true, autoSwitchEnabled: false, providers: []}),
      },
    };
  }, {companyId: data.companies[0].id});

  await page.route('**/*', async route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision, data}});
    if (pathname === '/api/bots/prefills/run-prefill-42') {
      if (failed) return route.fulfill({json: {state: 'failed'}});
      if (++polls === 1) return route.fulfill({json: {runId: 'run-prefill-42', state: 'leased'}});
      if (revision === 1) { data.quotes.unshift(order); revision++; }
      return route.fulfill({json: {runId: 'run-prefill-42', state: 'completed', appliedQuoteId: order.id,
        payload: {appliedAction: 'updated', appliedOrderNumber: order.number, updateSummary: '已修改数量'}}});
    }
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot(data.customers)});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false, localTime: '12:00', timeZone: 'Asia/Shanghai', attachmentMode: 'authorized', approvedAccounts: [], version: 1}, ownAccounts: [], activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/settings/translation-config') return route.fulfill({json: {configured: false, source: 'none', baseUrl: '', model: '', keyHint: '', updatedAt: null}});
    if (pathname === '/api/chat/accounts') {
      return route.fulfill({json: {accounts: [{id: accId, memberId: 'qa', memberName: '测试员', waJid: '8613800001111@s.whatsapp.net', displayPhone: '+86 138 0000 1111', label: '主力 WhatsApp', status: 'active', lastCursor: 1, lastSeenAt: nowIso, createdAt: nowIso, updatedAt: nowIso}]}});
    }
    if (pathname === '/api/chat/threads') {
      return route.fulfill({json: {threads: [{id: threadId, waAccountId: accId, memberId: 'qa', memberName: '测试员', peerJid: '84901234567@s.whatsapp.net', peerPhone: '+84 901234567', peerName: 'Minh', isGroup: false, customerId: custId, customer: {id: custId, name: '胡志明太阳能源', phone: '+84 901234567', contact: 'Minh'}, customerCandidates: [], detectedLang: 'vi', lastMessageAt: nowIso, lastDirection: 'in', lastPreview: 'Need 580W quote', needsReply: true, messageCount: 2}], nextCursor: null}});
    }
    if (pathname === `/api/chat/threads/${threadId}/messages`) return route.fulfill({json: {messages: [], hasMore: false}});
    if (pathname === `/api/chat/threads/${threadId}/customer-context`) {
      return route.fulfill({json: {threadId, linkedCustomer: {id: custId, name: '胡志明太阳能源', contact: 'Minh', phone: '+84 901234567', email: 'minh@solar.vn', address: 'Ho Chi Minh City', registration: '', currency: 'USD', language: 'vi', note: '', recentOrders: []}, candidates: [], recentSuggestions: []}});
    }
    if (pathname === `/api/chat/threads/${threadId}/activity` && req.method() === 'POST') return route.fulfill({json: {activityEpoch: 1}});
    if (pathname === '/api/chat/reminders') return route.fulfill({json: {reminders: []}});
    if (pathname === `/api/crm/customers/${custId}/suggestions`) return route.fulfill({json: {customerId: custId, suggestions: [], latestJob: null, documents: []}});
    if (pathname === '/api/chat/suggestions' || pathname === `/api/chat/threads/${threadId}/suggestions`) return route.fulfill({json: {suggestions: []}});
    if (pathname === '/api/kb/assets' || pathname === '/api/kb/snapshot') return route.fulfill({json: {assets: [], items: []}});
    return route.fulfill({status: 200, json: {}});
  });

  await page.goto('https://vela.test/chat?platform=whatsapp');
  await page.locator('.chat-thread-item', {hasText: '胡志明太阳能源'}).click();
  const prefillBar = page.locator('.chat-prefill-bar');
  await prefillBar.waitFor();

  // 1. Error state: shows error alert, does NOT render '前往 Bots 查看' or '打开核对页'
  await prefillBar.getByRole('button', {name: '生成单证'}).click();
  const errFeedback = prefillBar.locator('.chat-prefill-feedback.is-error[role="alert"]');
  await errFeedback.waitFor();
  assert.equal(await errFeedback.getByRole('link', {name: '前往 Bots 查看'}).count(), 0);
  assert.equal(await errFeedback.getByRole('link', {name: '打开核对页'}).count(), 0);

  await page.evaluate(() => {
    window.__prefillNextResult = {ok: true, runId: 'run-prefill-42', deduplicated: false};
  });
  await prefillBar.getByRole('button', {name: '生成单证'}).click();
  await errFeedback.getByText(/单证未生成/).waitFor();
  failed = false;
  await prefillBar.getByRole('button', {name: '生成单证'}).click();
  await prefillBar.getByRole('button', {name: '正在生成单证…'}).waitFor();
  await page.waitForURL(`**/orders/${order.id}/preview`);
  const notice = page.locator('.ai-order-notice');
  await notice.getByText(`已更新已有草稿单 ${order.number}：已修改数量`).waitFor();
  await notice.getByRole('button', {name: '关闭'}).click();
  await notice.waitFor({state: 'hidden'});
  assert.equal(polls, 2);
  polls = 0;
  await page.goto('https://vela.test/bots/prefill/run-prefill-42');
  await page.getByRole('button', {name: '刷新状态'}).waitFor();
  assert.equal(await page.locator('.bot-icon-danger, .prefill-review-badges').count(), 0);
  await page.waitForURL(`**/orders/${order.id}/preview`);
  assert.equal(polls, 2);

  // 3. Web non-desktop info state: keeps '前往 Bots 查看' link
  await page.evaluate(() => localStorage.setItem('test-prefill-web-mode', '1'));
  await page.goto('https://vela.test/chat?platform=whatsapp');
  await page.locator('.chat-thread-item', {hasText: '胡志明太阳能源'}).click();
  await prefillBar.waitFor();
  await prefillBar.getByRole('button', {name: '生成单证'}).click();
  const infoFeedback = prefillBar.locator('.chat-prefill-feedback.is-info[role="status"]');
  await infoFeedback.waitFor();
  const botsLink = infoFeedback.getByRole('link', {name: '前往 Bots 查看'});
  await botsLink.waitFor();
  assert.equal(await botsLink.getAttribute('href'), '/bots');
});

test('PAUL-9 bound Gmail/MCP single & batch send, lookup recovery, analytics reply sync, and right-sidebar prospecting_autopilot', async context => {
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));

  const nowIso = new Date().toISOString();
  const botId = '99999999-9999-4999-8999-999999999991';
  const homeChatId = '99999999-9999-4999-8999-999999999992';
  const mailbox = {senderEmail: 'sales@example.test', mailChannel: 'gmail_mcp', companyId};

  const leadA = {
    id: '99999999-9999-4999-8999-999999999001',
    companyName: 'Hanoi Energy Co.',
    domain: 'hanoienergy.test',
    email: 'buyer@hanoienergy.test',
    country: '越南',
    sourceBatchId: 'batch-p9',
    crmCustomerId: null,
    linkedCrmCustomerId: null,
    linkedCrm: null,
    convertedAt: null,
    dossierUpdatedAt: nowIso,
    status: 'active',
    dnc: false,
    dimensions: {
      company_identity: 'verified',
      product_fit: 'verified',
      direct_import_signal: 'verified',
      contact_channel: 'verified',
    },
    outreachEligibility: {eligible: true, reason: null},
  };
  const leadB = {
    ...leadA,
    id: '99999999-9999-4999-8999-999999999002',
    companyName: 'Danang Solar Co.',
    domain: 'danangsolar.test',
    email: 'trade@danangsolar.test',
  };
  const passedGates = [
    {code: 'dnc', status: 'passed', reason: '未命中禁联名单'},
    {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
    {code: 'unsubscribed_or_refused', status: 'passed', reason: '无退订或拒联记录'},
    {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
    {code: 'dossier_not_eligible', status: 'passed', reason: '背调四维均已核实'},
    {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
    {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
    {code: 'missing_recipient_or_email', status: 'passed', reason: '收件人和邮箱已核对'},
  ];

  let draftA = {
    id: '99999999-9999-4999-8999-999999998001',
    leadId: leadA.id,
    modelSubject: 'Solar panels supply for Hanoi Energy Co.',
    modelBody: 'Hello,\n\nSharing our solar panel catalog for your review.\n\nBest regards',
    editedSubject: 'Solar panels supply for Hanoi Energy Co.',
    editedBody: 'Hello,\n\nSharing our solar panel catalog for your review.\n\nBest regards',
    senderCompanyId: companyId,
    recipientName: 'Mr. Tuan',
    recipientEmail: leadA.email,
    status: 'internal_draft',
    senderEmail: '',
    mailChannel: '',
    providerMessageId: null,
    providerThreadId: null,
    sentAt: null,
    sendError: null,
    pendingSendOpId: null,
    invalidatedReason: null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    lead: leadA,
    gates: passedGates,
  };
  let draftB = {
    ...draftA,
    id: '99999999-9999-4999-8999-999999998002',
    leadId: leadB.id,
    recipientName: 'Ms. Lan',
    recipientEmail: leadB.email,
    lead: leadB,
  };

  let singleSendAttempts = 0;
  let syncedReplies = false;
  let autopilotCalled = 0;

  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), companyId);
  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') {
      return route.fulfill({
        json: {
          bots: [{
            id: botId, name: '外贸开发 Bot', description: '', avatar: 'robot', presetKind: 'crm',
            agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '',
            enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
            createdAt: nowIso, updatedAt: nowIso,
          }],
          chats: [{id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}],
          automations: [],
        },
      });
    }
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/workflows/prospecting_autopilot/run' && req.method() === 'POST') {
      autopilotCalled += 1;
      const body = req.postDataJSON();
      assert.equal(body.productName, '光伏组件');
      assert.equal(body.region, '越南');
      return route.fulfill({
        json: {
          workflowKey: 'prospecting_autopilot',
          opId: body.opId,
          status: 'completed',
          summary: '一键开发客户已完成',
          analyticsUrl: '/prospecting/followups',
          outreachUrl: '/prospecting/outreach',
          stages: {
            research: {status: 'succeeded', reportId: 'r-1', selectedHsCode: '854143', hsCandidateCount: 2},
            find: {status: 'succeeded', batchId: 'b-1', effectiveSource: 'public_web', rawHitCount: 3, newCompanyCount: 2, fallbackReason: null},
            screen: {status: 'succeeded', candidateCount: 2, selectedLeadIds: [leadA.id, leadB.id], skippedDncCount: 0, skippedNoEmailCount: 0},
            draft: {status: 'succeeded', attemptedCount: 2, createdCount: 1, reusedExistingCount: 1, failedCount: 0, draftIds: [draftA.id, draftB.id], failedItems: []},
            send: {status: 'succeeded', attemptedCount: 2, sentCount: 2, failedCount: 0, failedItems: []},
          },
        },
      });
    }
    if (pathname === '/api/prospecting/workspace') {
      return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches: [], mailbox, mailboxError: null}});
    }
    if (pathname === '/api/prospecting/leads') return route.fulfill({json: [leadA, leadB]});
    if (pathname === '/api/prospecting/outreach') return route.fulfill({json: [draftA, draftB]});
    if (pathname === `/api/prospecting/leads/${leadA.id}/outreach`) return route.fulfill({json: draftA});
    if (pathname === `/api/prospecting/leads/${leadB.id}/outreach`) return route.fulfill({json: draftB});
    if (pathname === `/api/prospecting/outreach/${draftA.id}/send` && req.method() === 'POST') {
      const body = req.postDataJSON();
      singleSendAttempts += 1;
      if (singleSendAttempts === 1) {
        draftA = {
          ...draftA,
          status: 'send_failed',
          sendError: '发送结果未确认，请使用原操作编号查询回执',
          pendingSendOpId: body.opId,
          version: draftA.version + 1,
          updatedAt: new Date().toISOString(),
        };
        return route.fulfill({status: 502, json: {error: draftA.sendError}});
      }
      assert.equal(body.lookupOnly, true);
      draftA = {
        ...draftA,
        status: 'sent',
        senderEmail: mailbox.senderEmail,
        mailChannel: mailbox.mailChannel,
        providerMessageId: 'mcp-msg-001',
        providerThreadId: 'mcp-thr-001',
        sentAt: nowIso,
        sendError: null,
        pendingSendOpId: null,
        version: draftA.version + 1,
        updatedAt: new Date().toISOString(),
      };
      return route.fulfill({
        json: {
          draft: draftA,
          log: {id: 'log-a', leadId: leadA.id, draftId: draftA.id, opId: body.opId, eventKind: 'auto_sent', contactEmail: leadA.email, occurredAt: nowIso, createdAt: nowIso, mailChannel: 'gmail_mcp', providerThreadId: 'mcp-thr-001'},
        },
      });
    }
    if (pathname === '/api/prospecting/outreach/batch-send' && req.method() === 'POST') {
      draftB = {
        ...draftB,
        status: 'sent',
        senderEmail: mailbox.senderEmail,
        mailChannel: mailbox.mailChannel,
        providerMessageId: 'mcp-msg-002',
        providerThreadId: 'mcp-thr-002',
        sentAt: nowIso,
        version: draftB.version + 1,
        updatedAt: new Date().toISOString(),
      };
      return route.fulfill({json: {items: [{draftId: draftB.id, ok: true, draft: draftB}]}});
    }
    if (pathname === '/api/prospecting/followups') {
      return route.fulfill({
        json: {
          followups: [],
          logs: [
            {id: 'log-a', leadId: leadA.id, draftId: draftA.id, opId: 'm1', eventKind: 'auto_sent', contactEmail: leadA.email, mailChannel: 'gmail_mcp', providerThreadId: 'mcp-thr-001', occurredAt: nowIso, createdAt: nowIso},
            ...(syncedReplies ? [{id: 'log-r1', leadId: leadA.id, draftId: draftA.id, opId: 's1', eventKind: 'replied', contactEmail: leadA.email, mailChannel: 'gmail_mcp', providerThreadId: 'mcp-thr-001', occurredAt: nowIso, createdAt: nowIso}] : []),
          ],
        },
      });
    }
    if (pathname === '/api/prospecting/analytics') {
      return route.fulfill({
        json: {
          totalLeads: 2,
          draftCount: 2,
          sentCount: 2,
          unbouncedCount: 2,
          repliedCount: syncedReplies ? 1 : 0,
          bouncedCount: 0,
          unsubscribedCount: 0,
          replyRate: syncedReplies ? 0.5 : 0,
          repliedLeads: syncedReplies ? [{leadId: leadA.id, companyName: leadA.companyName, contactEmail: leadA.email, repliedAt: nowIso}] : [],
          bouncedLeads: [],
          recentLogs: [],
        },
      });
    }
    if (pathname === '/api/prospecting/analytics/sync-replies' && req.method() === 'POST') {
      syncedReplies = true;
      return route.fulfill({json: {syncedCount: 1, repliedCount: 1, bouncedCount: 0, skippedCount: 0, logs: []}});
    }
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // 1. Tab 4: bound mailbox pill, single send timeout -> lookup-only receipt recovery -> sent receipt + batch send
  await page.goto('https://vela.test/prospecting/outreach');
  await page.locator('.prospecting-mailbox-pill', {hasText: 'sales@example.test'}).waitFor();
  await page.getByRole('button', {name: '一键发送'}).click();
  await page.locator('[data-pending-send="true"]').waitFor();
  await page.locator('[data-pending-send="true"]').getByRole('button', {name: '核实发送回执'}).click();
  await page.locator('[data-outreach-receipt="true"]').getByText('mcp-msg-001').waitFor();

  await page.getByLabel('选择 Danang Solar Co. 加入批量发送').check();
  await page.getByRole('button', {name: /批量发送 \(1\)/}).click();
  await page.locator('[data-batch-send-summary="true"]').getByText(/成功 1 封/).waitFor();

  // 2. Right-hand Bot sidebar: type 一键开发客户 光伏组件 越南 -> runs workflow & jumps directly to Tab 5
  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor();
  await page.getByLabel('向 Bot 发送消息').fill('一键开发客户 光伏组件 越南');
  await page.getByLabel('向 Bot 发送消息').press('Enter');
  await page.locator('[data-autopilot-status="completed"]').waitFor();
  assert.equal(autopilotCalled, 1);
  await page.locator('.gbot-autopilot-links').getByRole('button', {name: '前往触达分析'}).click();
  await page.waitForURL(/\/prospecting\/followups/);

  // 3. Tab 5: analytics metrics & one-click reply sync updates replied leads table
  await page.locator('[data-analytics-metrics="true"]').waitFor();
  await page.getByRole('button', {name: '同步回信与退信'}).click();
  await page.locator('[data-sync-replies-notice="true"]').getByText(/新增 1 条事件/).waitFor();
  await page.locator(`tr[data-replied-lead-id="${leadA.id}"]`).getByText('Hanoi Energy Co.').waitFor();

  // 4. Zero horizontal overflow at 1440 / 1000 / 390px with Bot sidebar open & closed
  for (const viewport of [{width: 1440, height: 900}, {width: 1000, height: 800}, {width: 390, height: 844}]) {
    await page.setViewportSize(viewport);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${viewport.width}px PAUL-9 view must have 0 horizontal overflow`,
    );
  }
});

test('a failed workspace refresh cannot be reported as a fresh overview; knowledge writes are admin only', async context => {
  const data = qaWorkspace();
  const snapshot = makeBrowserCrmSnapshot([]);
  const page = await browser.newPage();
  context.after(() => page.close());
  page.setDefaultTimeout(10000);
  let role = 'member';
  let offline = false;
  const {DEFAULT_KB_PRICING_CONFIG: pricingConfig, DEFAULT_KB_GUARD_CONFIG: guardConfig} = await import('../../src/kb-types.ts');
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);
  await page.route('**/*', route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    const json = value => route.fulfill({json: value});
    if (pathname === '/api/session') return json({openAccess: false, user: {id: role, role, name: role}});
    if (pathname === '/api/state') return offline ? route.fulfill({status: 503, json: {error: 'offline'}}) : json({revision: 1, data});
    if (pathname === '/api/crm/snapshot') return json(snapshot);
    if (pathname === '/api/kb/workspace') return json({
      company: {pricingConfig, guardConfig}, skill: {}, quotes: [], assets: [],
      entries: [{id: 'rule', kind: 'rule', topic: '', status: 'active', title: '条款', content: '按合同执行', priority: 1}],
    });
    return route.fulfill({status: 404, json: {}});
  });
  await page.goto('https://trade-kit.test/');
  const refresh = page.getByRole('button', {name: '同步刷新'});
  await refresh.waitFor();
  offline = true;
  await refresh.click();
  await page.locator('.toast[data-kind="error"]', {hasText: '未能完整刷新'}).waitFor();
  offline = false;
  await refresh.click();
  await page.locator('.toast[data-kind="info"]', {hasText: '已刷新最新数据'}).waitFor();

  await page.goto('https://trade-kit.test/knowledge');
  const kb = page.locator('.kb-page');
  await kb.getByText('按合同执行').waitFor();
  await kb.getByRole('button', {name: /报价公式与防撞单设置/}).click();
  assert.equal(await kb.getByLabel('参考汇率', {exact: false}).isEditable(), false);
  assert.equal(await kb.getByRole('button', {name: /新增|导入|编辑|删除|废弃|保存/}).count(), 0);
  assert.equal(await kb.getByRole('button', {name: '导出资料'}).isEnabled(), true);
  role = 'admin';
  await page.reload();
  await kb.getByRole('button', {name: '编辑'}).waitFor();
  assert.equal(await kb.getByRole('button', {name: '导入本地文件夹'}).isEnabled(), true);
});

test('customer itinerary planning, overlap warning, meeting minutes, and customer drawer binding stay overflow-free', async context => {
  const data = qaWorkspace();
  const custId = 'cust-itin-1';
  data.customers = [{
    id: custId, name: '胡志明太阳能源', address: 'Ho Chi Minh City', contact: 'Mr. Minh',
    phone: '+84 901234567', registration: '', email: 'minh@solar.vn', note: '', disabled: false,
    version: 1, updated: new Date().toISOString(),
  }];
  const snapshot = makeBrowserCrmSnapshot([{id: custId, name: '胡志明太阳能源', stage: 'S3', tier: 'A'}]);
  const now = new Date();
  const startIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0).toISOString();
  const endIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 11, 30, 0).toISOString();
  const itineraries = [{
    id: '11111111-1111-4111-8111-111111111121',
    workspaceId: 'local',
    customerId: custId,
    customerName: '胡志明太阳能源',
    title: '胡志明展位面谈',
    visitType: 'exhibition',
    status: 'confirmed',
    startAt: startIso,
    endAt: endIso,
    location: 'SECC 展馆 B2',
    owner: '测试员',
    attendees: ['测试员', 'Mr. Minh'],
    objective: '确认 550W 样品报价',
    travelNotes: '',
    minutesCount: 1,
    createdBy: 'qa',
    createdByName: '测试员',
    createdAt: startIso,
    updatedAt: startIso,
  }];
  const minutes = [{
    id: '22222222-2222-4222-8222-222222222221',
    workspaceId: 'local',
    customerId: custId,
    customerName: '胡志明太阳能源',
    itineraryId: itineraries[0].id,
    itineraryTitle: itineraries[0].title,
    title: '展位面谈纪要',
    metAt: startIso,
    location: 'SECC 展馆 B2',
    attendees: ['测试员', 'Mr. Minh'],
    summary: '客户确认 Q3 采购 2 个高柜 550W 双玻组件。',
    customerNeeds: '550W 双玻组件 + 越南清关 CO',
    commercialSignals: '目标价 $0.105/W',
    actionItems: [{id: 'act-1', text: '发送正式 PI', owner: '测试员', dueDate: '2026-12-31', done: false}],
    nextFollowUpAt: '2026-12-31',
    syncedCrmEventId: null,
    createdBy: 'qa',
    createdByName: '测试员',
    createdAt: startIso,
    updatedAt: startIso,
  }];

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), data.companies[0].id);
  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
    if (pathname.endsWith('/timeline')) return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/itineraries' && req.method() === 'GET') {
      return route.fulfill({json: {items: itineraries, owners: ['测试员']}});
    }
    if (pathname === '/api/itineraries/conflicts') {
      return route.fulfill({json: {conflicts: [{id: itineraries[0].id, title: itineraries[0].title, customerId: custId, customerName: '胡志明太阳能源', owner: '测试员', startAt: startIso, endAt: endIso, status: 'confirmed', location: 'SECC 展馆 B2'}]}});
    }
    if (pathname === `/api/itineraries/customer/${custId}`) {
      return route.fulfill({json: {customerId: custId, itineraries, minutes}});
    }
    if (pathname === '/api/meeting-minutes' && req.method() === 'GET') {
      return route.fulfill({json: {items: minutes}});
    }
    if (pathname === `/api/meeting-minutes/${minutes[0].id}/action-items/act-1` && req.method() === 'PATCH') {
      minutes[0] = {...minutes[0], actionItems: [{...minutes[0].actionItems[0], done: true}]};
      return route.fulfill({json: {item: minutes[0]}});
    }
    errors.push(`${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'not found'}});
  });

  await page.goto('https://trade-kit.test/itineraries');
  await page.getByRole('heading', {name: '行程与纪要'}).waitFor();
  await page.getByText('胡志明展位面谈').waitFor();
  // Open new itinerary modal and verify live overlap warning banner
  await page.getByRole('button', {name: '新增行程'}).click();
  await page.getByRole('dialog', {name: '新增行程'}).getByText(/时间重叠提醒/).waitFor();
  await page.getByRole('button', {name: '取消'}).click();
  // Switch to list view
  await page.getByRole('button', {name: '列表'}).click();
  await page.getByRole('table').getByText('胡志明展位面谈').waitFor();
  // Switch to meeting minutes tab and toggle action item
  await page.getByRole('tab', {name: /会议纪要/}).click();
  await page.getByRole('heading', {name: '展位面谈纪要'}).waitFor();
  const checkbox = page.getByRole('checkbox', {name: '发送正式 PI'});
  await checkbox.click();
  await page.locator('.itin-action-list li.is-done').waitFor();
  assert.equal(await checkbox.isChecked(), true);
  // Zero horizontal overflow at 1440px and 390px
  for (const vp of [{width: 1440, height: 900}, {width: 390, height: 844}]) {
    await page.setViewportSize(vp);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0, `overflow at ${vp.width}px`);
  }
  // Verify embedded section inside Customer Detail Drawer
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto(`https://trade-kit.test/customers?customer=${custId}`);
  await page.getByRole('heading', {name: /行程与会议纪要/}).waitFor();
  await page.locator('.crm-drawer').getByText('胡志明展位面谈').waitFor();
  await page.locator('.crm-drawer').getByText('展位面谈纪要').waitFor();
});

test('TradeGuide static docs workbench: sidebar tree, copy script, script-only mode, lightbox, Bot concurrent retreat, 54px rail, 390px mobile, and dark/light modes', async context => {
  const data = qaWorkspace();
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));

  await page.addInitScript(id => {
    localStorage.setItem('trade-kit-current-company', id);
    window.__tgCopied = [];
    window.__tgCopyShouldFail = false;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async text => {
          if (window.__tgCopyShouldFail) throw new Error('clipboard denied');
          window.__tgCopied.push(text);
        },
      },
    });
  }, data.companies[0].id);

  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: '外贸助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // 1. Verify mixed-case /trade-guide/SaLeS canonicalizes cleanly to chat-sop-overview and loads bundled image asset
  await page.goto('https://trade-kit.test/trade-guide/SaLeS');
  await page.waitForURL(/\/trade-guide\/sales\/chat-sop-overview/);
  const sidebar = page.locator('#app-sidebar');
  await sidebar.locator('.sb-nav').waitFor();

  const waitForAllFigureImages = async label => {
    const imgs = page.locator('.tg-figure-img');
    const count = await imgs.count();
    assert.ok(count > 0, `${label}: expected at least 1 rendered figure image`);
    for (let i = 0; i < count; i++) {
      const img = imgs.nth(i);
      await img.scrollIntoViewIfNeeded();
      const loaded = await img.evaluate(async el => {
        if (!el.complete) {
          await new Promise(resolve => {
            el.addEventListener('load', resolve, {once: true});
            el.addEventListener('error', resolve, {once: true});
          });
        }
        return el.complete && el.naturalWidth > 0;
      });
      assert.equal(loaded, true, `${label}: bundled local image #${i + 1} must load via Vite glob`);
    }
    return count;
  };

  await waitForAllFigureImages('外贸销售 · 客户聊天 SOP');

  // 1a. Entering /trade-guide auto-collapses primary sidebar to 54px rail without overwriting SIDEBAR_COLLAPSED_KEY,
  //     and exposes persistent 256px full-tree secondary directory + 900px centered pure-white paper sheet on --bg stage.
  const initialLayout = await page.evaluate(() => {
    const sb = document.querySelector('#app-sidebar');
    const sbRect = sb.getBoundingClientRect();
    const dir = document.querySelector('[data-tg-directory="true"]');
    const dirRect = dir.getBoundingClientRect();
    const main = document.querySelector('.tg-main').getBoundingClientRect();
    const sheet = document.querySelector('[data-tg-page-sheet="true"]');
    const sheetRect = sheet.getBoundingClientRect();
    const roadmap = document.querySelector('[data-tg-roadmap="true"]')?.getBoundingClientRect();
    const scrollEl = document.querySelector('.tg-reader-scroll');
    return {
      sbCollapsed: sb.classList.contains('is-collapsed'),
      sbWidth: Math.round(sbRect.width),
      persistedPref: localStorage.getItem('trade-kit-sidebar-collapsed-v1'),
      dirWidth: Math.round(dirRect.width),
      mainWidth: Math.round(main.width),
      sheetMaxWidth: getComputedStyle(sheet).maxWidth,
      sheetWidth: Math.round(sheetRect.width),
      roadmapInsideSheet: Boolean(roadmap && roadmap.left >= sheetRect.left - 1 && roadmap.right <= sheetRect.right + 1),
      stageBg: getComputedStyle(scrollEl).backgroundColor,
      sheetBg: getComputedStyle(sheet).backgroundColor,
      sheetShadow: getComputedStyle(sheet).boxShadow,
      hasExpandableTradeGuideBtn: Boolean(sb.querySelector('[data-sb-group-trigger="trade-guide"]')),
    };
  });
  assert.equal(initialLayout.sbCollapsed, true, 'entering /trade-guide must auto-collapse main sidebar to 54px rail');
  assert.equal(initialLayout.sbWidth, 54);
  assert.equal(initialLayout.persistedPref, null, 'auto-collapse must not write SIDEBAR_COLLAPSED_KEY');
  assert.equal(initialLayout.dirWidth, 256, 'persistent Feishu directory must be 256px wide');
  assert.equal(initialLayout.sheetMaxWidth, '900px');
  assert.ok(initialLayout.sheetWidth <= 900, `sheet width must not exceed 900px, got ${initialLayout.sheetWidth}`);
  assert.equal(initialLayout.roadmapInsideSheet, true, '8-step roadmap must align 100% inside 900px paper sheet');
  assert.notEqual(initialLayout.stageBg, initialLayout.sheetBg, 'outer --paper-stage backdrop must contrast against --surface white sheet');
  assert.notEqual(initialLayout.sheetShadow, 'none', 'desktop TradeGuide paper sheet must render --paper-shadow');
  assert.equal(initialLayout.hasExpandableTradeGuideBtn, false, '外贸知识库 must be a single direct entry without sub-popover');

  // Verify 256px directory shows all 4 sections + 23 articles and switches across all 4 sections cleanly
  const dir = page.locator('[data-tg-directory="true"]');
  await dir.getByText('23 篇').waitFor();
  for (const secLabel of ['外贸入门', '外贸流程', '外贸营销', '外贸销售']) {
    await dir.getByRole('button', {name: new RegExp(secLabel)}).waitFor();
  }
  for (const groupLabel of ['八步 SOP', '实战专项', '主动开发']) {
    await dir.getByText(groupLabel).first().waitFor();
  }

  // 外贸入门 is expanded by default -> click 外贸常识总览 then 贸易术语 (3 localized images)
  await dir.getByRole('button', {name: /外贸常识总览/}).click();
  await page.waitForURL(/\/trade-guide\/intro\/trade-basics-overview/);
  await page.getByRole('heading', {name: '外贸常识总览', level: 1}).waitFor();

  await dir.getByRole('button', {name: /贸易术语/}).click();
  await page.waitForURL(/\/trade-guide\/intro\/incoterms-guide/);
  await page.getByRole('heading', {name: '贸易术语 EXW / FOB / CIF / DDP', level: 1}).waitFor();
  assert.equal(await waitForAllFigureImages('外贸入门 · 贸易术语'), 3);

  // Leave /trade-guide (to /overview) -> main sidebar auto-restores to 216px expanded; click 外贸知识库 single link -> remembers last read article!
  await sidebar.getByRole('link', {name: '概览'}).click();
  await page.waitForURL(/\/$/);
  await page.waitForFunction(() => Math.round(document.querySelector('#app-sidebar').getBoundingClientRect().width) === 216);
  const restoredOnLeave = await page.evaluate(() => ({
    sbCollapsed: document.querySelector('#app-sidebar').classList.contains('is-collapsed'),
    sbWidth: Math.round(document.querySelector('#app-sidebar').getBoundingClientRect().width),
    navOrder: Array.from(document.querySelectorAll('#app-sidebar .sb-nav .sb-row .sb-row-label')).map(el => el.textContent?.trim()),
  }));
  assert.equal(restoredOnLeave.sbCollapsed, false, 'leaving /trade-guide must auto-restore expanded sidebar');
  assert.equal(restoredOnLeave.sbWidth, 216);
  assert.deepEqual(restoredOnLeave.navOrder, ['概览', '聊天', '获客', '客户', '订单', 'Bots', '资料库', '外贸知识库', '设置']);

  // Expand 资料库 and verify 企业知识库 keeps /knowledge route
  await sidebar.getByRole('button', {name: '资料库'}).click();
  const enterpriseKbLink = sidebar.getByRole('link', {name: '企业知识库'});
  await enterpriseKbLink.waitFor();
  assert.equal(await enterpriseKbLink.getAttribute('href'), '/knowledge');

  // Re-enter 外贸知识库 via single sidebar link -> jumps directly back to remembered incoterms-guide & auto-collapses to 54px!
  await sidebar.getByRole('link', {name: '外贸知识库'}).click();
  await page.waitForURL(/\/trade-guide\/intro\/incoterms-guide/);
  assert.equal(await sidebar.evaluate(el => el.classList.contains('is-collapsed')), true);

  // Expand 外贸流程 and 外贸营销 in-place inside 256px tree and switch articles
  await dir.locator('[data-tg-tree-section="workflow"] .tg-sec-btn').click();
  await dir.getByRole('button', {name: /一单生意的全貌/}).click();
  await page.waitForURL(/\/trade-guide\/workflow\/deal-lifecycle/);
  await page.getByRole('heading', {name: '一单生意的全貌', level: 1}).waitFor();
  assert.equal(await waitForAllFigureImages('外贸流程 · 一单生意的全貌'), 2);

  await dir.locator('[data-tg-tree-section="marketing"] .tg-sec-btn').click();
  await dir.getByRole('button', {name: /目标市场分析与调研框架/}).click();
  await page.waitForURL(/\/trade-guide\/marketing\/market-analysis-and-research/);
  await page.getByRole('heading', {name: '市场分析与调研', level: 1}).waitFor();

  await dir.getByRole('button', {name: /客户聊天 SOP/}).click();
  await page.waitForURL(/\/trade-guide\/sales\/chat-sop-overview/);
  await page.getByRole('heading', {name: '客户聊天 SOP', level: 1}).waitFor();
  await waitForAllFigureImages('外贸销售 · 客户聊天 SOP（切回）');

  // Collapse 256px directory via ‹ button -> topbar 「目录」 button appears -> click 「目录」 restores 256px tree
  assert.equal(await page.locator('[data-tg-dropdown-trigger="docs"]').count(), 0, 'topbar 目录 button stays hidden while desktop 256px tree is open');
  await page.locator('[data-tg-dir-collapse="true"]').click();
  await page.locator('[data-tg-dropdown-trigger="docs"]').waitFor({state: 'visible'});
  assert.equal(await dir.evaluate(el => getComputedStyle(el).display), 'none');
  await page.locator('[data-tg-dropdown-trigger="docs"]').click();
  assert.equal(await page.locator('[data-tg-dropdown-trigger="docs"]').count(), 0);
  assert.equal(Math.round((await dir.boundingBox()).width), 256);

  // Verify cropped whiteboard diagram renders with true landscape aspect (>1.8) instead of 2560x2560 square
  const overviewImgMetrics = await page.locator('.tg-figure-img').first().evaluate(el => ({
    naturalWidth: el.naturalWidth,
    naturalHeight: el.naturalHeight,
    ratio: el.naturalWidth / Math.max(1, el.naturalHeight),
  }));
  assert.ok(overviewImgMetrics.naturalWidth < 2560 && overviewImgMetrics.naturalHeight < 2560, 'whiteboard diagram must be cropped');
  assert.ok(overviewImgMetrics.ratio > 1.8, `expected wide cropped diagram ratio > 1.8, got ${overviewImgMetrics.ratio}`);

  // 2. Verify interactive 8-step roadmap clicks directly to step SOP article and prev/next pager works
  await page.locator('[data-tg-roadmap="true"]').waitFor();
  assert.equal(await page.locator('[data-tg-roadmap-step]').count(), 8);
  await page.locator('[data-tg-roadmap-step="3"]').click();
  await page.waitForURL(/\/trade-guide\/sales\/step-3-verify-sample/);
  await page.getByRole('heading', {name: /第 3 步 核货验真与付费寄样/, level: 1}).waitFor();
  await page.locator('[data-tg-pager="prev"]').click();
  await page.waitForURL(/\/trade-guide\/sales\/step-2-give-first-discovery/);
  await page.locator('[data-tg-pager="next"]').click();
  await page.waitForURL(/\/trade-guide\/sales\/step-3-verify-sample/);

  // Return to overview for script copy, script-only, zoom/pan lightbox, and persistent directory search
  await page.goto('https://trade-kit.test/trade-guide/sales/chat-sop-overview');
  await page.getByRole('heading', {name: '客户聊天 SOP', level: 1}).waitFor();

  const firstCopyBtn = page.locator('[data-tg-copy-script]').first();
  await firstCopyBtn.click();
  await firstCopyBtn.locator('text=已复制').waitFor();
  assert.equal(await firstCopyBtn.evaluate(el => el.classList.contains('is-copied')), true);
  assert.equal(await page.evaluate(() => window.__tgCopied.length), 1);

  await page.evaluate(() => { window.__tgCopyShouldFail = true; });
  const secondCopyBtn = page.locator('[data-tg-copy-script]').nth(1);
  await secondCopyBtn.click();
  await page.locator('.toast[data-kind="error"]').waitFor();
  assert.equal(await secondCopyBtn.evaluate(el => el.classList.contains('is-copied')), false);
  await page.evaluate(() => { window.__tgCopyShouldFail = false; });

  // Script-only mode hides floating progress TOC and roadmap, shows only script cards + return banner
  assert.equal(await page.locator('[data-tg-progress-toc="true"]').count(), 1);
  await page.locator('[data-tg-script-only-toggle="true"]').click();
  await page.locator('[data-tg-script-banner="true"]').waitFor();
  assert.equal(await page.locator('[data-tg-progress-toc="true"]').count(), 0);
  assert.equal(await page.locator('[data-tg-roadmap="true"]').count(), 0);
  assert.equal(await page.locator('.tg-script-card').count(), 8);
  assert.equal(await page.locator('.tg-table-wrap').count(), 0);
  await page.getByRole('button', {name: '返回全文阅读'}).click();
  await page.locator('[data-tg-progress-toc="true"]').waitFor();
  assert.ok((await page.locator('.tg-table-wrap').count()) >= 3);

  // Full-viewport zoom & pan lightbox opens on figure click, zooms 100%/150%/200%, pans on drag, closes on Escape and restores focus
  const lightboxTrigger = page.locator('[data-tg-open-lightbox="true"]').first();
  await lightboxTrigger.click();
  await page.locator('[data-tg-lightbox="true"]').waitFor();
  const lbUnclipped = await page.locator('[data-tg-lb-content="true"]').evaluate(el => ({
    clientWidth: el.clientWidth,
    scrollWidth: el.scrollWidth,
  }));
  assert.equal(lbUnclipped.scrollWidth, lbUnclipped.clientWidth, 'lightbox diagram container must not clip intrinsic image width');
  // R1 Blocker 2 regression: clicking directly on the image inside Lightbox must keep it open; clicking empty backdrop closes it
  await page.locator('[data-tg-lightbox="true"] .tg-lb-img').click();
  assert.equal(await page.locator('[data-tg-lightbox="true"]').count(), 1, 'Clicking Lightbox image must not close it');

  await page.locator('[data-tg-lb-zoom="1.5"]').click();
  assert.equal(await page.locator('[data-tg-lb-pct="true"]').textContent(), '150%');
  await page.locator('[data-tg-lb-zoom="2"]').click();
  assert.equal(await page.locator('[data-tg-lb-pct="true"]').textContent(), '200%');
  const stageBox = await page.locator('[data-tg-lb-stage="true"]').boundingBox();
  assert.ok(stageBox, 'lightbox stage must be visible');
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + stageBox.width / 2 + 80, stageBox.y + stageBox.height / 2 + 40);
  await page.mouse.up();
  const pannedTransform = await page.locator('[data-tg-lb-content="true"]').evaluate(el => el.style.transform);
  assert.match(pannedTransform, /translate3d\(80px,\s*40px,\s*0px\)/);
  await page.keyboard.press('Escape');
  await page.locator('[data-tg-lightbox="true"]').waitFor({state: 'detached'});
  const focusRestoredToFigure = await page.evaluate(
    () => document.activeElement === document.querySelector('[data-tg-open-lightbox="true"]'),
  );
  assert.equal(focusRestoredToFigure, true, 'Closing lightbox with Escape must restore focus to image trigger');

  // Reopen Lightbox and verify clicking pure backdrop area outside the image closes it cleanly
  await lightboxTrigger.click();
  await page.locator('[data-tg-lightbox="true"][data-tg-lb-ready="true"]').waitFor();
  const stageCorner = await page.locator('[data-tg-lb-stage="true"]').boundingBox();
  assert.ok(stageCorner, 'lightbox stage must be visible for backdrop close test');
  await page.mouse.click(stageCorner.x + 8, stageCorner.y + 8);
  await page.locator('[data-tg-lightbox="true"]').waitFor({state: 'detached'});

  // Persistent 256px tree live full-text search: empty state + quick search recovery + clear
  const searchInput = page.getByLabel('搜索外贸知识库');
  await searchInput.fill('不存在的测试检索词');
  await dir.getByText(/未找到包含“不存在的测试检索词”的文档/).waitFor();
  await dir.getByRole('button', {name: '试搜“MOQ”'}).click();
  await dir.locator('.tg-hl', {hasText: /MOQ/i}).first().waitFor();
  await dir.getByRole('button', {name: '清空搜索'}).click();
  await dir.locator('[data-tg-tree-section="sales"]').waitFor();

  // 3. 1440px (and 1920px / 1280px) + 312px Global Bot sidebar concurrent -> 54+256+312=622px leaves 818px main pane with 0 overflow
  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor();
  const concurrent1440 = await page.evaluate(() => ({
    sbW: Math.round(document.querySelector('#app-sidebar').getBoundingClientRect().width),
    dirW: Math.round(document.querySelector('[data-tg-directory="true"]').getBoundingClientRect().width),
    mainW: Math.round(document.querySelector('.tg-main').getBoundingClientRect().width),
    botW: Math.round(document.querySelector('.global-bot-sidebar').getBoundingClientRect().width),
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    readerOverflowX: Math.max(
      0,
      (document.querySelector('.tg-reader-scroll')?.scrollWidth ?? 0) -
        (document.querySelector('.tg-reader-scroll')?.clientWidth ?? 0),
    ),
  }));
  assert.equal(concurrent1440.sbW, 54);
  assert.equal(concurrent1440.dirW, 256);
  assert.equal(concurrent1440.botW, 312);
  assert.equal(concurrent1440.mainW, 818);
  assert.equal(concurrent1440.overflowX, 0);
  assert.equal(concurrent1440.readerOverflowX, 0);

  await page.locator('[data-tg-dropdown-trigger="toc"]').click();
  await page.getByRole('dialog', {name: '本页大纲'}).waitFor();
  const headingNumbers = page.locator('.tg-prose .tg-heading-num');
  const tocNumbers = page.getByRole('dialog', {name: '本页大纲'}).locator('.tg-heading-num');
  await tocNumbers.first().waitFor({state: 'visible'});
  assert.equal(await headingNumbers.first().innerText(), '1');
  assert.deepEqual(await tocNumbers.allTextContents(), await headingNumbers.allTextContents());
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', {name: '本页大纲'}).waitFor({state: 'detached'});
  for (const vp of [{width: 1920, height: 1080}, {width: 1440, height: 900}, {width: 1280, height: 800}]) {
    await page.setViewportSize(vp);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `${vp.width}px TradeGuide + 312px Bot sidebar must have 0 horizontal overflow`,
    );
  }
  await page.setViewportSize({width: 1440, height: 900});
  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});

  // 4. Manual collapsed preference preserved: manually collapse outside trade-guide -> enter -> leave -> stays collapsed
  await sidebar.getByRole('link', {name: '概览'}).click();
  await page.waitForURL(/\/$/);
  await sidebar.getByRole('button', {name: '收起侧边栏'}).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('trade-kit-sidebar-collapsed-v1')), '1');
  await sidebar.getByRole('link', {name: '外贸知识库'}).click();
  await page.waitForURL(/\/trade-guide\/sales\/chat-sop-overview/);
  assert.equal(await sidebar.evaluate(el => el.classList.contains('is-collapsed')), true);
  await sidebar.getByRole('link', {name: '概览'}).click();
  await page.waitForURL(/\/$/);
  assert.equal(await sidebar.evaluate(el => el.classList.contains('is-collapsed')), true, 'manually collapsed preference must stay collapsed after leaving /trade-guide');
  await sidebar.getByRole('button', {name: '展开侧边栏'}).click();

  // Return to sales doc for dark/light & mobile geometry verification
  await page.goto('https://trade-kit.test/trade-guide/sales/chat-sop-overview');
  await page.getByRole('heading', {name: '客户聊天 SOP', level: 1}).waitFor();

  // 5. Dark & Light mode check (verify real theme token & root color-scheme flip + gray stage vs paper sheet contrast)
  const themeMetrics = {};
  for (const scheme of ['dark', 'light']) {
    await page.emulateMedia({colorScheme: scheme});
    const metrics = await page.evaluate(() => ({
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      readerOverflowX: Math.max(
        0,
        (document.querySelector('.tg-reader-scroll')?.scrollWidth ?? 0) -
          (document.querySelector('.tg-reader-scroll')?.clientWidth ?? 0),
      ),
      rootColorScheme: getComputedStyle(document.documentElement).colorScheme,
      stageBg: getComputedStyle(document.querySelector('.tg-reader-scroll')).backgroundColor,
      sheetBg: getComputedStyle(document.querySelector('[data-tg-page-sheet="true"]')).backgroundColor,
      inkColor: getComputedStyle(document.querySelector('.tg-art-head h1')).color,
    }));
    assert.equal(metrics.overflowX, 0, `${scheme} mode must have 0 document overflow`);
    assert.equal(metrics.readerOverflowX, 0, `${scheme} mode reader must have 0 horizontal overflow`);
    assert.equal(metrics.rootColorScheme, scheme, `root color-scheme must switch to ${scheme}`);
    assert.notEqual(metrics.stageBg, metrics.sheetBg, `${scheme} mode gray stage must contrast against sheet`);
    assert.notEqual(metrics.sheetBg, metrics.inkColor, `${scheme} mode text must contrast against sheet`);
    themeMetrics[scheme] = metrics;
  }
  assert.notEqual(themeMetrics.dark.sheetBg, themeMetrics.light.sheetBg, 'dark and light sheet backgrounds must differ');
  assert.notEqual(themeMetrics.dark.inkColor, themeMetrics.light.inkColor, 'dark and light ink colors must differ');

  // 6. Narrow (<=1024px) & 390px mobile viewport: directory downgrades to slide-out drawer, sheet goes full-width white, 0 overflow
  await page.setViewportSize({width: 390, height: 844});
  const docsTrigger = page.locator('[data-tg-dropdown-trigger="docs"]');
  await docsTrigger.waitFor();
  const mobileSheet = await page.evaluate(() => {
    const scrollStyle = getComputedStyle(document.querySelector('.tg-reader-scroll'));
    const sheetStyle = getComputedStyle(document.querySelector('[data-tg-page-sheet="true"]'));
    return {
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      borderRadius: sheetStyle.borderRadius,
      boxShadow: sheetStyle.boxShadow,
      scrollPaddingLeft: scrollStyle.paddingLeft,
    };
  });
  assert.equal(mobileSheet.overflowX, 0, '390px mobile TradeGuide must have 0 horizontal overflow');
  assert.equal(mobileSheet.borderRadius, '0px', '390px mobile sheet must drop rounded corners');
  assert.equal(mobileSheet.boxShadow, 'none', '390px mobile sheet must drop paper shadow');
  assert.equal(mobileSheet.scrollPaddingLeft, '0px', '390px mobile reader must drop outer gray padding');
  await docsTrigger.click();
  await page.locator('#tg-directory-drawer.is-open').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#tg-directory-drawer.is-open').waitFor({state: 'detached'});
  assert.equal(await docsTrigger.getAttribute('aria-expanded'), 'false');

  // R1 Blocker 1 regression: at 390px mobile (fitScale < 0.4 for 2288px diagram), zoom-out button & wheel-down must never jump up to 40%
  await page.locator('[data-tg-open-lightbox="true"]').first().click();
  await page.locator('[data-tg-lightbox="true"]').waitFor();
  const parseLbPct = async () => Number.parseInt((await page.locator('[data-tg-lb-pct="true"]').textContent()) ?? '0', 10);
  const mobileFitPct = await parseLbPct();
  assert.ok(mobileFitPct > 0 && mobileFitPct < 40, `Expected 390px fitScale < 40%, got ${mobileFitPct}%`);
  await page.locator('[data-tg-lb-zoom="out"]').click();
  const afterZoomOutBtnPct = await parseLbPct();
  assert.ok(
    afterZoomOutBtnPct <= mobileFitPct,
    `Zoom-out button at fitScale must not zoom in: ${afterZoomOutBtnPct}% > ${mobileFitPct}%`,
  );
  const mobileStageBox = await page.locator('[data-tg-lb-stage="true"]').boundingBox();
  assert.ok(mobileStageBox, 'mobile lightbox stage must be visible');
  await page.mouse.move(mobileStageBox.x + mobileStageBox.width / 2, mobileStageBox.y + mobileStageBox.height / 2);
  await page.mouse.wheel(0, 120);
  const afterWheelDownPct = await parseLbPct();
  assert.ok(
    afterWheelDownPct <= mobileFitPct,
    `Wheel-down at fitScale must not zoom in: ${afterWheelDownPct}% > ${mobileFitPct}%`,
  );
  await page.keyboard.press('Escape');
  await page.locator('[data-tg-lightbox="true"]').waitFor({state: 'detached'});
});

test('PAUL-17 Group B1: Orbit brand logos (#2), Feishu-style CRM Kanban (#4) & Chat right-panel semantic pastel tags (#7) across light/dark and 1440/1280(+Bot)/390px', async context => {
  const data = qaWorkspace();
  const rawCustomers = [
    {
      id: 'c1',
      name: 'Mekong Sun Energy',
      stage: 'S4',
      status: 'open',
      tier: 'A',
      owner: '陈经理',
      cityPort: 'Cat Lai',
      mustReply: true,
      dueFollowup: false,
      silentDays: 1,
      tags: ['volume:large', 'channel:meta', 'role:distributor', 'channel:zalo'],
    },
    {
      id: 'c2',
      name: 'An Phu Grid JSC',
      stage: 'S3',
      status: 'open',
      tier: 'B',
      owner: 'Lin Wei',
      cityPort: 'Hai Phong',
      mustReply: false,
      dueFollowup: true,
      silentDays: 3,
      tags: ['channel:zalo', 'interest:customization'],
    },
    {
      id: 'c3',
      name: 'Pacific Roof Solar',
      stage: 'S5',
      status: 'won',
      tier: 'C',
      owner: 'Lin Wei',
      cityPort: 'Ho Chi Minh',
      mustReply: false,
      dueFollowup: false,
      silentDays: 0,
      tags: ['channel:whatsapp', 'interest:sample'],
    },
  ];
  data.customers = rawCustomers.map(c => ({
    id: c.id,
    name: c.name,
    address: '',
    contact: 'Nguyen Minh',
    phone: '+84 901234567',
    registration: '',
    email: '',
    note: '',
    disabled: false,
    version: 1,
    updated: '2026-12-30T00:00:00Z',
  }));
  const snapshot = makeBrowserCrmSnapshot(rawCustomers);
  snapshot.profiles[0].needs = '2×40HQ 580W N 型双玻组件，CIF 凯莱港。';

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(companyId => {
    localStorage.setItem('trade-kit-current-company', companyId);
    localStorage.setItem(
      'trade_kit_chat_orbit_rail_v1',
      JSON.stringify({compact: true, unreadOnly: false, slotOrder: [], aliases: {'whatsapp:slot-3': 'IH'}}),
    );
    const liveViews = [
      {platform: 'whatsapp', slot: 'primary', waState: 'ready', warm: true, active: true, accountName: 'WA 越南主号', unreadCount: 4},
      {platform: 'whatsapp', slot: 'slot-2', waState: 'ready', warm: true, active: false, accountName: 'WA 售后号', unreadCount: 0},
      {platform: 'whatsapp', slot: 'slot-3', waState: 'qr', warm: true, active: false, accountName: 'WA 印尼大客', unreadCount: 1},
      {platform: 'zalo', slot: 'primary', waState: 'ready', warm: true, active: false, accountName: 'Zalo 业务号', unreadCount: 2},
      {platform: 'meta', slot: 'primary', waState: 'ready', warm: true, active: false, accountName: 'Meta 询盘主页', unreadCount: 1},
    ];
    let current = {
      platform: 'whatsapp',
      slot: 'primary',
      slots: ['primary', 'slot-2', 'slot-3'],
      slotsByPlatform: {
        whatsapp: ['primary', 'slot-2', 'slot-3'],
        zalo: ['primary'],
        meta: ['primary'],
      },
      waState: 'ready',
      waJid: '84901234567@s.whatsapp.net',
      accountName: 'WA 越南主号',
      accountStatus: 'active',
      pendingQueue: 0,
      pendingMedia: 0,
      unreadCount: 4,
      lastSyncAt: '2026-12-30T08:00:00Z',
      lastError: '',
      liveViews,
    };
    window.tradeKitDesktop = {
      setWhatsAppLayout: async () => {},
      getStatus: async () => current,
      refreshSync: async () => current,
      switchPlatform: async platform => {
        const platSlots = current.slotsByPlatform[platform] || ['primary'];
        current = {...current, platform, slot: platSlots[0], slots: platSlots};
        return current;
      },
      switchSlot: async (slot, platform) => {
        const nextPlat = platform || current.platform;
        const platSlots = current.slotsByPlatform[nextPlat] || ['primary'];
        current = {...current, platform: nextPlat, slot, slots: platSlots};
        return current;
      },
      addSlot: async () => current,
      fillComposer: async () => ({ok: true}),
      setAutoTranslate: async () => {},
      onStatus: () => () => {},
      onActiveChat: () => () => {},
    };
  }, data.companies[0].id);

  await page.route('**/*', route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
    if (pathname === '/api/crm/customers/c1/timeline') return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname === '/api/crm/customers/c1/suggestions') return route.fulfill({json: {customerId: 'c1', suggestions: [], latestJob: null, documents: []}});
    if (pathname === '/api/members') return route.fulfill({json: {members: [{id: 'qa', name: '测试员', role: 'admin', createdAt: '2026-10-01T00:00:00Z'}]}});
    if (pathname === '/api/translation-status') return route.fulfill({json: {available: true, budget: null}});
    if (pathname === '/api/translation-config') return route.fulfill({json: {configured: false, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-flash'}});
    const linkedThread = {
      id: 'th-c1',
      waAccountId: 'acc-wa',
      accountWaJid: '84901234567@s.whatsapp.net',
      accountLabel: 'WA 越南主号',
      memberId: 'qa',
      memberName: '测试员',
      platform: 'whatsapp',
      peerJid: '84909998888@s.whatsapp.net',
      peerPhone: '+84 909 998 888',
      peerName: 'Nguyen Minh',
      isGroup: false,
      customerId: 'c1',
      customer: {id: 'c1', name: 'Mekong Sun Energy', contact: 'Nguyen Minh', phone: '+84 901234567'},
      customerCandidates: [],
      detectedLang: 'en',
      lastMsgAt: '2026-12-30T08:00:00Z',
      lastDirection: 'in',
      lastPreview: 'Can you hold $0.118/W?',
      needsReply: true,
      messageCount: 1,
    };
    if (pathname === '/api/chat/accounts') {
      return route.fulfill({json: {accounts: [{
        id: 'acc-wa',
        memberId: 'qa',
        memberName: '测试员',
        platform: 'whatsapp',
        waJid: '84901234567@s.whatsapp.net',
        displayPhone: '+84 901 234 567',
        label: 'WA 越南主号',
        status: 'active',
        lastSyncAt: '2026-12-30T08:00:00Z',
        createdAt: '2026-12-01T00:00:00Z',
      }]}});
    }
    if (pathname === '/api/chat/threads') {
      return route.fulfill({json: {threads: [linkedThread], hasMore: false}});
    }
    if (pathname === '/api/chat/threads/th-c1/messages') {
      return route.fulfill({json: {thread: linkedThread, messages: [], hasMore: false}});
    }
    if (pathname === '/api/chat/threads/th-c1/customer-context') {
      return route.fulfill({json: {
        threadId: 'th-c1',
        linkedCustomer: {
          id: 'c1',
          name: 'Mekong Sun Energy',
          contact: 'Nguyen Minh',
          phone: '+84 901234567',
          address: '',
          email: '',
          language: 'en',
          currency: 'USD',
          note: '',
          recentOrders: [],
        },
        candidates: [],
        recentSuggestions: [],
      }});
    }
    return route.fulfill({status: 200, json: {}});
  });

  // 1. #4 Feishu-style CRM Kanban (Light & Dark + tag tone capture for parity with Chat)
  await page.goto('https://trade-kit.test/customers?view=kanban');
  await page.locator('.crm-kcard').getByText('Mekong Sun Energy').waitFor();

  const kanbanStylesByTheme = {};
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({colorScheme: scheme});
    const metrics = await page.evaluate(() => {
      const board = document.querySelector('.crm-kanban');
      const cols = [...document.querySelectorAll('.crm-kanban-col')];
      const card = [...document.querySelectorAll('.crm-kcard')].find(el => el.textContent?.includes('Mekong Sun Energy'));
      const cardList = card?.closest('.crm-kanban-list');
      const tagMap = {};
      for (const pill of card?.querySelectorAll('.crm-pill-sm[data-tone]') ?? []) {
        const label = pill.textContent?.trim() ?? '';
        const cs = getComputedStyle(pill);
        tagMap[label] = {
          tone: pill.getAttribute('data-tone'),
          bg: cs.backgroundColor,
          color: cs.color,
        };
      }
      return {
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        boardGap: getComputedStyle(board).columnGap,
        listGap: getComputedStyle(cardList).rowGap,
        colCount: cols.length,
        colTracks: cols.map(c => [...c.classList].find(cls => cls.startsWith('is-track-'))),
        s3Bg: getComputedStyle(cols[2]).backgroundColor,
        cardBg: getComputedStyle(card).backgroundColor,
        cardRadius: getComputedStyle(card).borderRadius,
        tagMap,
      };
    });
    assert.equal(metrics.overflowX, 0, `${scheme} Kanban must have 0 horizontal overflow`);
    assert.equal(metrics.boardGap, '12px');
    assert.equal(metrics.listGap, '8px');
    assert.equal(metrics.colCount, 6);
    assert.deepEqual(metrics.colTracks, [
      'is-track-sky', 'is-track-indigo', 'is-track-violet', 'is-track-orange', 'is-track-rose', 'is-track-emerald',
    ]);
    assert.notEqual(metrics.cardBg, metrics.s3Bg, `${scheme} white/surface card must stand out against tinted track`);
    assert.equal(metrics.tagMap['大单']?.tone, 'orange');
    assert.equal(metrics.tagMap['Meta']?.tone, 'sky');
    assert.equal(metrics.tagMap['经销商']?.tone, 'indigo');
    assert.notEqual(metrics.tagMap['大单']?.bg, 'rgba(0, 0, 0, 0)');
    kanbanStylesByTheme[scheme] = metrics.tagMap;
  }
  assert.notEqual(kanbanStylesByTheme.light['大单'].bg, kanbanStylesByTheme.dark['大单'].bg, 'pastel pills must adapt between light and dark');

  // Keyboard focus on card footer reveals quick actions; clicking card opens detail drawer
  await page.emulateMedia({colorScheme: 'light'});
  const firstCard = page.locator('.crm-kcard', {hasText: 'Mekong Sun Energy'});
  const stageSelect = firstCard.getByLabel('修改 Mekong Sun Energy 商机阶段');
  await stageSelect.focus();
  const actionsOpacity = await firstCard.locator('.crm-kcard-actions').evaluate(el => getComputedStyle(el).opacity);
  assert.equal(actionsOpacity, '1', 'focus-within must reveal decluttered footer quick actions');
  await firstCard.locator('.crm-kcard-name-btn').click();
  await page.locator('.crm-drawer').waitFor();
  await page.locator('.crm-drawer').getByRole('button', {name: '关闭客户详情'}).click();
  await page.locator('.crm-drawer').waitFor({state: 'detached'});

  // Kanban 1280px + 312px Global Bot sidebar & 390px mobile zero overflow
  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor();
  for (const vp of [{width: 1440, height: 900}, {width: 1280, height: 800}, {width: 390, height: 844}]) {
    await page.setViewportSize(vp);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `Kanban ${vp.width}px (+312px Bot) must have 0 horizontal overflow`,
    );
  }
  await page.setViewportSize({width: 1440, height: 900});
  await page.keyboard.press('Control+.');
  await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});

  // 2. #2 Orbit Platform Brand Logos (Live mode) + #7 Chat Right-Panel Semantic Pastel Tags (Archive mode)
  await page.goto('https://trade-kit.test/chat?platform=whatsapp');
  await page.locator('.chat-left-rail.is-orbit').waitFor();

  const orbitCheck = await page.evaluate(() => {
    const rail = document.querySelector('.chat-left-rail.is-orbit');
    const buttons = [...rail.querySelectorAll('.chat-slot-item')];
    const items = buttons.map(btn => {
      const box = btn.querySelector('.chat-orbit-logo-box');
      const svg = box?.querySelector('svg[data-brand-logo]');
      const unread = box?.querySelector('.chat-orbit-unread-badge');
      const dot = box?.querySelector('.chat-slot-dot');
      const alias = box?.querySelector('.chat-orbit-alias-badge');
      const rect = el => (el ? el.getBoundingClientRect() : null);
      const overlaps = (a, b) => Boolean(a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top);
      const uR = rect(unread), dR = rect(dot), aR = rect(alias);
      return {
        brand: svg?.getAttribute('data-brand-logo') ?? '',
        svgFill: svg?.querySelector('path,rect')?.getAttribute('fill') ?? '',
        unread: unread?.textContent?.trim() ?? '',
        alias: alias?.textContent?.trim() ?? '',
        boxText: box?.textContent?.trim() ?? '',
        cornerOverlap: overlaps(uR, dR) || overlaps(uR, aR) || overlaps(dR, aR),
      };
    });
    return {
      compactWidth: Math.round(rail.getBoundingClientRect().width),
      items,
    };
  });
  assert.equal(orbitCheck.compactWidth, 64, 'compact Orbit rail must be 64px at 1440px');
  assert.equal(orbitCheck.items.length, 5);
  assert.deepEqual(
    orbitCheck.items.map(i => [i.brand, i.svgFill, i.alias]),
    [
      ['whatsapp', '#25D366', '1'],
      ['whatsapp', '#25D366', '2'],
      ['whatsapp', '#25D366', 'IH'],
      ['zalo', '#0068FF', ''],
      ['meta', '#0081FB', ''],
    ],
  );
  for (const item of orbitCheck.items) {
    assert.equal(item.boxText.includes('主'), false, 'Orbit logo box must never render default 主');
    assert.equal(item.cornerOverlap, false, `Orbit corner badges must never overlap for ${item.brand}`);
  }

  // Expand Orbit rail (64px -> 208px) & test unread-only + next-unread + 1280px overlay retreat
  await page.getByRole('button', {name: '展开账号轨'}).click();
  assert.equal(
    await page.locator('.chat-left-rail.is-orbit').evaluate(el => Math.round(el.getBoundingClientRect().width)),
    208,
  );
  await page.getByRole('button', {name: '只看未读'}).click();
  assert.equal(await page.locator('.chat-left-rail.is-orbit .chat-slot-item').count(), 4);
  await page.getByRole('button', {name: '只看未读'}).click();
  await page.getByRole('button', {name: '下一个未读'}).click();
  await page.setViewportSize({width: 1280, height: 800});
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    0,
    '1280px expanded Orbit overlay must have 0 horizontal overflow',
  );
  await page.setViewportSize({width: 1440, height: 900});

  // Switch back to WhatsApp slot, wait for platform switch to settle, then enter archive mode to inspect #7 Chat Right Panel customer tags and verify 100% parity with CRM Kanban!
  await page.locator('.chat-left-rail.is-orbit .chat-slot-item').first().click();
  await page.waitForURL(/platform=whatsapp/);
  await page.getByRole('tab', {name: '云端留存'}).click();
  const rightPanel = page.locator('.chat-right-panel');
  await rightPanel.getByRole('link', {name: 'Mekong Sun Energy'}).waitFor();
  await rightPanel.locator('.chat-crm-tag-pill').first().waitFor();

  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({colorScheme: scheme});
    const chatTagMap = await rightPanel.evaluate(el => {
      const map = {};
      for (const pill of el.querySelectorAll('.chat-crm-tag-pill')) {
        const cs = getComputedStyle(pill);
        map[pill.textContent?.trim() ?? ''] = {
          tone: pill.getAttribute('data-tone'),
          bg: cs.backgroundColor,
          color: cs.color,
        };
      }
      return {
        map,
        mustReplyBg: getComputedStyle(el.querySelector('.chat-crm-must-reply')).backgroundColor,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    assert.equal(chatTagMap.overflowX, 0, `${scheme} Chat workbench must have 0 horizontal overflow`);
    for (const label of ['大单', 'Meta', '经销商']) {
      assert.deepEqual(
        chatTagMap.map[label],
        kanbanStylesByTheme[scheme][label],
        `${scheme} tag "${label}" must render identically across CRM Kanban and Chat Right Panel`,
      );
    }
    assert.notEqual(chatTagMap.mustReplyBg, 'rgba(0, 0, 0, 0)');
  }

  // Chat 1280px + 390px zero horizontal overflow
  await page.emulateMedia({colorScheme: 'light'});
  for (const vp of [{width: 1280, height: 800}, {width: 390, height: 844}]) {
    await page.setViewportSize(vp);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      0,
      `Chat ${vp.width}px must have 0 horizontal overflow`,
    );
  }
});

test('Library subpages (/library, /glossary, /knowledge) share --paper-stage backdrop, centered --paper-shadow sheet, Bot concurrency, and 390px flat mobile', async context => {
  const data = qaWorkspace();
  data.productLibrary = [
    {
      id: 'prod-1',
      name: '550W 双玻光伏组件',
      model: 'DM-550M10',
      unit: '片',
      price: '88',
      images: [],
      params: [{id: 'p1', name: '功率', value: '550W'}],
      version: 1,
      updated: '2026-12-30T00:00:00Z',
    },
  ];
  data.glossary = [
    {
      id: 'g-1',
      source: '装柜清单',
      language: 'en',
      text: 'Packing List',
      scope: 'term',
      origin: 'manual',
      updated: '2026-12-30T00:00:00Z',
      history: [],
    },
  ];
  const {DEFAULT_KB_PRICING_CONFIG: pricingConfig, DEFAULT_KB_GUARD_CONFIG: guardConfig} = await import('../../src/kb-types.ts');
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
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: '资料助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/kb/workspace') return route.fulfill({json: {
      company: {pricingConfig, guardConfig},
      skill: {},
      quotes: [],
      assets: [],
      entries: [{id: 'r1', kind: 'rule', topic: '', status: 'active', title: '报价有效期', content: '报价默认 7 天有效', priority: 1}],
    }});
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  const targets = [
    {path: '/library', selector: '.library-page', innerSelector: '.library-form', waitText: '550W 双玻光伏组件', maxW: 1120},
    {path: '/glossary', selector: '.glossary-page', innerSelector: '.glossary-panel', waitText: 'Packing List', maxW: 1080},
    {path: '/knowledge', selector: '.kb-page', innerSelector: '.kb-surface', waitText: '报价默认 7 天有效', maxW: 1120},
  ];

  for (const target of targets) {
    await page.setViewportSize({width: 1440, height: 900});
    await page.emulateMedia({colorScheme: 'light'});
    await page.goto(`https://trade-kit.test${target.path}`);
    await page.locator(target.selector).getByText(target.waitText).first().waitFor();

    // 1. Desktop 1440px light & dark: --paper-stage backdrop + centered paper sheet with --paper-shadow & zero nested box border
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({colorScheme: scheme});
      const metrics = await page.evaluate(({sel, innerSel}) => {
        const mainEl = document.querySelector('.main-shell');
        const mainRect = mainEl.getBoundingClientRect();
        const sheetEl = document.querySelector(sel);
        const sheetRect = sheetEl.getBoundingClientRect();
        const sheetStyle = getComputedStyle(sheetEl);
        const innerEl = document.querySelector(innerSel);
        const innerStyle = innerEl ? getComputedStyle(innerEl) : null;
        return {
          stageBg: getComputedStyle(mainEl).backgroundColor,
          sheetBg: sheetStyle.backgroundColor,
          sheetShadow: sheetStyle.boxShadow,
          sheetRadius: sheetStyle.borderRadius,
          sheetWidth: Math.round(sheetRect.width),
          leftGap: Math.round(sheetRect.left - mainRect.left),
          rightGap: Math.round(mainRect.right - sheetRect.right),
          innerPresent: Boolean(innerEl),
          innerBorderTop: innerStyle ? innerStyle.borderTopWidth : null,
          innerShadow: innerStyle ? innerStyle.boxShadow : null,
          overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      }, {sel: target.selector, innerSel: target.innerSelector});
      assert.notEqual(metrics.stageBg, metrics.sheetBg, `${target.path} (${scheme}): --paper-stage must contrast with --surface sheet`);
      assert.notEqual(metrics.sheetShadow, 'none', `${target.path} (${scheme}): sheet must render --paper-shadow`);
      assert.equal(metrics.sheetRadius, '10px', `${target.path} (${scheme}): sheet radius must be 10px`);
      assert.ok(metrics.sheetWidth <= target.maxW, `${target.path} (${scheme}): sheet width ${metrics.sheetWidth} > ${target.maxW}`);
      assert.ok(
        Math.abs(metrics.leftGap - metrics.rightGap) <= 2,
        `${target.path} (${scheme}): sheet must be centered (left=${metrics.leftGap}, right=${metrics.rightGap})`,
      );
      assert.equal(metrics.innerPresent, true, `${target.path} (${scheme}): inner container ${target.innerSelector} must exist`);
      assert.equal(metrics.innerBorderTop, '0px', `${target.path} (${scheme}): inner container must not draw nested card border`);
      assert.equal(metrics.innerShadow, 'none', `${target.path} (${scheme}): inner container must not draw nested shadow`);
      assert.equal(metrics.overflowX, 0, `${target.path} (${scheme}): must have 0 horizontal overflow`);
    }

    // 2. 1440px & 1280px with 312px Global Bot sidebar open: centered yield & 0 overflow
    await page.emulateMedia({colorScheme: 'light'});
    await page.keyboard.press('Control+.');
    await page.locator('.global-bot-sidebar').waitFor();
    for (const vp of [{width: 1440, height: 900}, {width: 1280, height: 800}]) {
      await page.setViewportSize(vp);
      const withBot = await page.evaluate(sel => {
        const mainRect = document.querySelector('.main-shell').getBoundingClientRect();
        const sheetRect = document.querySelector(sel).getBoundingClientRect();
        return {
          leftGap: Math.round(sheetRect.left - mainRect.left),
          rightGap: Math.round(mainRect.right - sheetRect.right),
          overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      }, target.selector);
      assert.ok(
        Math.abs(withBot.leftGap - withBot.rightGap) <= 2,
        `${target.path} ${vp.width}px+Bot must remain centered (${JSON.stringify(withBot)})`,
      );
      assert.equal(withBot.overflowX, 0, `${target.path} ${vp.width}px+Bot must have 0 overflow`);
    }
    await page.keyboard.press('Control+.');
    await page.locator('.global-bot-sidebar').waitFor({state: 'detached'});

    // 3. 390px mobile: full-width --surface, 0 shadow, 0 radius, 0 overflow
    await page.setViewportSize({width: 390, height: 844});
    const mobile = await page.evaluate(sel => {
      const mainStyle = getComputedStyle(document.querySelector('.main-shell'));
      const sheetStyle = getComputedStyle(document.querySelector(sel));
      return {
        stageBg: mainStyle.backgroundColor,
        sheetBg: sheetStyle.backgroundColor,
        sheetShadow: sheetStyle.boxShadow,
        sheetRadius: sheetStyle.borderRadius,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    }, target.selector);
    assert.equal(mobile.stageBg, mobile.sheetBg, `${target.path} 390px mobile must drop --paper-stage backdrop`);
    assert.equal(mobile.sheetShadow, 'none', `${target.path} 390px mobile must drop paper shadow`);
    assert.equal(mobile.sheetRadius, '0px', `${target.path} 390px mobile must drop rounded corners`);
    assert.equal(mobile.overflowX, 0, `${target.path} 390px mobile must have 0 overflow`);
  }
});

test('Scheme 3 unified Chat Bot: single composer, streaming vela-reply-cards mask, non-interrupting thread switch, B1 deck fill/usage/more, revision quote & jump-back, 260/312/440/520px & IME safety', async context => {
  const botId = '11111111-1111-4111-8111-111111111131';
  const homeChatId = '22222222-2222-4222-8222-222222222231';
  const chatAId = '22222222-2222-4222-8222-222222222232';
  const chatBId = '22222222-2222-4222-8222-222222222233';
  const accId = '33333333-3333-4333-8333-333333333331';
  const threadAId = '44444444-4444-4444-8444-444444444431';
  const threadBId = '44444444-4444-4444-8444-444444444432';
  const longForeign =
    'Roughly how many units do you have in mind for the first SAMPLE-SOLAR-550W-2026-CUSTOM-XL batch?';

  const data = qaWorkspace();
  data.customers = [
    {
      id: 'cust-s3-a',
      name: 'Alpha Solar VN',
      address: 'Ho Chi Minh',
      contact: 'Minh',
      phone: '+84 90 111 2222',
      registration: '',
      email: 'minh@alpha.vn',
      note: '',
      language: 'en',
      currency: 'USD',
      disabled: false,
      version: 1,
      updated: '2026-12-31T06:00:00Z',
    },
    {
      id: 'cust-s3-b',
      name: 'Beta Grid PH',
      address: 'Manila',
      contact: 'Lan',
      phone: '+63 917 222 3333',
      registration: '',
      email: 'lan@beta.ph',
      note: '',
      language: 'en',
      currency: 'USD',
      disabled: false,
      version: 1,
      updated: '2026-12-31T06:00:00Z',
    },
  ];
  const snapshot = makeBrowserCrmSnapshot([
    {id: 'cust-s3-a', name: 'Alpha Solar VN', stage: 'S2', status: 'open', tier: 'A', owner: '测试员', mustReply: true, tags: []},
    {id: 'cust-s3-b', name: 'Beta Grid PH', stage: 'S1', status: 'open', tier: 'B', owner: '测试员', mustReply: false, tags: []},
  ]);

  const threadA = {
    id: threadAId,
    waAccountId: accId,
    memberId: 'qa',
    memberName: '测试员',
    platform: 'whatsapp',
    peerJid: '84901112222@s.whatsapp.net',
    peerPhone: '+84 90 111 2222',
    peerName: 'Minh',
    isGroup: false,
    customerId: 'cust-s3-a',
    customer: {id: 'cust-s3-a', name: 'Alpha Solar VN', phone: '+84 90 111 2222', contact: 'Minh'},
    customerCandidates: [],
    detectedLang: 'en',
    lastMessageAt: '2026-12-31T06:15:00Z',
    lastDirection: 'in',
    lastPreview: 'Can you quote for first batch?',
    needsReply: true,
    messageCount: 1,
  };
  const threadB = {
    id: threadBId,
    waAccountId: accId,
    memberId: 'qa',
    memberName: '测试员',
    platform: 'whatsapp',
    peerJid: '639172223333@s.whatsapp.net',
    peerPhone: '+63 917 222 3333',
    peerName: 'Lan',
    isGroup: false,
    customerId: 'cust-s3-b',
    customer: {id: 'cust-s3-b', name: 'Beta Grid PH', phone: '+63 917 222 3333', contact: 'Lan'},
    customerCandidates: [],
    detectedLang: 'en',
    lastMessageAt: '2026-12-31T06:10:00Z',
    lastDirection: 'in',
    lastPreview: 'Hello, any update?',
    needsReply: false,
    messageCount: 1,
  };

  const chatsByScope = new Map();
  const messagesByChat = new Map([
    [homeChatId, []],
    [chatAId, []],
    [chatBId, []],
  ]);
  const nowIso = '2026-12-31T06:16:00Z';
  let msgSeq = 0;
  let failNextUserMessageSave = false;

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));

  await page.addInitScript(({companyId}) => {
    localStorage.setItem('trade-kit-current-company', companyId);
    window.__s3Copied = [];
    window.__s3Filled = [];
    window.__s3FillFail = false;
    window.__s3TurnInputs = [];
    window.__s3CancelledRuns = [];
    window.__s3PendingTurn = null;
    const listeners = new Set();
    const activeChatListeners = new Set();

    window.__switchLiveChat = chat => {
      for (const cb of activeChatListeners) cb(chat);
    };
    window.__hasActiveChatListener = () => activeChatListeners.size > 0;

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async text => {
          window.__s3Copied.push(text);
        },
      },
    });

    window.__emitBotStream = (chatId, text) => {
      for (const cb of listeners) {
        cb({
          generation: 1,
          runId: window.__s3PendingTurn?.runId || 'run-s3',
          chatId,
          kind: 'status',
          text,
          updatedAt: new Date().toISOString(),
        });
      }
    };
    window.__cancelBotTurn = () => {
      const p = window.__s3PendingTurn;
      if (!p) return;
      window.__s3PendingTurn = null;
      p.resolve({
        ok: false,
        runId: p.runId,
        chatId: p.chatId,
        codexThreadId: null,
        text: '',
        code: 'cancelled',
        error: '已停止',
      });
    };
    window.__finishBotTurn = text => {
      const p = window.__s3PendingTurn;
      if (!p) return;
      window.__s3PendingTurn = null;
      p.resolve({
        ok: true,
        runId: p.runId,
        chatId: p.chatId,
        codexThreadId: 'codex-thr-s3',
        text,
        error: '',
      });
    };

    window.tradeKitDesktop = {
      getStatus: async () => ({
        generation: 1,
        platform: 'whatsapp',
        slot: 'primary',
        waState: 'ready',
        waJid: '8613800009999@s.whatsapp.net',
        accountStatus: 'active',
        liveViews: [{platform: 'whatsapp', slot: 'primary', warm: true, waState: 'ready'}],
      }),
      onStatus: () => () => {},
      onActiveChat: cb => {
        activeChatListeners.add(cb);
        return () => activeChatListeners.delete(cb);
      },
      setWhatsAppLayout: async () => ({ok: true}),
      fillComposer: async ({peerJid, text}) => {
        if (window.__s3FillFail) return {ok: false, reason: '填入失败，原稿已保留'};
        window.__s3Filled.push({peerJid, text});
        return {ok: true};
      },
      bot: {
        getStatus: async () => ({available: true, generation: 1, cliState: 'ready', deviceBound: true, defaultEffort: 'medium'}),
        checkCli: async () => ({available: true, generation: 1, cliState: 'ready', deviceBound: true, defaultEffort: 'medium'}),
        setDefaultEffort: async () => ({available: true, generation: 1, cliState: 'ready', deviceBound: true, defaultEffort: 'medium'}),
        startSmokeTest: async () => ({ok: true, runId: 'smoke', phase: 'completed', durationMs: 1, timings: {resolveMs: 0, startupMs: 0, totalMs: 1}, output: null, error: ''}),
        cancelRun: async () => ({ok: true, cancelled: true}),
        revokeDevice: async () => ({available: true, generation: 1, cliState: 'ready', deviceBound: false, defaultEffort: 'medium'}),
        getProviderAccounts: async () => ({
          available: true,
          autoSwitchEnabled: false,
          providers: [
            {
              id: 'codex',
              name: 'Codex',
              kind: 'cli',
              cliInstalled: true,
              cliVersion: '0.1',
              activeAccountId: 'acc-codex',
              accounts: [{id: 'acc-codex', provider: 'codex', kind: 'managed_cli', label: '主账号', loggedIn: true, active: true, paused: false, priority: 1}],
              models: [{id: 'gpt-5.4', label: 'GPT-5.4', provider: 'codex', thinkingMode: 'effort', efforts: [{value: 'medium', label: '中'}], defaultEffort: 'medium', contextWindow: 200000}],
              defaultModelId: 'gpt-5.4',
              loginInProgress: false,
              pendingLoginUrl: null,
              error: '',
            },
          ],
          lastCheckedAt: new Date().toISOString(),
          error: '',
        }),
        refreshProviderAccounts: async () => ({available: true, autoSwitchEnabled: false, providers: [], lastCheckedAt: new Date().toISOString(), error: ''}),
        selectProviderAccount: async () => ({available: true, autoSwitchEnabled: false, providers: [], lastCheckedAt: new Date().toISOString(), error: ''}),
        onStatus: () => () => {},
        onProgress: () => () => {},
        onProviderAccounts: () => () => {},
        onBotChatEvent: cb => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        startBotChatTurn: input => {
          window.__s3TurnInputs.push(input);
          const runId = `run-s3-${window.__s3TurnInputs.length}`;
          for (const cb of listeners) {
            cb({generation: 1, runId, chatId: input.chatId, kind: 'started', text: '正在思考…', updatedAt: new Date().toISOString()});
          }
          return new Promise(resolve => {
            window.__s3PendingTurn = {runId, chatId: input.chatId, resolve};
          });
        },
        cancelBotChatTurn: async runId => {
          window.__s3CancelledRuns.push(runId);
          return {ok: true, cancelled: true};
        },
      },
    };
  }, {companyId: data.companies[0].id});

  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const {pathname} = url;
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
    if (pathname.startsWith('/api/crm/')) return route.fulfill({json: {suggestions: [], latestJob: null, documents: [], events: [], nextCursor: null}});
    if (pathname === '/api/chat/accounts') {
      return route.fulfill({
        json: {
          accounts: [
            {id: accId, memberId: 'qa', memberName: '测试员', platform: 'whatsapp', waJid: '8613800009999@s.whatsapp.net', displayPhone: '+86 138 0000 9999', label: '主号', status: 'active', lastCursor: 0, lastSeenAt: nowIso, createdAt: nowIso, updatedAt: nowIso},
          ],
        },
      });
    }
    if (pathname === '/api/chat/threads') return route.fulfill({json: {threads: [threadA, threadB], hasMore: false}});
    if (pathname === '/api/chat/reminders') return route.fulfill({json: {reminders: []}});
    if (pathname === `/api/chat/threads/${threadAId}/messages`) {
      return route.fulfill({
        json: {
          thread: threadA,
          messages: [
            {id: 'm-a-1', waAccountId: accId, threadId: threadAId, externalMsgId: 'ext-1', canonicalKey: null, direction: 'in', msgType: 'chat', bodyText: 'Can you quote for first batch?', translatedText: '第一批能报价吗？', translatedLang: 'zh', ack: null, sentAt: nowIso, firstSentAt: nowIso, editedAt: null, deletedAt: null, media: [], revisionsCount: 0},
          ],
          hasMore: false,
        },
      });
    }
    if (pathname === `/api/chat/threads/${threadBId}/messages`) {
      return route.fulfill({json: {thread: threadB, messages: [], hasMore: false}});
    }
    if (pathname === `/api/chat/threads/${threadAId}/customer-context`) {
      return route.fulfill({
        json: {
          threadId: threadAId,
          linkedCustomer: {...data.customers[0], recentOrders: []},
          candidates: [],
          recentSuggestions: [],
        },
      });
    }
    if (pathname === `/api/chat/threads/${threadBId}/customer-context`) {
      return route.fulfill({
        json: {
          threadId: threadBId,
          linkedCustomer: {...data.customers[1], recentOrders: []},
          candidates: [],
          recentSuggestions: [],
        },
      });
    }
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/inbox') return route.fulfill({json: {items: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/workspace') {
      return route.fulfill({
        json: {
          bots: [{id: botId, name: 'Vela Bot', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: nowIso, updatedAt: nowIso}],
          chats: [
            {id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso},
            ...[...chatsByScope.values()],
          ],
          automations: [],
        },
      });
    }
    if (pathname === '/api/bots/chats/by-scope') {
      const scope = url.searchParams.get('contextScopeKey');
      const chat = scope ? (chatsByScope.get(scope) ?? null) : null;
      return route.fulfill({json: {chat, messages: chat ? (messagesByChat.get(chat.id) ?? []) : []}});
    }
    if (pathname === `/api/bots/profiles/${botId}/chats` && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      const id = body.contextScopeKey === `chat:${threadAId}` ? chatAId : chatBId;
      const chat = {id, botId, title: body.title || '新会话', isHome: false, contextScopeKey: body.contextScopeKey || null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso};
      if (body.contextScopeKey) chatsByScope.set(body.contextScopeKey, chat);
      return route.fulfill({json: chat});
    }
    if (pathname.startsWith('/api/bots/chats/') && pathname.endsWith('/messages')) {
      const id = pathname.split('/')[4];
      if (req.method() === 'GET') {
        return route.fulfill({json: {messages: messagesByChat.get(id) ?? []}});
      }
      if (req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.role === 'user' && failNextUserMessageSave) {
          failNextUserMessageSave = false;
          return route.fulfill({status: 500, json: {error: '模拟保存失败，请重试'}});
        }
        const msg = {
          id: `s3-msg-${++msgSeq}`,
          chatId: id,
          botId,
          role: body.role || 'user',
          content: body.content || '',
          status: body.status || 'done',
          createdAt: new Date(Date.parse(nowIso) + msgSeq * 60000).toISOString(),
        };
        const list = messagesByChat.get(id) ?? [];
        list.push(msg);
        messagesByChat.set(id, list);
        const chat = [...chatsByScope.values()].find(c => c.id === id) ?? {id, botId, title: '聊天', isHome: false, contextScopeKey: null, codexThreadId: body.codexThreadId ?? null, lastMessagePreview: msg.content, lastMessageAt: msg.createdAt, createdAt: nowIso, updatedAt: msg.createdAt};
        return route.fulfill({json: {message: msg, chat}});
      }
    }
    return route.fulfill({status: 200, json: {}});
  });

  await page.goto('https://trade-kit.test/chat?platform=whatsapp');
  await page.waitForFunction(() => window.__hasActiveChatListener());
  const liveChatA = {
    platform: 'whatsapp',
    waJid: '8613800009999@s.whatsapp.net',
    peerJid: threadA.peerJid,
    peerPhone: threadA.peerPhone,
    peerName: threadA.peerName,
    isGroup: false,
    threadId: threadAId,
  };
  const liveChatB = {
    platform: 'whatsapp',
    waJid: '8613800009999@s.whatsapp.net',
    peerJid: threadB.peerJid,
    peerPhone: threadB.peerPhone,
    peerName: threadB.peerName,
    isGroup: false,
    threadId: threadBId,
  };
  await page.evaluate(chat => window.__switchLiveChat(chat), liveChatA);
  const rightPanel = page.locator('.chat-right-panel');
  await rightPanel.getByRole('link', {name: 'Alpha Solar VN'}).waitFor();
  await rightPanel.getByRole('tab', {name: 'Bot'}).click();

  // 1. No dual-mode switch (回复建议 / 对话); single unified composer + 起草回复 shortcut
  assert.equal(await rightPanel.locator('.chat-bot-mode-btn').count(), 0);
  assert.equal(await rightPanel.getByRole('button', {name: '回复建议', exact: true}).count(), 0);
  const composer = rightPanel.locator('.chat-rp-intent-input');
  await composer.waitFor();

  // 6a. IME composition Enter safety: pressing Enter while composing must NOT send
  await composer.fill('先问数量');
  await composer.evaluate(el => {
    const ev = new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true, isComposing: true});
    el.dispatchEvent(ev);
  });
  assert.equal(await page.evaluate(() => window.__s3TurnInputs.length), 0, 'IME composing Enter must not send');

  // 2. Send prompt -> streaming unclosed vela-reply-cards shows loading mask without raw JSON
  await composer.press('Enter');
  await rightPanel.locator('.chat-rc-exchange.is-running').waitFor();
  await page.evaluate(chatId => {
    window.__emitBotStream(chatId, '先轻量问下数量：\n```vela-reply-cards\n{"options":[{"strategy":"轻松口语","lines":[{"foreignText":"RAW_JSON_SECRET');
  }, chatAId);
  await rightPanel.locator('[data-reply-cards-loading="true"]').waitFor();
  const streamingText = await rightPanel.locator('.chat-bot-stream').innerText();
  assert.equal(streamingText.includes('RAW_JSON_SECRET'), false, 'must mask raw JSON during streaming');
  assert.ok(streamingText.includes('正在整理双语回复卡'));

  // 3. CORE REGRESSION: switch to Customer B while Customer A is streaming -> NEVER cancels A -> finish A in background -> switch back -> A has full cards, B has none
  await page.evaluate(chat => window.__switchLiveChat(chat), liveChatB);
  await rightPanel.locator('.gbot-bg-bar').waitFor();
  assert.equal(await page.evaluate(() => window.__s3CancelledRuns.length), 0, 'switching threads must NEVER cancel running Bot turn');

  const finalReplyA = [
    '先轻量问数量，避免一次抛太多问题。',
    '```vela-reply-cards',
    JSON.stringify({
      diagnosis: '先确认首批采购量',
      unverifiedItems: ['确认首批 MOQ'],
      options: [
        {
          strategy: '轻松口语',
          lines: [
            {foreignText: 'Sure, happy to help with that!', chineseMeaning: '好的，很乐意帮忙！'},
            {foreignText: longForeign, chineseMeaning: '第一批大概需要多少件？'},
            {foreignText: 'A rough estimate is fine for now.', chineseMeaning: '现在给个大概数字就行。'},
          ],
        },
      ],
    }),
    '```',
  ].join('\n');
  await page.evaluate(text => window.__finishBotTurn(text), finalReplyA);

  // Customer B must stay clean (no cross-thread leak)
  await page.waitForFunction(() => document.querySelectorAll('.gbot-bg-bar').length === 0);
  assert.equal(await rightPanel.locator('.chat-rc-line').count(), 0, 'thread A cards must never leak into thread B');

  // Switch back to Customer A -> completed B1 deck cards are immediately visible!
  await page.evaluate(chat => window.__switchLiveChat(chat), liveChatA);
  await rightPanel.locator('.chat-rc-line').first().waitFor();
  assert.equal(await rightPanel.locator('.chat-rc-line.is-used').count(), 0);
  assert.ok((await rightPanel.locator('.chat-rc-progress').first().innerText()).includes('已用 0/3'));

  // 4. Single-line fill failure stays non-green + retry succeeds -> green 已填入 + dedupe count + deck flip + More 填入整段
  await page.evaluate(() => { window.__s3FillFail = true; });
  await rightPanel.locator('.chat-rc-content').first().click();
  await rightPanel.locator('.chat-rc-problem').waitFor();
  assert.equal(await rightPanel.locator('.chat-rc-line.is-used').count(), 0, 'failed fill must never turn card green');
  assert.ok((await rightPanel.locator('.chat-rc-progress').first().innerText()).includes('已用 0/3'));

  await page.evaluate(() => { window.__s3FillFail = false; });
  await rightPanel.locator('.chat-rc-problem').getByRole('button', {name: '重试'}).click();
  await rightPanel.locator('.chat-rc-line.is-used .chat-rc-mark', {hasText: '已填入'}).waitFor();
  assert.deepEqual(
    await page.evaluate(() => window.__s3Filled.at(-1)),
    {peerJid: threadA.peerJid, text: 'Sure, happy to help with that!'},
  );
  assert.ok((await rightPanel.locator('.chat-rc-progress').first().innerText()).includes('已用 1/3'));
  // Repeating copy on line 1 deduplicates count (still 1/3)
  await rightPanel.getByRole('button', {name: '复制第 1 句外文'}).click();
  assert.ok((await rightPanel.locator('.chat-rc-progress').first().innerText()).includes('已用 1/3'));

  // Flip to line 2 (flipping must NOT color line 2 green)
  await rightPanel.getByRole('button', {name: '下一张'}).click();
  await rightPanel.getByText('第 2 张，共 3 张').waitFor();
  assert.equal(await rightPanel.locator('.chat-rc-line.is-used').count(), 0);

  // Open More menu -> 填入整段 -> fills all lines and marks 3/3
  await rightPanel.getByRole('button', {name: '轻松口语的整段操作'}).click();
  await rightPanel.getByRole('button', {name: '填入整段外文'}).click();
  await page.waitForFunction(() => document.querySelector('.chat-rc-progress')?.textContent?.includes('已用 3/3'));
  assert.ok((await page.evaluate(() => window.__s3Filled.at(-1)?.text ?? '')).includes(longForeign));

  // 5. Click「改这句」on line 2 -> switch to「客户信息」tab -> switch back -> quote persists -> fail save once (keeps quote+draft!) -> stop once (restores quote+draft!) -> submit succeeds + 返回原版 jumps back
  await rightPanel.getByRole('button', {name: '改写第 2 句'}).click();
  await rightPanel.locator('.chat-rc-quote-bar').waitFor();
  await composer.fill('再短一点');

  await rightPanel.getByRole('tab', {name: '客户信息'}).click();
  await rightPanel.getByRole('link', {name: 'Alpha Solar VN'}).waitFor();
  await rightPanel.getByRole('tab', {name: 'Bot'}).click();
  await rightPanel.locator('.chat-rc-quote-bar').waitFor();
  assert.equal(await composer.inputValue(), '再短一点');

  // BLOCKER 1a: user message save failure keeps both draft and revision quote intact
  failNextUserMessageSave = true;
  await composer.press('Enter');
  await rightPanel.locator('.chat-rp-alert', {hasText: '模拟保存失败'}).waitFor();
  assert.equal(await composer.inputValue(), '再短一点', 'failed save must keep draft');
  assert.equal(await rightPanel.locator('.chat-rc-quote-bar').count(), 1, 'failed save must keep revision quote');

  // BLOCKER 1b: user cancels running revision -> restores both draft and quote when no new edit was typed
  await composer.press('Enter');
  await page.waitForFunction(() => Boolean(window.__s3PendingTurn));
  await rightPanel.locator('.chat-rc-quote-bar').waitFor({state: 'detached'});
  assert.equal(await composer.inputValue(), '', 'draft clears after user message is saved');
  await page.evaluate(() => window.__cancelBotTurn());
  await rightPanel.locator('.chat-rc-quote-bar').waitFor();
  assert.equal(await composer.inputValue(), '再短一点', 'cancelled revision must restore draft');

  // Retry succeeds with streaming closed card copied mid-stream -> usage migrates cleanly to final messageId (BLOCKER 3)
  await composer.press('Enter');
  await page.waitForFunction(() => Boolean(window.__s3PendingTurn));
  await rightPanel.locator('.chat-rc-exchange.is-running').waitFor();
  const revisedReply = [
    '```vela-reply-cards',
    JSON.stringify({
      options: [
        {
          strategy: '改写',
          lines: [{foreignText: 'About how many units for the first batch?', chineseMeaning: '第一批大概多少件？'}],
        },
      ],
    }),
    '```',
  ].join('\n');
  await page.evaluate(({chatId, text}) => {
    window.__emitBotStream(chatId, `${text}\n正在补充简短说明…`);
  }, {chatId: chatAId, text: revisedReply});
  const runningRevExchange = rightPanel.locator('.chat-rc-exchange.is-running');
  await runningRevExchange.getByRole('button', {name: '复制第 2 句外文'}).click();
  await runningRevExchange.locator('.chat-rc-line.is-used .chat-rc-mark', {hasText: '已复制'}).waitFor();

  await page.evaluate(text => window.__finishBotTurn(text), revisedReply);
  await rightPanel.getByText('只改了这一句').waitFor();
  await rightPanel.getByText('About how many units for the first batch?').waitFor();
  const latestExchange = rightPanel.locator('.chat-rc-exchange[data-timeline-kind="revision"]').last();
  await latestExchange.locator('.chat-rc-line.is-used .chat-rc-mark', {hasText: '已复制'}).waitFor();

  // Earlier round collapsed automatically; clicking 返回原版 expands it and focuses line 2!
  await latestExchange.getByRole('button', {name: '返回原版'}).click();
  await rightPanel.locator('.chat-rc-en', {hasText: longForeign}).waitFor();

  // 6b. 260 / 312 / 440 / 520px widths in light & dark mode: 0 horizontal overflow
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({colorScheme: theme});
    for (const width of [260, 312, 440, 520]) {
      await page.evaluate(w => {
        const body = document.querySelector('.chat-body');
        if (body) body.style.setProperty('--chat-right-w', `${w}px`);
      }, width);
      const metrics = await rightPanel.evaluate(el => {
        const stream = el.querySelector('.chat-bot-stream');
        return {
          width: Math.round(el.getBoundingClientRect().width),
          panelOverflow: el.scrollWidth - el.clientWidth,
          streamOverflow: stream ? stream.scrollWidth - stream.clientWidth : -1,
        };
      });
      assert.ok(Math.abs(metrics.width - width) <= 2, `${theme} ${width}px actual width=${metrics.width}`);
      assert.equal(metrics.panelOverflow, 0, `${theme} ${width}px panel overflow=${metrics.panelOverflow}`);
      assert.equal(metrics.streamOverflow, 0, `${theme} ${width}px stream overflow=${metrics.streamOverflow}`);
    }
  }
});

test('Overview BI Scheme B: 6 KPIs, stacked trend + prior dashed line, gauge, scope lock, day/metric drilldown, CRM retry, themes, reduced motion, and 0 overflow', async context => {
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const now = new Date();
  const curMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const prevDate = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 1, 1));
  const prevMonth = prevDate.toISOString().slice(0, 7);
  const emptyDate = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 3, 1));
  const emptyMonth = emptyDate.toISOString().slice(0, 7);

  const rawCustomers = [
    {id: 'cust-lin', name: 'Manila Solar Co', stage: 'S3', status: 'open', tier: 'A', owner: '林晓', mustReply: true, dueFollowup: true, silentDays: 1, tags: ['volume:large', 'interest:sample']},
    {id: 'cust-chen', name: 'Dubai Grid LLC', stage: 'S2', status: 'open', tier: 'B', owner: '陈宇', mustReply: false, dueFollowup: true, silentDays: 9, tags: ['volume:medium', 'concern:price']},
    {id: 'cust-unassigned', name: 'Jakarta Light', stage: 'S1', status: 'open', tier: 'C', owner: '', mustReply: false, dueFollowup: false, silentDays: 2, tags: ['volume:small']},
  ];
  data.customers = rawCustomers.map(c => ({
    id: c.id, name: c.name, address: 'Port Ave 1', contact: 'Alex', phone: '+63 900', registration: '', email: 'a@b.test', note: '',
    disabled: false, version: 1, updated: `${curMonth}-05T00:00:00Z`,
  }));

  function makeOrder(id, date, customer, stage, price, currency = 'USD', opts = {}) {
    const o = createOrder(data.templates[0], data, companyId);
    o.id = id;
    o.number = `VE-${id}`;
    o.date = date;
    o.updated = date;
    o.currency = currency;
    o.customer = customer ? customer.name : '';
    o.doc.stage = stage;
    if (customer) o.doc.customerPick = {customerId: customer.id, syncedAt: `${date}T00:00:00Z`};
    o.schemes[0].products[0].name = opts.missingProduct ? '' : 'JA Solar 715W';
    o.schemes[0].products[0].unit = 'PCS';
    o.schemes[0].products[0].quantity = opts.quantity ?? '10';
    o.schemes[0].products[0].price = price;
    o.schemes[0].products[0].quoteOnly = Boolean(opts.quoteOnly);
    if (opts.discount) o.schemes[0].discount = opts.discount;
    return o;
  }

  const cLin = data.customers[0];
  const cChen = data.customers[1];
  const cUnassigned = data.customers[2];

  const oLinQuote = makeOrder('lin-01', `${curMonth}-05`, cLin, 'quote', '100');
  const oLinDealMissing = makeOrder('lin-02', `${curMonth}-10`, cLin, 'deal', '200', 'USD', {quoteOnly: true});
  const oChenShip = makeOrder('chen-01', `${curMonth}-05`, cChen, 'shipping', '300');
  const oUnassigned = makeOrder('un-01', `${curMonth}-12`, cUnassigned, 'quote', '50');
  const oNegDeal = makeOrder('neg-01', `${curMonth}-12`, cUnassigned, 'deal', '10', 'USD', {quantity: '1', discount: '20'});
  const oPrevLin = makeOrder('prev-01', `${prevMonth}-05`, cLin, 'quote', '80');
  const oPrevMissing = makeOrder('prev-miss', `${prevMonth}-08`, cChen, 'quote', '');
  const oPrevChen = makeOrder('prev-02', `${prevMonth}-10`, cChen, 'deal', '120');
  const oEur = makeOrder('eur-01', `${curMonth}-08`, cLin, 'quote', '20', 'EUR');
  data.quotes = [oLinQuote, oLinDealMissing, oChenShip, oUnassigned, oNegDeal, oPrevLin, oPrevMissing, oPrevChen, oEur];

  const snapshot = makeBrowserCrmSnapshot(rawCustomers);
  let sessionPayload = {openAccess: false, user: {id: 'u-lin', role: 'admin', name: '林晓'}};
  let failCrm = false;

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), companyId);
  await page.route('**/*', route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: sessionPayload});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') {
      if (failCrm) return route.fulfill({status: 503, json: {error: 'CRM 服务维护中'}});
      return route.fulfill({json: snapshot});
    }
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/crm/events' || pathname.endsWith('/timeline')) return route.fulfill({json: {events: [], nextCursor: null}});
    return route.fulfill({status: 404, json: {}});
  });

  await page.goto('https://trade-kit.test/');
  await page.getByRole('heading', {name: '生意概览'}).waitFor();

  // 0. Desktop 1440px header bar keeps title + both compact selects + all action buttons aligned on one single row
  const titleBox = await page.locator('.ov-title-block').boundingBox();
  const monthBox = await page.getByLabel('订单月份').boundingBox();
  const curBox = await page.getByLabel('单证币种').boundingBox();
  const syncBox = await page.getByRole('button', {name: '同步刷新'}).boundingBox();
  const boardBox = await page.locator('.ov-bar a', {hasText: '商机看板'}).boundingBox();
  const allOrdersBox = await page.locator('.ov-bar a', {hasText: '全部订单'}).boundingBox();
  const newOrderBox = await page.locator('.ov-bar a', {hasText: '新建订单'}).boundingBox();
  assert.ok(titleBox && monthBox && curBox && syncBox && boardBox && allOrdersBox && newOrderBox);
  assert.ok(monthBox.width > 40 && monthBox.width < 180, `month select width should be compact, got ${monthBox.width}`);
  assert.ok(curBox.width > 40 && curBox.width < 180, `currency select width should be compact, got ${curBox.width}`);
  assert.ok(monthBox.height >= 30 && monthBox.height <= 34, `month select height=${monthBox.height}`);
  assert.ok(curBox.height >= 30 && curBox.height <= 34, `currency select height=${curBox.height}`);
  const titleMidY = titleBox.y + titleBox.height / 2;
  for (const [label, box] of [
    ['订单月份', monthBox], ['单证币种', curBox], ['同步刷新', syncBox],
    ['商机看板', boardBox], ['全部订单', allOrdersBox], ['新建订单', newOrderBox],
  ]) {
    const midY = box.y + box.height / 2;
    assert.ok(Math.abs(midY - titleMidY) <= 6, `header item ${label} midY=${midY} vs titleMidY=${titleMidY}`);
  }

  // 1. Verify 6 KPI cards, truthful copy, basis markers, signed stacked bars + segmented previous dashed line, gauge, priority, CRM grid, order table
  assert.equal(await page.locator('.ov-strip .ov-kpi').count(), 6);
  assert.equal(await page.locator('[data-kpi="month-orders"] b').textContent(), '5');
  assert.equal(await page.locator('[data-kpi="active-customers"] b').textContent(), '3');
  assert.equal(await page.locator('[data-kpi="must-reply"] b').textContent(), '1');
  assert.equal(await page.locator('[data-kpi="due-followup"] b').textContent(), '2');
  assert.equal(await page.locator('[data-kpi="silent-customers"] b').textContent(), '1');
  await page.getByText(/单证额（含报价，非实收）/).waitFor();
  await page.getByText(/按当前阶段，非历史转化/).waitFor();
  assert.equal(await page.getByText(/其中逾期|跟进逾期/).count(), 0);

  // Signed stacked bars (both positive and negative blocks on day 12) + segmented previous dashed line (broken at prevMonth-08)
  assert.ok(await page.locator('.ov-chart .ov-col rect[data-sign="positive"]').count() >= 3);
  assert.equal(await page.locator('.ov-chart .ov-col rect[data-sign="negative"]').count(), 1);
  assert.equal(await page.locator('.ov-chart path[data-zero-line="true"]').count(), 1);
  assert.equal(await page.locator('.ov-chart .ov-prev-line').count(), 2);
  // Big total in USD = 1000 + 3000 + 500 - 10 = 4,490.00 (excludes EUR 200 and null deal-missing)
  await page.locator('.ov-sum').filter({hasText: '4,490.00'}).waitFor();
  // Currency switch to EUR isolates EUR orders only
  await page.getByLabel('单证币种').selectOption('EUR');
  await page.locator('.ov-sum').filter({hasText: '200.00'}).waitFor();
  assert.equal(await page.locator('[data-kpi="month-orders"] b').textContent(), '1');
  await page.getByLabel('单证币种').selectOption('USD');
  await page.locator('.ov-sum').filter({hasText: '4,490.00'}).waitFor();

  // Unit switch 金额 / 单数 + basis modal
  await page.getByRole('group', {name: '统计单位'}).getByRole('button', {name: '单数'}).click();
  await page.locator('.ov-sum').filter({hasText: /^5$/}).waitFor();
  await page.getByRole('group', {name: '统计单位'}).getByRole('button', {name: '金额'}).click();
  await page.getByRole('button', {name: '查看统计口径'}).click();
  await page.getByRole('dialog', {name: '统计口径'}).waitFor();
  await page.keyboard.press('Escape');

  // 2. Click specific day on chart (day 5 has 2 orders: oLinQuote & oChenShip) + keyboard ArrowRight + Enter selects next day (day 6)
  const day5 = `${curMonth}-05`;
  const day6 = `${curMonth}-06`;
  const chart = page.locator('.ov-chart');
  const chartBox = await chart.boundingBox();
  const day5Rect = await page.locator(`.ov-chart .ov-col[data-day="${day5}"]`).boundingBox();
  await page.mouse.click(day5Rect.x + day5Rect.width / 2, chartBox.y + chartBox.height / 2);
  await page.locator('.ov-filter-chip', {hasText: `日期：${day5}`}).waitFor();
  assert.equal(await page.locator('.ov-bottom a.ov-ord').count(), 2);
  await chart.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.locator('.ov-filter-chip', {hasText: `日期：${day6}`}).waitFor();
  assert.equal(await page.locator('.ov-bottom a.ov-ord').count(), 0);
  await page.getByRole('button', {name: '清除筛选'}).first().click();
  assert.equal(await page.locator('.ov-bottom a.ov-ord').count(), 5);

  // 3. Click missing KPI -> filters order table to missing orders; clicking missing order navigates directly to its targetSection (products)
  await page.locator('[data-kpi="missing-orders"]').click();
  await page.locator('.ov-filter-chip', {hasText: '仅缺项'}).waitFor();
  const missingLink = page.locator(`.ov-bottom a.ov-ord[href="/orders/${oLinDealMissing.id}/products"]`);
  await missingLink.waitFor();
  assert.equal(await missingLink.locator('.ov-cash').textContent(), '待填金额');
  await missingLink.click();
  await page.waitForURL(new RegExp(`/orders/${oLinDealMissing.id}/products`));

  // 4. Return to overview, test Admin scope switch 团队 -> 我的 (all panels update consistently)
  await page.goto('https://trade-kit.test/');
  await page.getByRole('heading', {name: '团队跟进'}).waitFor();
  await page.getByRole('group', {name: '统计范围'}).getByRole('button', {name: '我的'}).click();
  await page.getByRole('heading', {name: '到期跟进'}).waitFor();
  assert.equal(await page.locator('[data-kpi="month-orders"] b').textContent(), '2');
  assert.equal(await page.locator('[data-kpi="active-customers"] b').textContent(), '1');
  await page.locator('.ov-sum').filter({hasText: '1,000.00'}).waitFor();

  // Priority customers tab works and opens customer drawer
  await page.locator('.ov-work a.ov-task').first().click();
  await page.waitForURL(/\/customers\?customer=cust-lin/);

  // 5. Empty month -> gauge shows '—', empty state shows scoped latestActiveMonth jump button that restores curMonth
  await page.goto('https://trade-kit.test/');
  await page.getByLabel('订单月份').selectOption(emptyMonth);
  await page.locator('.ov-gauge .ov-empty-rate', {hasText: '—'}).waitFor();
  await page.getByRole('heading', {name: '当前范围暂无订单'}).waitFor();
  await page.getByRole('button', {name: `查看 ${curMonth}`}).click();
  await page.locator('[data-kpi="month-orders"] b', {hasText: /^5$/}).waitFor();

  // 6. CRM failure shows alert with Retry without blocking order BI data; clicking Retry recovers CRM
  failCrm = true;
  await page.reload();
  await page.locator('.ov-alert[role="alert"]').waitFor();
  assert.equal(await page.locator('[data-kpi="month-orders"] b').textContent(), '5');
  assert.equal(await page.locator('[data-kpi="active-customers"] b').textContent(), '—');
  await page.locator('.ov-sum').filter({hasText: '4,490.00'}).waitFor();
  failCrm = false;
  await page.locator('.ov-alert').getByRole('button', {name: '重试'}).click();
  await page.locator('[data-kpi="active-customers"] b', {hasText: '3'}).waitFor();

  // 7. Member role strictly locks scope to '我的' with '团队' disabled + scopeNotice
  sessionPayload = {openAccess: false, user: {id: 'u-lin-member', role: 'member', name: '林晓'}};
  await page.reload();
  await page.getByRole('heading', {name: '生意概览'}).waitFor();
  const teamBtn = page.getByRole('group', {name: '统计范围'}).getByRole('button', {name: '团队'});
  const mineBtn = page.getByRole('group', {name: '统计范围'}).getByRole('button', {name: '我的'});
  assert.equal(await teamBtn.isDisabled(), true);
  assert.equal(await mineBtn.getAttribute('aria-pressed'), 'true');
  await page.locator('.ov-scope-notice').waitFor();
  assert.equal(await page.locator('[data-kpi="month-orders"] b').textContent(), '2');
  assert.equal(await page.locator('[data-kpi="active-customers"] b').textContent(), '1');

  // Restore admin for full responsive, theme, Bot sidebar, and reduced-motion checks
  sessionPayload = {openAccess: false, user: {id: 'u-lin', role: 'admin', name: '林晓'}};
  await page.reload();
  await page.getByRole('heading', {name: '生意概览'}).waitFor();

  // 8. Reduced motion disables animations
  await page.emulateMedia({reducedMotion: 'reduce'});
  const animName = await page.locator('.ov-meter').evaluate(el => getComputedStyle(el).animationName);
  assert.equal(animName, 'none');
  await page.emulateMedia({reducedMotion: 'no-preference'});

  // 9. Dark & light themes + 1920/1440(+312px Bot)/1280/768/390/320 viewports have 0 horizontal overflow
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({colorScheme: theme});
    for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 800], [768, 1024], [390, 844], [320, 640]]) {
      await page.setViewportSize({width, height});
      await page.waitForTimeout(80);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(overflow, 0, `${theme} ${width}x${height} overflow=${overflow}`);
    }
  }

  // 1440px + 312px Global Bot Sidebar concurrently open -> ~312px rendered width & 0 horizontal overflow
  await page.emulateMedia({colorScheme: 'light'});
  await page.setViewportSize({width: 1440, height: 900});
  await page.locator('[data-shell-right-toggle="header"]').click();
  const botSidebar = page.locator('.global-bot-sidebar');
  await botSidebar.waitFor();
  await page.waitForTimeout(120);
  const botBox = await botSidebar.boundingBox();
  assert.ok(botBox && Math.abs(botBox.width - 312) <= 2, `expected ~312px bot sidebar, got ${botBox?.width}`);
  const botOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(botOverflow, 0, `1440px + 312px bot sidebar overflow=${botOverflow}`);
});

test('Vela Selected & Nav A: primary blue-block glyph, segmented/chip/tab states, keyboard focus, trade-guide 54px+256px, and 0 overflow', async context => {
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const now = new Date();
  const curMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const rawCustomers = [
    {id: 'c-nav-1', name: 'Nordic Pack GmbH', stage: 'S3', status: 'open', tier: 'A', owner: '林晓', mustReply: true, dueFollowup: true, silentDays: 1, tags: ['volume:large']},
    {id: 'c-nav-2', name: 'Mekong Trade Co', stage: 'S2', status: 'open', tier: 'B', owner: '陈宇', mustReply: false, dueFollowup: false, silentDays: 5, tags: ['volume:medium']},
  ];
  data.customers = rawCustomers.map(c => ({
    id: c.id, name: c.name, address: '', contact: '', phone: '', registration: '', email: '', note: '',
    disabled: false, version: 1, updated: `${curMonth}-05T00:00:00Z`,
  }));
  const ord = createOrder(data.templates[0], data, companyId);
  ord.id = 'ord-nav-1';
  ord.number = 'VE-NAV-01';
  ord.date = `${curMonth}-06`;
  ord.updated = `${curMonth}-06`;
  ord.currency = 'USD';
  ord.customer = rawCustomers[0].name;
  ord.doc.stage = 'quote';
  ord.doc.customerPick = {customerId: rawCustomers[0].id, syncedAt: `${curMonth}-06T00:00:00Z`};
  ord.schemes[0].products[0].name = 'Solar Panel 600W';
  ord.schemes[0].products[0].quantity = '10';
  ord.schemes[0].products[0].price = '120';
  data.quotes = [ord];
  const snapshot = makeBrowserCrmSnapshot(rawCustomers);

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => {
    localStorage.setItem('trade-kit-current-company', id);
    localStorage.removeItem('trade-kit-sidebar-collapsed-v1');
  }, companyId);
  await page.route('**/*', route => {
    const request = route.request();
    const {pathname} = new URL(request.url());
    if (request.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {openAccess: false, user: {id: 'u-lin', role: 'admin', name: '林晓'}}});
    if (pathname === '/api/state' && request.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: snapshot});
    if (pathname === '/api/crm/events' || pathname.endsWith('/timeline')) return route.fulfill({json: {events: [], nextCursor: null}});
    if (pathname.startsWith('/api/itineraries/customer/')) return route.fulfill({json: {customerId: decodeURIComponent(pathname.split('/').pop() || ''), itineraries: [], minutes: []}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [{id: '11111111-1111-4111-8111-111111111111', name: 'CRM 助手', description: '', avatar: 'robot', presetKind: 'crm', agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true}, createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z'}], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/bots/decisions/pending') return route.fulfill({json: {count: 0, decisions: []}});
    if (pathname === '/api/bots/plans') return route.fulfill({json: {plans: []}});
    if (pathname === '/api/bots/crm-updates') return route.fulfill({json: {items: []}});
    return route.fulfill({status: 404, json: {}});
  });

  const resolveTokens = () => page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.position = 'fixed';
    probe.style.visibility = 'hidden';
    document.body.appendChild(probe);
    const read = (prop, token) => {
      probe.style[prop] = `var(${token})`;
      return getComputedStyle(probe)[prop];
    };
    const res = {
      surface: read('backgroundColor', '--surface'),
      brand: read('color', '--brand'),
      brandHover: read('color', '--brand-hover'),
      brandSoft: read('backgroundColor', '--brand-soft'),
      brandBtnBg: read('backgroundColor', '--brand-btn-bg'),
      brandBtnFg: read('color', '--brand-btn-fg'),
      sepStrong: read('borderTopColor', '--sep-strong'),
    };
    probe.remove();
    return res;
  });

  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({colorScheme: theme});
    await page.setViewportSize({width: 1440, height: 900});
    await page.goto('https://trade-kit.test/');
    await page.getByRole('heading', {name: '生意概览'}).waitFor();
    const tok = await resolveTokens();

    // 1. Primary active sidebar row: 24x24 blue-block white-line glyph + soft blue row + 216px width
    const navStats = await page.evaluate(() => {
      const aside = document.getElementById('app-sidebar');
      const row = aside.querySelector('.sb-nav a.sb-row.is-active');
      const glyph = row.querySelector('.sb-glyph');
      const rs = getComputedStyle(row);
      const gs = getComputedStyle(glyph);
      const gr = glyph.getBoundingClientRect();
      const titleIcon = document.querySelector('.ov-title-icon');
      return {
        sidebarW: Math.round(aside.getBoundingClientRect().width),
        rowBg: rs.backgroundColor,
        rowColor: rs.color,
        rowWeight: rs.fontWeight,
        glyphBg: gs.backgroundColor,
        glyphColor: gs.color,
        glyphRadius: gs.borderRadius,
        glyphW: Math.round(gr.width),
        glyphH: Math.round(gr.height),
        titleIconColor: getComputedStyle(titleIcon).color,
      };
    });
    assert.equal(navStats.sidebarW, 216, `${theme} expanded sidebar width`);
    assert.equal(navStats.rowBg, tok.brandSoft, `${theme} active nav row bg`);
    assert.equal(navStats.rowColor, tok.brandHover, `${theme} active nav row color`);
    assert.equal(navStats.rowWeight, '600', `${theme} active nav row weight`);
    assert.equal(navStats.glyphBg, tok.brandBtnBg, `${theme} active glyph bg`);
    assert.equal(navStats.glyphColor, tok.brandBtnFg, `${theme} active glyph fg`);
    assert.equal(navStats.glyphRadius, '5px', `${theme} active glyph radius`);
    assert.equal(navStats.glyphW, 24, `${theme} active glyph width`);
    assert.equal(navStats.glyphH, 24, `${theme} active glyph height`);
    assert.equal(navStats.titleIconColor, tok.brand, `${theme} overview header icon brand color`);

    // 2. Overview 1440px topbar 6 controls stay aligned on a single row
    const titleBox = await page.locator('.ov-title-block').boundingBox();
    const titleMidY = titleBox.y + titleBox.height / 2;
    for (const loc of [
      page.getByLabel('订单月份'),
      page.getByLabel('单证币种'),
      page.getByRole('button', {name: '同步刷新'}),
      page.locator('.ov-bar a', {hasText: '商机看板'}),
      page.locator('.ov-bar a', {hasText: '全部订单'}),
      page.locator('.ov-bar a', {hasText: '新建订单'}),
    ]) {
      const box = await loc.boundingBox();
      assert.ok(box && Math.abs((box.y + box.height / 2) - titleMidY) <= 6, `${theme} topbar single-row check`);
    }

    // 3. Segmented switch (团队/我的 & 金额/单数): 1px brand border + --surface bg + brand text + zero jitter
    for (const groupName of ['统计范围', '统计单位']) {
      const grp = page.getByRole('group', {name: groupName});
      const btns = grp.locator('button');
      const beforeGroup = await grp.boundingBox();
      const beforeFirst = await btns.nth(0).boundingBox();
      const beforeSecond = await btns.nth(1).boundingBox();
      const activeBefore = await btns.nth(0).evaluate(el => {
        const s = getComputedStyle(el);
        return {bg: s.backgroundColor, color: s.color, border: s.borderTopColor, bw: s.borderTopWidth, weight: s.fontWeight, z: s.zIndex};
      });
      assert.equal(activeBefore.bg, tok.surface, `${theme} ${groupName} active bg`);
      assert.equal(activeBefore.color, tok.brand, `${theme} ${groupName} active color`);
      assert.equal(activeBefore.border, tok.brand, `${theme} ${groupName} active border`);
      assert.equal(activeBefore.bw, '1px', `${theme} ${groupName} active border width`);
      assert.equal(activeBefore.weight, '600', `${theme} ${groupName} active weight`);

      const inactiveBefore = await btns.nth(1).evaluate(el => {
        const s = getComputedStyle(el);
        return {bg: s.backgroundColor, border: s.borderTopColor};
      });
      assert.equal(inactiveBefore.bg, tok.surface, `${theme} ${groupName} inactive bg`);
      assert.equal(inactiveBefore.border, tok.sepStrong, `${theme} ${groupName} inactive border`);

      await btns.nth(1).click();
      await page.waitForTimeout(180);
      const afterGroup = await grp.boundingBox();
      const afterFirst = await btns.nth(0).boundingBox();
      const afterSecond = await btns.nth(1).boundingBox();
      assert.ok(Math.abs(afterGroup.height - beforeGroup.height) <= 0.5, `${theme} ${groupName} height jitter`);
      assert.ok(Math.abs(afterGroup.width - beforeGroup.width) <= 1, `${theme} ${groupName} width jitter (${beforeGroup.width} -> ${afterGroup.width})`);
      assert.ok(Math.abs(afterFirst.height - beforeFirst.height) <= 0.5 && Math.abs(afterSecond.height - beforeSecond.height) <= 0.5);

      const activeAfter = await btns.nth(1).evaluate(el => {
        const s = getComputedStyle(el);
        return {bg: s.backgroundColor, color: s.color, border: s.borderTopColor, weight: s.fontWeight};
      });
      assert.equal(activeAfter.bg, tok.surface, `${theme} ${groupName} switched active bg`);
      assert.equal(activeAfter.color, tok.brand, `${theme} ${groupName} switched active color`);
      assert.equal(activeAfter.border, tok.brand, `${theme} ${groupName} switched active border`);
      assert.equal(activeAfter.weight, '600', `${theme} ${groupName} switched active weight`);
      await btns.nth(0).click();
    }

    // 4. Keyboard :focus-visible outline check on segmented control
    const teamBtn = page.getByRole('group', {name: '统计范围'}).getByRole('button', {name: '团队'});
    await teamBtn.focus();
    await page.keyboard.press('Tab');
    const focusInfo = await page.evaluate(() => {
      const el = document.activeElement;
      const s = getComputedStyle(el);
      return {
        text: el.textContent?.trim(),
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
        outlineColor: s.outlineColor,
        zIndex: s.zIndex,
      };
    });
    assert.equal(focusInfo.text, '我的', `${theme} Tab moved focus to 我的`);
    assert.equal(focusInfo.outlineStyle, 'solid', `${theme} focus-visible outline solid`);
    assert.equal(focusInfo.outlineWidth, '2px', `${theme} focus-visible outline 2px`);
    assert.equal(focusInfo.outlineColor, tok.brand, `${theme} focus-visible outline brand`);
    assert.equal(focusInfo.zIndex, '2', `${theme} focus-visible z-index`);

    // 5. CRM page: expandable parent active blue glyph + leaf active soft blue + Tab 2px brand underline + Filter chip selected
    await page.goto('https://trade-kit.test/customers');
    await page.getByRole('heading', {name: '客户管理'}).waitFor();
    const crmStyles = await page.evaluate(() => {
      const parent = document.querySelector('#app-sidebar .sb-nav button.sb-row.has-active-child');
      const parentGlyph = parent.querySelector('.sb-glyph');
      const leaf = document.querySelector('#app-sidebar a.sb-leaf.is-active');
      const tab = document.querySelector('.cust-view-bar button.is-active');
      const chip = document.querySelector('.crm-chip.is-active');
      const headerIcon = document.querySelector('.crm-head-title > svg');
      const ps = getComputedStyle(parent);
      const pgs = getComputedStyle(parentGlyph);
      const ls = getComputedStyle(leaf);
      const ts = getComputedStyle(tab);
      const cs = getComputedStyle(chip);
      return {
        parentBg: ps.backgroundColor,
        parentColor: ps.color,
        parentGlyphBg: pgs.backgroundColor,
        parentGlyphColor: pgs.color,
        leafBg: ls.backgroundColor,
        leafColor: ls.color,
        leafWeight: ls.fontWeight,
        tabColor: ts.color,
        tabBorderBottomWidth: ts.borderBottomWidth,
        tabBorderBottomColor: ts.borderBottomColor,
        tabWeight: ts.fontWeight,
        chipBg: cs.backgroundColor,
        chipColor: cs.color,
        chipBorderColor: cs.borderTopColor,
        chipWeight: cs.fontWeight,
        headerIconColor: getComputedStyle(headerIcon).color,
      };
    });
    assert.equal(crmStyles.parentBg, tok.brandSoft, `${theme} CRM parent nav bg`);
    assert.equal(crmStyles.parentColor, tok.brandHover, `${theme} CRM parent nav color`);
    assert.equal(crmStyles.parentGlyphBg, tok.brandBtnBg, `${theme} CRM parent glyph bg`);
    assert.equal(crmStyles.parentGlyphColor, tok.brandBtnFg, `${theme} CRM parent glyph fg`);
    assert.equal(crmStyles.leafBg, tok.brandSoft, `${theme} CRM leaf bg`);
    assert.equal(crmStyles.leafColor, tok.brandHover, `${theme} CRM leaf color`);
    assert.equal(crmStyles.leafWeight, '600', `${theme} CRM leaf weight`);
    assert.equal(crmStyles.tabColor, tok.brand, `${theme} CRM active tab color`);
    assert.equal(crmStyles.tabBorderBottomWidth, '2px', `${theme} CRM active tab underline width`);
    assert.equal(crmStyles.tabBorderBottomColor, tok.brand, `${theme} CRM active tab underline color`);
    assert.equal(crmStyles.tabWeight, '600', `${theme} CRM active tab weight`);
    assert.equal(crmStyles.chipBg, tok.brandSoft, `${theme} CRM active chip bg`);
    assert.equal(crmStyles.chipColor, tok.brandHover, `${theme} CRM active chip color`);
    assert.equal(crmStyles.chipBorderColor, tok.brand, `${theme} CRM active chip border`);
    assert.equal(crmStyles.chipWeight, '600', `${theme} CRM active chip weight`);
    assert.equal(crmStyles.headerIconColor, tok.brand, `${theme} CRM header icon color`);

    // 6. Trade Guide: auto-collapsed 54px rail + 256px directory tree + brand header icon; leaving restores 216px
    await page.goto('https://trade-kit.test/trade-guide');
    await page.locator('.tg-dir').waitFor();
    await page.waitForTimeout(220);
    const tgStats = await page.evaluate(() => {
      const aside = document.getElementById('app-sidebar');
      const dir = document.querySelector('.tg-dir');
      const activeGlyph = aside.querySelector('.sb-nav a.sb-row.is-active > .sb-glyph');
      const dirIcon = document.querySelector('.tg-dir-title > svg');
      const topIcon = document.querySelector('.tg-topbar-icon');
      return {
        sidebarW: Math.round(aside.getBoundingClientRect().width),
        dirW: Math.round(dir.getBoundingClientRect().width),
        glyphBg: getComputedStyle(activeGlyph).backgroundColor,
        glyphColor: getComputedStyle(activeGlyph).color,
        dirIconColor: getComputedStyle(dirIcon).color,
        topIconColor: getComputedStyle(topIcon).color,
      };
    });
    assert.equal(tgStats.sidebarW, 54, `${theme} trade-guide 54px auto-collapsed rail`);
    assert.equal(tgStats.dirW, 256, `${theme} trade-guide 256px directory tree`);
    assert.equal(tgStats.glyphBg, tok.brandBtnBg, `${theme} trade-guide rail active glyph bg`);
    assert.equal(tgStats.glyphColor, tok.brandBtnFg, `${theme} trade-guide rail active glyph fg`);
    assert.equal(tgStats.dirIconColor, tok.brand, `${theme} trade-guide dir icon brand`);
    assert.equal(tgStats.topIconColor, tok.brand, `${theme} trade-guide topbar icon brand`);

    // Navigating away to /records restores expanded 216px sidebar & segmented period switch + brand icon
    await page.goto('https://trade-kit.test/records');
    await page.getByRole('heading', {name: '订单记录'}).waitFor();
    await page.waitForTimeout(220);
    const recStats = await page.evaluate(() => {
      const aside = document.getElementById('app-sidebar');
      const recIcon = document.querySelector('.rec-heading-title > svg');
      const activeSeg = document.querySelector('.rec-period-tabs button.is-active');
      const ss = getComputedStyle(activeSeg);
      return {
        sidebarW: Math.round(aside.getBoundingClientRect().width),
        iconColor: getComputedStyle(recIcon).color,
        segBg: ss.backgroundColor,
        segColor: ss.color,
        segBorder: ss.borderTopColor,
      };
    });
    assert.equal(recStats.sidebarW, 216, `${theme} leaving trade-guide restores 216px sidebar`);
    assert.equal(recStats.iconColor, tok.brand, `${theme} records header icon brand`);
    assert.equal(recStats.segBg, tok.surface, `${theme} records segmented bg`);
    assert.equal(recStats.segColor, tok.brand, `${theme} records segmented color`);
    assert.equal(recStats.segBorder, tok.brand, `${theme} records segmented border`);

    // Settings header icon brand color
    await page.goto('https://trade-kit.test/settings?section=companies');
    await page.locator('.st-header-title > svg').first().waitFor();
    const stIconColor = await page.locator('.st-header-title > svg').first().evaluate(el => getComputedStyle(el).color);
    assert.equal(stIconColor, tok.brand, `${theme} settings header icon brand`);
  }

  // 7. 1440px + 312px Global Bot Sidebar concurrent on Trade Guide & 390px mobile zero overflow across pages
  await page.emulateMedia({colorScheme: 'light'});
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('https://trade-kit.test/trade-guide');
  await page.locator('.tg-dir').waitFor();
  await page.locator('[data-shell-right-toggle="header"]').click();
  await page.locator('.global-bot-sidebar').waitFor();
  await page.waitForTimeout(120);
  const tgBotOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(tgBotOverflow, 0, `1440px trade-guide + 312px bot sidebar overflow=${tgBotOverflow}`);
  await page.locator('.global-bot-sidebar button[aria-label="收起 Bot 侧栏"]').click();

  await page.setViewportSize({width: 390, height: 844});
  for (const path of ['/', '/customers', '/records', '/trade-guide', '/settings?section=companies']) {
    await page.goto(`https://trade-kit.test${path}`);
    await page.waitForTimeout(120);
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(mobileOverflow, 0, `390px mobile overflow on ${path}: ${mobileOverflow}`);
  }
});

test('Prospecting BI Scheme A Wave 1: 6 KPIs, river, reply gauge (—), priority, tasks, 7d trend, 5-step AutoFlow 9-gate blocks, legacy routes, no team toggle, themes & 0 overflow', async context => {
  const nowIso = '2026-12-31T08:00:00.000Z';
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const botId = '11111111-1111-4111-8111-111111111199';
  const homeChatId = '22222222-2222-4222-8222-222222222299';
  const mockBot = {
    id: botId, name: '获客助手', description: '', avatar: 'robot', presetKind: 'crm',
    agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false, soul: '', memory: '',
    enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true, browserAutomation: true},
    createdAt: nowIso, updatedAt: nowIso,
  };

  const batch1Id = 'b1111111-1111-4111-8111-111111111111';
  const batch2Id = 'b2222222-2222-4222-8222-222222222222';
  const lead1Id = 'l1111111-1111-4111-8111-111111111111';
  const lead2Id = 'l2222222-2222-4222-8222-222222222222';

  const batches = [
    {
      id: batch1Id,
      query: '包装设备经销商 越南',
      sourceMode: 'public_web',
      effectiveSource: 'public_web',
      fallbackReason: null,
      rawHitCount: 4,
      counts: {new_company: 2, known_new_evidence: 0, unchanged: 0, duplicate: 1, excluded: 1, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2026-12-28T09:00:00.000Z',
    },
    {
      id: batch2Id,
      query: 'LED floodlight 德国',
      sourceMode: 'customs_public',
      effectiveSource: 'customs_public',
      fallbackReason: null,
      rawHitCount: 2,
      counts: {new_company: 0, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 2, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2026-12-29T09:00:00.000Z',
    },
  ];

  const batch1Detail = {
    ...batches[0],
    hits: [
      {
        id: 'hit-bi-1', companyName: 'Saigon Pack Equip Co.', domain: 'saigonpack.vn', email: '',
        country: '越南', url: 'https://saigonpack.vn', excerpt: 'Packaging distributor in HCMC', lineRef: '官网',
        bucket: 'new_company', leadId: lead1Id, crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: null,
      },
      {
        id: 'hit-bi-2', companyName: 'Mekong DNC Trading', domain: 'mekongdnc.vn', email: 'stop@mekongdnc.vn',
        country: '越南', url: 'https://mekongdnc.vn', excerpt: 'Unsubscribed company', lineRef: '官网',
        bucket: 'excluded', exclusionReason: '永久禁联', hardExcluded: true, leadId: lead2Id, crmCustomerId: null,
        duplicateOf: null, restoredFromExcluded: false, audit: [], mapsReviews: [], mapsUrl: null,
      },
    ],
  };

  const lead1 = {
    id: lead1Id, companyName: 'Saigon Pack Equip Co.', domain: 'saigonpack.vn', email: '',
    country: '越南', sourceBatchId: batch1Id, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, outreachStatus: 'internal_draft',
    dimensions: {company_identity: 'verified', product_fit: 'pending', direct_import_signal: 'not_found', contact_channel: 'not_found'},
    outreachEligibility: {eligible: false, reason: '产品匹配待核、直接进口未查到、联系方式未查到'},
  };
  const lead2 = {
    id: lead2Id, companyName: 'Mekong DNC Trading', domain: 'mekongdnc.vn', email: 'stop@mekongdnc.vn',
    country: '越南', sourceBatchId: batch1Id, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: true, outreachStatus: 'invalidated',
    dimensions: {company_identity: 'verified', product_fit: 'verified', direct_import_signal: 'pending', contact_channel: 'verified'},
    outreachEligibility: {eligible: false, reason: '永久禁联、直接进口待核'},
  };

  const draft1 = {
    id: 'draft-bi-1', leadId: lead1Id, senderCompanyId: companyId, recipientName: '', recipientEmail: '',
    modelSubject: 'Packaging inquiry', modelBody: 'Hello', editedSubject: 'Packaging inquiry', editedBody: 'Hello',
    status: 'internal_draft', senderEmail: '', mailChannel: '', providerMessageId: null, providerThreadId: null,
    sentAt: null, sendError: null, invalidatedReason: null, version: 1, createdAt: nowIso, updatedAt: nowIso,
    lead: lead1,
    gates: [
      {code: 'dnc', status: 'passed', reason: '未命中禁联名单'},
      {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
      {code: 'unsubscribed_or_refused', status: 'passed', reason: '无退订或拒联记录'},
      {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
      {code: 'dossier_not_eligible', status: 'blocked', reason: '产品匹配待核、直接进口未查到、联系方式未查到'},
      {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
      {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
      {code: 'missing_recipient_or_email', status: 'blocked', reason: '请填写收件人和已核实的联系邮箱，目前只能保存内部草稿'},
    ],
  };
  const draft2 = {
    id: 'draft-bi-2', leadId: lead2Id, senderCompanyId: companyId, recipientName: 'Mr. Binh', recipientEmail: 'stop@mekongdnc.vn',
    modelSubject: 'Follow up', modelBody: 'Hello', editedSubject: 'Follow up', editedBody: 'Hello',
    status: 'invalidated', senderEmail: '', mailChannel: '', providerMessageId: null, providerThreadId: null,
    sentAt: null, sendError: null, invalidatedReason: '关键证据已撤销', version: 2, createdAt: nowIso, updatedAt: nowIso,
    lead: lead2,
    gates: [
      {code: 'dnc', status: 'blocked', reason: '已永久禁联，不能继续联系'},
      {code: 'historical_bounce', status: 'blocked', reason: '该潜客或邮箱有硬退信记录'},
      {code: 'unsubscribed_or_refused', status: 'blocked', reason: '对方已退订或明确拒绝联系'},
      {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
      {code: 'evidence_revoked', status: 'blocked', reason: '关键证据已撤销，请重新核实'},
      {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
      {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
      {code: 'missing_recipient_or_email', status: 'passed', reason: '收件人和邮箱已核对'},
    ],
  };

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), companyId);

  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [mockBot], chats: [{id: homeChatId, botId, title: '主聊天', isHome: true, contextScopeKey: null, codexThreadId: null, lastMessagePreview: '', lastMessageAt: nowIso, createdAt: nowIso, updatedAt: nowIso}], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname.startsWith('/api/bots/chats/') && pathname.endsWith('/messages')) return route.fulfill({json: {messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});
    if (pathname === '/api/prospecting/workspace') return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches, mailbox: null, mailboxError: null}});
    if (pathname === '/api/prospecting/leads') return route.fulfill({json: [lead1, lead2]});
    if (pathname === '/api/prospecting/outreach') return route.fulfill({json: [draft1, draft2]});
    if (pathname === `/api/prospecting/leads/${lead1Id}/outreach`) return route.fulfill({json: draft1});
    if (pathname === `/api/prospecting/leads/${lead2Id}/outreach`) return route.fulfill({json: draft2});
    if (pathname === '/api/prospecting/followups') return route.fulfill({json: {followups: [], logs: []}});
    if (pathname === '/api/prospecting/analytics') return route.fulfill({json: {totalLeads: 2, draftCount: 2, sentCount: 0, unbouncedCount: 0, repliedCount: 0, bouncedCount: 0, unsubscribedCount: 1, replyRate: 0, repliedLeads: [], bouncedLeads: [], recentLogs: []}});
    if (pathname === `/api/prospecting/batches/${batch1Id}`) return route.fulfill({json: batch1Detail});
    if (pathname === `/api/prospecting/batches/${batch2Id}`) return route.fulfill({json: {...batches[1], hits: []}});
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // 1. Default /prospecting renders BI homepage: 6 KPIs, river SVG, reply gauge showing — (0 contacted, drafts NOT counted), priority 4, tasks, 7d trend, open/click —, NO team toggle
  await page.goto('https://vela.test/prospecting');
  await page.locator('[data-bi-kpi="candidates"]').waitFor();
  assert.equal(await page.locator('.prospecting-subtab').count(), 0, 'in-page duplicate 5-item tab bar must be removed');
  assert.equal(await page.locator('[data-bi-kpi]').count(), 6);
  assert.equal(await page.locator('[data-bi-kpi="candidates"] b').textContent(), '2');
  assert.equal(await page.locator('[data-bi-kpi="verified"] b').textContent(), '0');
  assert.equal(await page.locator('[data-bi-kpi="contacted"] b').textContent(), '0', 'drafts must never count as contacted');
  assert.match((await page.locator('[data-bi-kpi="due"] small').textContent()) || '', /第 3 天 0 家 · 第 7 天 0 家/);
  assert.equal(await page.locator('[data-bi-reply-rate="true"]').textContent(), '—');
  // Unverified-draft batch must honestly report 待背调核验 (never 待确认发送) when verified === 0
  assert.match((await page.locator(`[data-bi-batch-id="${batch1Id}"]`).textContent()) || '', /待背调核验/);
  assert.equal(((await page.locator(`[data-bi-batch-id="${batch1Id}"]`).textContent()) || '').includes('待确认发送'), false);
  await page.locator('.pr-river').waitFor();
  await page.locator('[data-bi-trend="true"]').waitFor();
  await page.locator('[data-bi-untracked="true"]').getByText(/—（未接入）/).waitFor();
  assert.equal(await page.locator('.pr-act').count(), 4);
  assert.equal(await page.getByRole('button', {name: '团队', exact: true}).count(), 0, 'team toggle must stay hidden');
  assert.equal(await page.getByText('Aster Trading').count(), 0, 'no fictional companies allowed');

  // 1b. 1440px top bar geometry: compact <select> (< 220px) + single horizontal row alignment (|midY - titleMidY| <= 6)
  const prTitleBox = await page.locator('.pr-identity h1').boundingBox();
  const prSelectBox = await page.getByLabel('筛选任务').boundingBox();
  const prBasisBox = await page.getByRole('button', {name: '统计口径', exact: true}).boundingBox();
  const prNewBtnBox = await page.getByRole('button', {name: '新建搜客任务'}).boundingBox();
  assert.ok(prTitleBox && prSelectBox && prBasisBox && prNewBtnBox);
  assert.ok(prSelectBox.width > 50 && prSelectBox.width < 220, `top bar select width must be compact (<220px), got ${prSelectBox.width}`);
  const prTitleMidY = prTitleBox.y + prTitleBox.height / 2;
  for (const [label, box] of [
    ['筛选任务', prSelectBox],
    ['统计口径', prBasisBox],
    ['新建搜客任务', prNewBtnBox],
  ]) {
    const midY = box.y + box.height / 2;
    assert.ok(Math.abs(midY - prTitleMidY) <= 6, `prospecting header ${label} midY=${midY} vs titleMidY=${prTitleMidY}`);
  }

  // 1c. Left sidebar 获客 expandable group (5 subnav items + A active state) and 54px collapsed popover
  const sidebarProspectGroup = page
    .locator('#app-sidebar .sb-group')
    .filter({has: page.getByRole('button', {name: '获客', exact: true})});
  assert.deepEqual(
    await sidebarProspectGroup.locator('a.sb-leaf').allTextContents(),
    ['获客概览', '搜客', '自动流获客', '搜客清单', '线索跟进'],
  );
  const overviewLeafStyle = await sidebarProspectGroup.locator('a.sb-leaf.is-active').evaluate(el => {
    const s = getComputedStyle(el);
    return {text: el.textContent?.trim(), weight: s.fontWeight, current: el.getAttribute('aria-current')};
  });
  assert.equal(overviewLeafStyle.text, '获客概览');
  assert.equal(overviewLeafStyle.weight, '600');
  assert.equal(overviewLeafStyle.current, 'page');
  await page.locator('#app-sidebar').getByRole('button', {name: '收起侧边栏'}).click();
  await page.locator('[data-sb-group-trigger="prospecting"]').click();
  const prospectPopover = page.locator('.sb-popover');
  await prospectPopover.waitFor();
  assert.deepEqual(
    await prospectPopover.locator('a.sb-leaf').allTextContents(),
    ['获客概览', '搜客', '自动流获客', '搜客清单', '线索跟进'],
  );
  await page.keyboard.press('Escape');
  await prospectPopover.waitFor({state: 'detached'});
  await page.locator('#app-sidebar').getByRole('button', {name: '展开侧边栏'}).click();

  // 2. New Search Task Modal: natural language parse + honest Wave 2 disabled super search
  await page.getByRole('button', {name: '新建搜客任务'}).click();
  const newModal = page.getByRole('dialog', {name: '新建搜客任务'});
  await newModal.getByLabel('想找什么客户？').fill('找越南的包装设备经销商，排除零售门店。');
  await newModal.getByRole('button', {name: '解析并编辑条件'}).click();
  assert.equal(await newModal.locator('input[name="market"]').inputValue(), '越南');
  assert.equal(await newModal.locator('input[name="product"]').inputValue(), '包装设备');
  await newModal.getByRole('button', {name: /超级搜索/}).click();
  await newModal.getByText(/暂未接入（Wave 2 后端规划）/).waitFor();
  assert.equal(await newModal.getByRole('button', {name: '暂未接入（Wave 2）', exact: true}).isDisabled(), true);
  await page.keyboard.press('Escape');
  await newModal.waitFor({state: 'detached'});

  // 3. Click task '继续' -> enters 5-step AutoFlow workspace -> switch to Step 4 -> verify 9 real-time gates & hard blocks
  await page.locator(`[data-bi-batch-id="${batch1Id}"]`).getByRole('button', {name: '继续'}).click();
  await page.waitForURL(new RegExp(`/prospecting/flow\\?batch=${batch1Id}`));
  await page.locator('[data-autoflow-workspace="true"]').waitFor();
  assert.equal(await page.locator('[data-flow-step]').count(), 5);
  await page.locator('[data-flow-step="4"]').click();
  const lead1SendCard = page.locator(`[data-flow-send-lead="${lead1Id}"]`);
  const lead2SendCard = page.locator(`[data-flow-send-lead="${lead2Id}"]`);
  await lead1SendCard.waitFor();
  assert.equal(await lead1SendCard.locator('[data-flow-gate-code]').count(), 9);
  assert.equal(await lead1SendCard.locator('[data-flow-gate-code="dossier_not_eligible"][data-flow-gate-status="blocked"]').count(), 1);
  assert.equal(await lead1SendCard.locator('[data-flow-gate-code="missing_recipient_or_email"][data-flow-gate-status="blocked"]').count(), 1);
  assert.equal(await lead1SendCard.getByRole('button', {name: '通过门禁并定稿'}).isDisabled(), true);
  assert.equal(await lead2SendCard.locator('[data-flow-gate-code="dnc"][data-flow-gate-status="blocked"]').count(), 1);
  assert.equal(await lead2SendCard.locator('[data-flow-gate-code="historical_bounce"][data-flow-gate-status="blocked"]').count(), 1);
  assert.equal(await lead2SendCard.locator('[data-flow-gate-code="evidence_revoked"][data-flow-gate-status="blocked"]').count(), 1);

  // Step 5 monitor shows — for open/click
  await page.locator('[data-flow-step="5"]').click();
  await page.getByText(/打开与点击追踪像素尚未接入后端/).waitFor();

  // 4. Legacy route compatibility: /prospecting/research, /prospecting/outreach, /prospecting/followups
  await page.goto('https://vela.test/prospecting/research');
  await page.getByRole('button', {name: '一键调研'}).waitFor();
  await page.goto('https://vela.test/prospecting/outreach');
  await page.locator('.prospecting-outreach-bar').waitFor();
  await page.goto('https://vela.test/prospecting/followups');
  await page.locator('[data-analytics-metrics="true"]').waitFor();

  // 5. Light & Dark themes + 1440px+312px Bot sidebar + 390px mobile -> 0 horizontal overflow on BI homepage
  await page.goto('https://vela.test/prospecting');
  await page.locator('[data-bi-kpi="candidates"]').waitFor();
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({colorScheme: theme});
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({width, height});
      await page.waitForTimeout(80);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        0,
        `${theme} ${width}x${height} prospecting BI overflow`,
      );
    }
  }
  await page.emulateMedia({colorScheme: 'light'});
  await page.setViewportSize({width: 1440, height: 900});
  await page.locator('[data-shell-right-toggle="header"]').click();
  await page.locator('.global-bot-sidebar').waitFor();
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    0,
    '1440px + 312px Bot sidebar must have 0 horizontal overflow on prospecting BI',
  );
});

test('Prospecting BI R1 regressions: controlled batch sync, stale-gate live override & refresh brake, failed followups honesty, and Step 1 undo toast', async context => {
  const nowIso = '2026-12-31T08:00:00.000Z';
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const batchAId = 'ba000001-1111-4111-8111-111111111111';
  const batchBId = 'bb000002-2222-4222-8222-222222222222';
  const leadStaleId = 'l9000001-1111-4111-8111-111111111111';
  const leadReadyId = 'l9000002-2222-4222-8222-222222222222';
  const leadBouncedId = 'l9000003-3333-4333-8333-333333333333';

  const batches = [
    {
      id: batchAId,
      query: '包装设备 越南',
      sourceMode: 'public_web',
      effectiveSource: 'public_web',
      fallbackReason: null,
      rawHitCount: 1,
      counts: {new_company: 1, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 0, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2026-12-28T09:00:00.000Z',
    },
    {
      id: batchBId,
      query: '精密零件 德国',
      sourceMode: 'public_web',
      effectiveSource: 'public_web',
      fallbackReason: null,
      rawHitCount: 2,
      counts: {new_company: 1, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 1, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2026-12-29T09:00:00.000Z',
    },
  ];

  const batchADetail = {
    ...batches[0],
    hits: [
      {
        id: 'hit-a-1', companyName: 'Hanoi Pack Ltd', domain: 'hanoipack.vn', email: 'sales@hanoipack.vn',
        country: '越南', url: 'https://hanoipack.vn', excerpt: 'Batch A company', lineRef: '官网',
        bucket: 'new_company', leadId: leadStaleId, crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: null,
      },
    ],
  };

  let batchBHitExcluded = {
    id: 'hit-b-ex-1', companyName: 'Berlin Precision GmbH', domain: 'berlin-prec.de', email: 'buy@berlin-prec.de',
    country: '德国', url: 'https://berlin-prec.de', excerpt: 'Excluded by rule in Batch B', lineRef: '官网',
    bucket: 'excluded', exclusionReason: '规则排除', hardExcluded: false, leadId: null, crmCustomerId: null,
    duplicateOf: null, restoredFromExcluded: false, audit: [], mapsReviews: [], mapsUrl: null,
  };
  const longScrapedExcerpt = Array.from(
    {length: 16},
    (_, i) => `Navigation Menu Item ${i + 1}: CNC Turning, Milling, Hydraulic Valves, Precision Shafts, ISO 9001 Industrial Supply Chain Catalogue`,
  ).join('\n\n');
  assert.ok(longScrapedExcerpt.length > 600, 'fixture excerpt must exceed 600 chars');

  const makeBatchBDetail = () => ({
    ...batches[1],
    counts: {
      ...batches[1].counts,
      new_company: batchBHitExcluded.bucket === 'new_company' ? 2 : 1,
      excluded: batchBHitExcluded.bucket === 'excluded' ? 1 : 0,
    },
    hits: [
      {
        id: 'hit-b-1', companyName: 'Munich Parts GmbH', domain: 'munichparts.de', email: 'info@munichparts.de',
        country: '德国', url: 'https://munichparts.de', excerpt: longScrapedExcerpt, lineRef: '官网导航全页',
        bucket: 'new_company', leadId: leadReadyId, crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: null,
      },
      batchBHitExcluded,
    ],
  });

  const leadStale = {
    id: leadStaleId, companyName: 'Munich Stale DNC GmbH', domain: 'stalednc.de', email: 'old@stalednc.de',
    country: '德国', sourceBatchId: batchBId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: true, outreachStatus: 'ready_for_manual_send',
    dimensions: {company_identity: 'verified', product_fit: 'pending', direct_import_signal: 'verified', contact_channel: 'verified'},
    outreachEligibility: {eligible: false, reason: '关键证据已撤销，产品匹配待核'},
  };
  const leadReady = {
    id: leadReadyId, companyName: 'Munich Parts GmbH', domain: 'munichparts.de', email: 'info@munichparts.de',
    country: '德国', sourceBatchId: batchBId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, outreachStatus: 'internal_draft',
    dimensions: {company_identity: 'verified', product_fit: 'verified', direct_import_signal: 'verified', contact_channel: 'verified'},
    outreachEligibility: {eligible: true, reason: null},
  };
  const leadBounced = {
    id: leadBouncedId, companyName: 'Hamburg Bounce GmbH', domain: 'hamburgbounce.de', email: 'bad@hamburgbounce.de',
    country: '德国', sourceBatchId: batchBId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, hasContacted: true, outreachStatus: 'sent',
    dimensions: {company_identity: 'verified', product_fit: 'verified', direct_import_signal: 'verified', contact_channel: 'verified'},
    outreachEligibility: {eligible: true, reason: null},
  };

  const allPassedGates = [
    {code: 'dnc', status: 'passed', reason: '未命中禁联名单'},
    {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
    {code: 'unsubscribed_or_refused', status: 'passed', reason: '无退订或拒联记录'},
    {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
    {code: 'dossier_not_eligible', status: 'passed', reason: '背调四维均已核实'},
    {code: 'evidence_revoked', status: 'passed', reason: '无关键证据撤销记录'},
    {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
    {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
    {code: 'missing_recipient_or_email', status: 'passed', reason: '收件人和邮箱已核对'},
  ];

  const draftStale = {
    id: 'draft-r1-stale', leadId: leadStaleId, senderCompanyId: companyId, recipientName: 'Herr Schmidt', recipientEmail: 'old@stalednc.de',
    modelSubject: 'CNC Parts', modelBody: 'Hello', editedSubject: 'CNC Parts', editedBody: 'Hello',
    status: 'ready_for_manual_send', senderEmail: '', mailChannel: '', providerMessageId: null, providerThreadId: null,
    sentAt: null, sendError: null, invalidatedReason: null, version: 1, createdAt: nowIso, updatedAt: nowIso,
    lead: leadReady,
    gates: allPassedGates,
  };
  const draftReady = {
    id: 'draft-r1-ready', leadId: leadReadyId, senderCompanyId: companyId, recipientName: 'Frau Weber', recipientEmail: 'info@munichparts.de',
    modelSubject: 'Precision Parts', modelBody: 'Hello', editedSubject: 'Precision Parts', editedBody: 'Hello',
    status: 'internal_draft', senderEmail: '', mailChannel: '', providerMessageId: null, providerThreadId: null,
    sentAt: null, sendError: null, invalidatedReason: null, version: 1, createdAt: nowIso, updatedAt: nowIso,
    lead: leadReady,
    gates: allPassedGates,
  };

  const mailbox = {
    id: 'mb-r1', companyId, mailChannel: 'gmail_oauth', senderEmail: 'sales@company.test',
    displayName: 'Sales', status: 'active', connectedAt: nowIso, updatedAt: nowIso,
  };

  let failOutreach = false;
  let failFollowups = false;
  let analyticsWithBounce = true;
  const requestedBatchDetails = [];
  const exclusionOps = [];

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), companyId);

  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});
    if (pathname === '/api/prospecting/workspace') return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches, mailbox, mailboxError: null}});
    if (pathname === '/api/prospecting/leads') return route.fulfill({json: [leadStale, leadReady, leadBounced]});
    if (pathname === '/api/prospecting/outreach') {
      if (failOutreach) return route.fulfill({status: 500, json: {error: 'outreach unavailable'}});
      return route.fulfill({json: [draftStale, draftReady]});
    }
    if (pathname === '/api/prospecting/followups') {
      if (failFollowups) return route.fulfill({status: 500, json: {error: 'followups unavailable'}});
      return route.fulfill({json: {followups: [], logs: [{id: 'log-b-1', leadId: leadBouncedId, draftId: null, opId: 'op-b-1', eventKind: 'bounced', contactEmail: leadBounced.email, occurredAt: nowIso, createdAt: nowIso}]}});
    }
    if (pathname === '/api/prospecting/analytics') {
      return route.fulfill({
        json: {
          totalLeads: 3, draftCount: 2, sentCount: 1, unbouncedCount: 0, repliedCount: 0,
          bouncedCount: analyticsWithBounce ? 1 : 0, unsubscribedCount: 1, replyRate: 0,
          repliedLeads: [],
          bouncedLeads: analyticsWithBounce ? [{leadId: leadBouncedId, companyName: leadBounced.companyName, email: leadBounced.email, occurredAt: nowIso}] : [],
          recentLogs: [],
        },
      });
    }
    if (pathname === `/api/prospecting/batches/${batchAId}`) {
      requestedBatchDetails.push(batchAId);
      return route.fulfill({json: batchADetail});
    }
    if (pathname === `/api/prospecting/batches/${batchBId}`) {
      requestedBatchDetails.push(batchBId);
      return route.fulfill({json: makeBatchBDetail()});
    }
    if (pathname === `/api/prospecting/batches/${batchBId}/hits/${batchBHitExcluded.id}/restore` && req.method() === 'POST') {
      exclusionOps.push({batchId: batchBId, hitId: batchBHitExcluded.id, action: 'restore'});
      batchBHitExcluded = {...batchBHitExcluded, bucket: 'new_company', restoredFromExcluded: true};
      return route.fulfill({json: makeBatchBDetail()});
    }
    if (pathname === `/api/prospecting/batches/${batchBId}/hits/${batchBHitExcluded.id}/undo` && req.method() === 'POST') {
      exclusionOps.push({batchId: batchBId, hitId: batchBHitExcluded.id, action: 'undo'});
      batchBHitExcluded = {...batchBHitExcluded, bucket: 'excluded', restoredFromExcluded: false};
      return route.fulfill({json: makeBatchBDetail()});
    }
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // 1. BLOCKER 1 + Polish guards: single controlled batch select (no duplicate #prospecting-batch-select or 8-radio bar), 600+ char excerpt clamped <=110px row height, full excerpt in detail modal
  await page.goto('https://vela.test/prospecting/leads');
  await page.locator('.pr-batch-summary-card h2', {hasText: '包装设备 越南'}).waitFor();
  assert.equal(await page.locator('.prospecting-batch-builder').count(), 0, 'legacy 8-button builder bar must not render in Search Hub');
  assert.equal(await page.locator('.prospecting-mode-seg').count(), 0, 'legacy source mode radio strip must not render in Search Hub');
  assert.equal(await page.locator('#prospecting-batch-select').count(), 0, 'duplicate batch select must not render in Search Hub');
  assert.equal(await page.locator('select[aria-label="当前任务"]').count(), 1, 'only top bar batch select should exist');

  await page.getByLabel('当前任务').selectOption(batchBId);
  await page.locator('.pr-batch-summary-card h2', {hasText: '精密零件 德国'}).waitFor();
  assert.ok(requestedBatchDetails.includes(batchBId), 'switching to Batch B must request Batch B detail');
  await page.getByText('Berlin Precision GmbH').waitFor();

  // 600+ char multi-line excerpt must stay clamped to <=110px row height, while clicking opens full excerpt detail modal
  const longRow = page.locator('tr[data-candidate-hit="hit-b-1"]');
  await longRow.waitFor();
  const longRowBox = await longRow.boundingBox();
  assert.ok(longRowBox && longRowBox.height <= 110, `600+ char excerpt row must stay compact (<=110px), got ${longRowBox?.height}`);
  await longRow.locator('.pr-cell-btn').first().click();
  const detailDialog = page.getByRole('dialog', {name: 'Munich Parts GmbH'});
  await detailDialog.waitFor();
  await detailDialog.getByText(/Navigation Menu Item 16/).waitFor();
  await page.keyboard.press('Escape');
  await detailDialog.waitFor({state: 'detached'});

  await page.getByRole('button', {name: '移回新增'}).click();
  await page.waitForTimeout(80);
  assert.deepEqual(exclusionOps.at(-1), {batchId: batchBId, hitId: 'hit-b-ex-1', action: 'restore'});
  // Undo so Batch B still has an excluded hit for Step 1 Toast undo test below
  await page.getByRole('button', {name: '撤销'}).first().click();
  await page.waitForTimeout(80);
  assert.deepEqual(exclusionOps.at(-1), {batchId: batchBId, hitId: 'hit-b-ex-1', action: 'undo'});
  await page.locator('.pr-batch-summary-card').getByRole('button', {name: '进入自动流'}).click();
  await page.waitForURL(new RegExp(`/prospecting/flow\\?batch=${batchBId}`));

  // 2. NIT + B05: Batch B (监控中) lands directly on Step 5; switching to Step 1 restore triggers Toast with Undo button bound to original (batchBId, hitId)
  await page.locator('[data-autoflow-workspace="true"]').waitFor();
  await page.locator('[data-flow-step="5"][aria-pressed="true"]').waitFor();
  await page.locator('[data-flow-step="1"]').click();
  await page.getByRole('button', {name: '捞回新增'}).click();
  const undoToastBtn = page.locator('.toast').getByRole('button', {name: '撤销'});
  await undoToastBtn.waitFor();
  await undoToastBtn.click();
  await page.waitForTimeout(80);
  assert.deepEqual(exclusionOps.at(-1), {batchId: batchBId, hitId: 'hit-b-ex-1', action: 'undo'});

  // 3. BLOCKER 2: Live lead state overrides stale all-passed draft.gates + outreach failure disables Step 4 send/finalize/checkbox with Retry
  await page.locator('[data-flow-step="4"]').click();
  const staleCard = page.locator(`[data-flow-send-lead="${leadStaleId}"]`);
  const readyCard = page.locator(`[data-flow-send-lead="${leadReadyId}"]`);
  await staleCard.waitFor();
  assert.equal(await staleCard.locator('[data-flow-gate-code="dnc"][data-flow-gate-status="blocked"]').count(), 1);
  assert.equal(await staleCard.locator('[data-flow-gate-code="dossier_not_eligible"][data-flow-gate-status="blocked"]').count(), 1);
  assert.equal(await staleCard.getByRole('button', {name: '登记为已手工联系'}).isDisabled(), true);
  assert.equal(await readyCard.getByRole('button', {name: '通过门禁并定稿'}).isDisabled(), false);

  failOutreach = true;
  await page.getByRole('button', {name: '刷新'}).click();
  await page.locator('[data-flow-send-error="true"]').waitFor();
  assert.equal(await readyCard.getByRole('button', {name: '通过门禁并定稿'}).isDisabled(), true);
  assert.equal(await readyCard.locator('input[type="checkbox"]').isDisabled(), true);
  assert.equal(await readyCard.getByRole('button', {name: '确认发送此封'}).isDisabled(), true);

  failOutreach = false;
  await page.locator('[data-flow-send-error="true"]').getByRole('button', {name: '重试'}).click();
  await page.locator('[data-flow-send-error="true"]').waitFor({state: 'detached'});
  assert.equal(await readyCard.getByRole('button', {name: '通过门禁并定稿'}).isDisabled(), false);

  // 4. BLOCKER 3: Only followups fails -> never display deterministic '0 家' bounced or '尚未排定', preserve analytics.bouncedLeads & show Retry
  failFollowups = true;
  await page.locator('[data-flow-step="5"]').click();
  await page.getByRole('button', {name: '刷新'}).click();
  await page.locator('[data-flow-monitor-error="true"]').waitFor();
  const bouncedText1 = await page.locator('[data-flow-monitor-bounced="true"]').textContent();
  assert.notEqual(bouncedText1?.trim(), '0 家');
  assert.match(bouncedText1 || '', /至少 1 家/);
  const bouncedRow = page.locator(`[data-flow-monitor-lead="${leadBouncedId}"]`);
  assert.match((await bouncedRow.textContent()) || '', /硬退信/);
  const normalRow = page.locator(`[data-flow-monitor-lead="${leadReadyId}"]`);
  assert.equal(await normalRow.locator('[data-flow-monitor-status="unavailable"]').count(), 1);
  assert.equal((await normalRow.textContent())?.includes('尚未排定'), false);

  // When analytics also has 0 bounced and followups fails -> show '—（跟进数据暂不可用）' instead of '0 家'
  analyticsWithBounce = false;
  await page.locator('[data-flow-monitor-error="true"]').getByRole('button', {name: '重试'}).click();
  await page.locator('[data-flow-monitor-bounced="true"]', {hasText: '—（跟进数据暂不可用）'}).waitFor();

  // Recovery when followups succeeds
  failFollowups = false;
  analyticsWithBounce = true;
  await page.locator('[data-flow-monitor-error="true"]').getByRole('button', {name: '重试'}).click();
  await page.locator('[data-flow-monitor-error="true"]').waitFor({state: 'detached'});
  await page.locator('[data-flow-monitor-bounced="true"]', {hasText: /^1 家$/}).waitFor();
});

test('Prospecting Astra Ultra B01-B17 regressions: empty-batch isolation, version-bound send confirm, sending lock, workspace 500 brake, URL/alias sync, followups failure, batch detail failure, draft persistence, narrow jobgrid, long-text overflow, multi-channel row height & active segment hover', async context => {
  const nowIso = '2026-12-31T08:00:00.000Z';
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const batchEmptyId = 'ba100001-1111-4111-8111-111111111111';
  const batchMainId = 'bb100002-2222-4222-8222-222222222222';
  const leadReadyId = 'la100001-1111-4111-8111-111111111111';
  const leadSendingId = 'la100002-2222-4222-8222-222222222222';
  const leadReviewId = 'la100003-3333-4333-8333-333333333333';

  const longUnbrokenQuery = 'IndustrialAutomationHydraulicPrecisionValvesAndPackagingEquipmentDistributorsInHoChiMinhCityVietnamSoutheastAsiaWholesaleSupplyChainB2B2027UltraLongQueryStringWithoutAnySpacesAtAll';
  assert.ok(longUnbrokenQuery.length >= 180);
  const spacelessExcerpt = 'A'.repeat(640);

  const batches = [
    {
      id: batchEmptyId,
      query: longUnbrokenQuery,
      sourceMode: 'public_web',
      effectiveSource: 'public_web',
      fallbackReason: null,
      rawHitCount: 1,
      counts: {new_company: 0, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 1, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2026-12-29T09:00:00.000Z',
    },
    {
      id: batchMainId,
      query: '精密零件 德国',
      sourceMode: 'public_web',
      effectiveSource: 'public_web',
      fallbackReason: null,
      rawHitCount: 2,
      counts: {new_company: 2, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 0, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2026-12-28T09:00:00.000Z',
    },
  ];

  const batchEmptyDetail = {
    ...batches[0],
    hits: [
      {
        id: 'hit-empty-1',
        companyName: 'UltraLongUnbrokenEnterpriseSupplyChainCorporationInternationalHoldingsLimitedVietnamBranch2027',
        domain: 'verylongsubdomain.industrial-automation-distributors-vietnam.example.com',
        email: 'procurement.department.international@industrial-automation-vietnam.example.com',
        phone: '+84-28-3822-9999-ext-405',
        whatsapp: '+8490123456789',
        contactPerson: 'Nguyen Van Minh',
        country: '越南',
        url: 'https://industrial-automation-vietnam.example.com/catalogue',
        excerpt: spacelessExcerpt,
        lineRef: '官网目录',
        bucket: 'new_company',
        leadId: leadReviewId,
        crmCustomerId: null,
        duplicateOf: null,
        restoredFromExcluded: true,
        audit: [],
        mapsReviews: [],
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=UltraLong',
      },
    ],
  };

  const batchMainDetail = {
    ...batches[1],
    hits: [
      {
        id: 'hit-main-1', companyName: 'Munich Parts GmbH', domain: 'munichparts.de', email: 'info@munichparts.de',
        country: '德国', url: 'https://munichparts.de', excerpt: 'Precision CNC distributor', lineRef: '官网',
        bucket: 'new_company', leadId: leadReadyId, crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: null,
      },
      {
        id: 'hit-main-2', companyName: 'Stuttgart Valve AG', domain: 'stuttgartvalve.de', email: 'buy@stuttgartvalve.de',
        country: '德国', url: 'https://stuttgartvalve.de', excerpt: 'Hydraulic valve buyer', lineRef: '官网',
        bucket: 'new_company', leadId: leadSendingId, crmCustomerId: null, duplicateOf: null, restoredFromExcluded: false,
        audit: [], mapsReviews: [], mapsUrl: null,
      },
    ],
  };

  const leadReady = {
    id: leadReadyId, companyName: 'Munich Parts GmbH', domain: 'munichparts.de', email: 'info@munichparts.de',
    country: '德国', sourceBatchId: batchMainId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, hasContacted: true, outreachStatus: 'internal_draft',
    dimensions: {company_identity: 'verified', product_fit: 'verified', direct_import_signal: 'verified', contact_channel: 'verified'},
    outreachEligibility: {eligible: true, reason: null},
  };
  const leadSending = {
    id: leadSendingId, companyName: 'Stuttgart Valve AG', domain: 'stuttgartvalve.de', email: 'buy@stuttgartvalve.de',
    country: '德国', sourceBatchId: batchMainId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, hasContacted: false, outreachStatus: 'sending',
    dimensions: {company_identity: 'verified', product_fit: 'verified', direct_import_signal: 'verified', contact_channel: 'verified'},
    outreachEligibility: {eligible: true, reason: null},
  };
  const leadReview = {
    id: leadReviewId, companyName: 'Berlin Review GmbH', domain: 'berlinreview.de', email: '',
    country: '德国', sourceBatchId: batchMainId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, hasContacted: false, outreachStatus: null,
    dimensions: {company_identity: 'verified', product_fit: 'pending', direct_import_signal: 'not_found', contact_channel: 'not_found'},
    outreachEligibility: {eligible: false, reason: '产品匹配待核'},
  };

  const allPassedGates = [
    {code: 'dnc', status: 'passed', reason: '未命中禁联名单'},
    {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
    {code: 'unsubscribed_or_refused', status: 'passed', reason: '无退订或拒联记录'},
    {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
    {code: 'dossier_not_eligible', status: 'passed', reason: '背调四维均已核实'},
    {code: 'evidence_revoked', status: 'passed', reason: '无关键证据撤销记录'},
    {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
    {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
    {code: 'missing_recipient_or_email', status: 'passed', reason: '收件人和邮箱已核对'},
  ];

  let draftVersion = 1;
  const makeDraftReady = () => ({
    id: 'draft-astra-ready', leadId: leadReadyId, senderCompanyId: companyId, recipientName: 'Frau Weber', recipientEmail: 'info@munichparts.de',
    modelSubject: `Subject v${draftVersion}`, modelBody: `Body preview version ${draftVersion} for Munich Parts`,
    editedSubject: `Subject v${draftVersion}`, editedBody: `Body preview version ${draftVersion} for Munich Parts`,
    status: 'internal_draft', senderEmail: '', mailChannel: '', providerMessageId: null, providerThreadId: null,
    sentAt: null, sendError: null, invalidatedReason: null, version: draftVersion, createdAt: nowIso, updatedAt: nowIso,
    lead: leadReady,
    gates: allPassedGates,
  });
  const draftSending = {
    id: 'draft-astra-sending', leadId: leadSendingId, senderCompanyId: companyId, recipientName: 'Herr Klein', recipientEmail: 'buy@stuttgartvalve.de',
    modelSubject: 'Valve Quote', modelBody: 'Sending body', editedSubject: 'Valve Quote', editedBody: 'Sending body',
    status: 'sending', pendingSendOpId: 'op-sending-1', senderEmail: 'sales@company.test', mailChannel: 'gmail_oauth',
    providerMessageId: null, providerThreadId: null, sentAt: null, sendError: null, invalidatedReason: null,
    version: 1, createdAt: nowIso, updatedAt: nowIso,
    lead: leadSending,
    gates: allPassedGates,
  };

  const mailbox = {
    id: 'mb-astra', companyId, mailChannel: 'gmail_oauth', senderEmail: 'sales@company.test',
    displayName: 'Sales', status: 'active', connectedAt: nowIso, updatedAt: nowIso,
  };

  let failWorkspace = false;
  let failFollowups = true;
  let failMainBatchDetail = false;
  let batchCreateCalls = 0;

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), companyId);

  await page.route('**/*', route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});
    if (pathname === '/api/prospecting/workspace') {
      if (failWorkspace) return route.fulfill({status: 500, json: {error: 'workspace unavailable'}});
      return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches, mailbox, mailboxError: null}});
    }
    if (pathname === '/api/prospecting/leads') return route.fulfill({json: [leadReady, leadSending, leadReview]});
    if (pathname === '/api/prospecting/outreach') return route.fulfill({json: [makeDraftReady(), draftSending]});
    if (pathname === '/api/prospecting/followups') {
      if (failFollowups) return route.fulfill({status: 500, json: {error: 'followups unavailable'}});
      return route.fulfill({json: {followups: [], logs: [{id: 'log-1', leadId: leadReadyId, draftId: 'draft-astra-ready', opId: 'op-1', eventKind: 'auto_sent', contactEmail: leadReady.email, occurredAt: nowIso, createdAt: nowIso}]}});
    }
    if (pathname === '/api/prospecting/analytics') {
      return route.fulfill({json: {totalLeads: 3, draftCount: 2, sentCount: 1, unbouncedCount: 1, repliedCount: 0, bouncedCount: 0, unsubscribedCount: 0, replyRate: 0, repliedLeads: [], bouncedLeads: [], recentLogs: []}});
    }
    if (pathname === `/api/prospecting/batches/${batchEmptyId}`) return route.fulfill({json: batchEmptyDetail});
    if (pathname === `/api/prospecting/batches/${batchMainId}`) {
      if (failMainBatchDetail) return route.fulfill({status: 500, json: {error: 'batch detail unavailable'}});
      return route.fulfill({json: batchMainDetail});
    }
    if (pathname === '/api/prospecting/batches' && req.method() === 'POST') {
      batchCreateCalls += 1;
      return route.fulfill({status: 201, json: batchMainDetail});
    }
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // B06 (stale ?batch= on overview falls back to all tasks, not empty state) + B09 (followups 500 disables due KPI/priority & shows trend error)
  await page.goto('https://vela.test/prospecting?batch=nonexistent-batch-id');
  await page.locator('[data-bi-kpi="candidates"]').waitFor();
  assert.equal(await page.locator('[data-bi-kpi="candidates"] b').textContent(), '3');
  assert.equal(await page.locator('[data-bi-kpi="due"]').isDisabled(), true, 'B09: due KPI must be disabled when followups fails');
  assert.equal(await page.locator('[data-bi-priority="due"]').isDisabled(), true, 'B09: due priority must be disabled when followups fails');
  await page.locator('[data-bi-trend-error="true"]').waitFor();

  // Recover followups -> B08 priority 'review' drilldown matches exact cohort count (1)
  failFollowups = false;
  await page.locator('[data-bi-trend-error="true"]').getByRole('button', {name: '重试'}).click();
  await page.locator('[data-bi-trend="true"]').waitFor();
  await page.locator('[data-bi-priority="review"]').click();
  const drillDialog = page.getByRole('dialog');
  await drillDialog.waitFor();
  await drillDialog.getByText('Berlin Review GmbH').waitFor();
  assert.equal(await drillDialog.locator('[data-drilldown-lead]').count(), 1, 'B08: review drilldown must show exact cohort lead count');
  await page.keyboard.press('Escape');
  await drillDialog.waitFor({state: 'detached'});

  // B17: Hovering active segmented button in .pr-tabset preserves --brand text & --surface bg
  const activeTabBtn = page.locator('.pr-tabset button[aria-pressed="true"]').first();
  await activeTabBtn.hover();
  const hoverStyles = await activeTabBtn.evaluate(el => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--brand)';
    probe.style.backgroundColor = 'var(--surface)';
    document.body.appendChild(probe);
    const p = getComputedStyle(probe);
    const s = getComputedStyle(el);
    const result = {color: s.color, bg: s.backgroundColor, brand: p.color, surface: p.backgroundColor};
    probe.remove();
    return result;
  });
  assert.equal(hoverStyles.color, hoverStyles.brand, 'B17: hovered active segment must keep --brand text');
  assert.equal(hoverStyles.bg, hoverStyles.surface, 'B17: hovered active segment must keep --surface bg');

  // B13: Structured new task modal blocks empty product keyword and focuses input without POST
  await page.getByRole('button', {name: '新建搜客任务'}).click();
  const newModal = page.getByRole('dialog', {name: '新建搜客任务'});
  await newModal.getByRole('button', {name: '结构化表单'}).click();
  await newModal.getByRole('button', {name: '开始搜客'}).click();
  await newModal.getByRole('alert').waitFor();
  assert.equal(batchCreateCalls, 0, 'B13: empty product must never fire POST /api/prospecting/batches');
  const focusedProduct = await page.evaluate(() => document.activeElement?.getAttribute('name'));
  assert.equal(focusedProduct, 'product', 'B13: empty product submit must focus product input');
  await page.keyboard.press('Escape');
  await newModal.waitFor({state: 'detached'});

  // B05: Clicking '看监控' on monitored Batch B opens AutoFlow directly on Step 5
  await page.locator(`[data-bi-batch-id="${batchMainId}"]`).getByRole('button', {name: '看监控'}).click();
  await page.waitForURL(new RegExp(`/prospecting/flow\\?batch=${batchMainId}`));
  await page.locator('[data-flow-step="5"][aria-pressed="true"]').waitFor();
  assert.equal(await page.locator('select[aria-label="当前任务"]').count(), 1, 'N01: single topbar task selector on AutoFlow');

  // B07: Route alias /prospecting/auto highlights 自动流获客 in left sidebar
  await page.goto(`https://vela.test/prospecting/auto?batch=${batchEmptyId}`);
  await page.locator('[data-autoflow-workspace="true"]').waitFor();
  const activeSidebarLeaf = await page.locator('#app-sidebar a.sb-leaf.is-active').evaluate(el => ({
    text: el.textContent?.trim(),
    current: el.getAttribute('aria-current'),
  }));
  assert.equal(activeSidebarLeaf.text, '自动流获客', 'B07: /prospecting/auto must highlight 自动流获客');
  assert.equal(activeSidebarLeaf.current, 'page');

  // B01: Empty Batch A (0 matching active leads) in AutoFlow Steps 2-5 must show 0 leads from Batch B
  for (const stepNum of ['2', '3', '4', '5']) {
    await page.locator(`[data-flow-step="${stepNum}"]`).click();
    assert.equal(await page.getByText('Munich Parts GmbH').count(), 0, `B01: empty Batch A Step ${stepNum} must never leak Batch B leads`);
  }

  // B06: Switching batch in topbar select updates URL ?batch=
  // B10: When Batch B detail returns 500, Step 1 displays explicit error + Retry and Batch B summary count (2), NOT Batch A's (1)
  failMainBatchDetail = true;
  await page.getByLabel('当前任务').selectOption(batchMainId);
  await page.waitForURL(new RegExp(`batch=${batchMainId}`));
  await page.locator('[data-flow-step="1"]').click();
  await page.locator('[data-flow-step1-error="true"]').waitFor();
  const step1HeaderText = await page.locator('.pr-section-head .pr-count').first().textContent();
  assert.match(step1HeaderText || '', /2 条原始记录/, 'B10: failed Batch B detail must never show Batch A count');
  failMainBatchDetail = false;
  await page.locator('[data-flow-step1-error="true"]').getByRole('button', {name: '重试'}).click();
  await page.locator('[data-flow-step1-error="true"]').waitFor({state: 'detached'});

  // B12: Step 3 preserves unsaved draft across step switches & resets selection on batch switch
  await page.locator('[data-flow-step="3"]').click();
  const readyEditorCard = page.locator(`[data-flow-draft-lead="${leadReadyId}"]`);
  await readyEditorCard.waitFor();
  await readyEditorCard.locator('input[type="checkbox"]').check();
  await readyEditorCard.getByRole('button', {name: '编辑草稿'}).click();
  await readyEditorCard.getByLabel('主题').fill('UNSAVED EDIT B12');
  await page.locator('[data-flow-step="2"]').click();
  await page.locator('[data-flow-step="3"]').click();
  await readyEditorCard.getByText('有未保存修改').waitFor();
  await readyEditorCard.getByRole('button', {name: '编辑草稿'}).click();
  assert.equal(await readyEditorCard.getByLabel('主题').inputValue(), 'UNSAVED EDIT B12', 'B12: unsaved subject must persist across step switches');
  // Switching to empty batch clears ghost selection count
  await page.getByLabel('当前任务').selectOption(batchEmptyId);
  await page.locator('[data-flow-step="3"]').click();
  const genBtnText = await page.getByRole('button', {name: /批量生成草稿/}).textContent();
  assert.equal((genBtnText || '').includes('1'), false, 'B12: batch switch must clear previous batch selection count');
  assert.equal(await page.getByRole('button', {name: /批量生成草稿/}).isDisabled(), true);

  // Switch back to Batch B -> Step 4 checks B02 (body preview + version-bound confirmation), B03 (sending lock), B04 (workspace 500 brake)
  await page.getByLabel('当前任务').selectOption(batchMainId);
  await page.locator('[data-flow-step="4"]').click();
  const readySendCard = page.locator(`[data-flow-send-lead="${leadReadyId}"]`);
  const sendingCard = page.locator(`[data-flow-send-lead="${leadSendingId}"]`);
  await readySendCard.waitFor();

  // B03: sending draft is locked with pending receipt alert
  await sendingCard.locator('[data-flow-pending-lock="true"]').waitFor();
  assert.equal(await sendingCard.getByRole('button', {name: '确认发送此封'}).count(), 0);
  assert.equal(await sendingCard.getByRole('button', {name: '通过门禁并定稿'}).count(), 0);

  // B02: body preview shows v1, checkbox enables send, bumping to v2 + refresh resets confirmation
  await readySendCard.locator('[data-flow-body-preview="draft-astra-ready"]').getByText('Body preview version 1').waitFor();
  const confirmCb = readySendCard.locator('input[type="checkbox"]');
  const sendBtn = readySendCard.getByRole('button', {name: '确认发送此封'});
  assert.equal(await sendBtn.isDisabled(), true);
  await confirmCb.check();
  assert.equal(await sendBtn.isDisabled(), false);
  draftVersion = 2;
  await page.getByRole('button', {name: '刷新'}).click();
  await readySendCard.locator('[data-flow-body-preview="draft-astra-ready"]').getByText('Body preview version 2').waitFor();
  assert.equal(await confirmCb.isChecked(), false, 'B02: version bump must invalidate previous confirmation checkbox');
  assert.equal(await sendBtn.isDisabled(), true, 'B02: send button must re-disable after version bump');

  // B04: workspace 500 disables mailbox confirm & send and shows explicit alert + Retry
  failWorkspace = true;
  await page.getByRole('button', {name: '刷新'}).click();
  await page.locator('[data-flow-workspace-error="true"]').waitFor();
  assert.equal(await confirmCb.isDisabled(), true, 'B04: workspace 500 must disable mailbox confirm checkbox');
  assert.equal(await sendBtn.isDisabled(), true, 'B04: workspace 500 must disable mailbox send button');
  failWorkspace = false;
  await page.locator('[data-flow-workspace-error="true"]').getByRole('button', {name: '重试'}).click();
  await page.locator('[data-flow-workspace-error="true"]').waitFor({state: 'detached'});

  // B15 + B16: Search Hub long unbroken query, multi-channel long hit <= 110px row height, HitDetailModal zero overflow
  await page.goto(`https://vela.test/prospecting/leads?batch=${batchEmptyId}`);
  await page.locator('tr[data-candidate-hit="hit-empty-1"]').waitFor();
  const multiRow = page.locator('tr[data-candidate-hit="hit-empty-1"]');
  const multiBox = await multiRow.boundingBox();
  assert.ok(multiBox && multiBox.height <= 110, `B16: multi-channel hit row height must be <=110px, got ${multiBox?.height}`);
  const summaryOverflow = await page.locator('.pr-batch-summary-card').evaluate(el => el.scrollWidth - el.clientWidth);
  assert.ok(summaryOverflow <= 1, `B15: batch summary card overflow=${summaryOverflow}`);

  await multiRow.locator('.pr-cell-btn').first().click();
  const hitModal = page.locator('.pr-hit-detail-modal');
  await hitModal.waitFor();
  const modalOverflow = await hitModal.evaluate(el => {
    const pre = el.querySelector('.pr-excerpt-scroll');
    return {
      modal: el.scrollWidth - el.clientWidth,
      pre: pre ? pre.scrollWidth - pre.clientWidth : 0,
    };
  });
  assert.ok(modalOverflow.modal <= 1 && modalOverflow.pre <= 1, `B15: HitDetailModal overflow=${JSON.stringify(modalOverflow)}`);
  await page.keyboard.press('Escape');
  await hitModal.waitFor({state: 'detached'});

  // B14 + B15: 768px & 390px compact jobgrid headers & actions stay on same row + 0 page horizontal overflow
  for (const vp of [{width: 768, height: 900}, {width: 390, height: 844}]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(80);
    const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(pageOverflow, 0, `B15: ${vp.width}px page overflow=${pageOverflow}`);
    const jobgridCheck = await page.locator('.pr-jobgrid-compact').evaluate(grid => {
      const ths = Array.from(grid.querySelectorAll('.pr-tr.pr-th > span')).filter(el => getComputedStyle(el).display !== 'none');
      const ys = ths.map(el => Math.round(el.getBoundingClientRect().y));
      const maxThDelta = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
      const firstRow = grid.querySelector('.pr-tr:not(.pr-th)');
      const firstName = firstRow?.querySelector('.pr-label')?.getBoundingClientRect();
      const firstBtn = firstRow?.querySelector('button.pr-go')?.getBoundingClientRect();
      const actionDelta = firstName && firstBtn ? Math.abs((firstBtn.top + firstBtn.height / 2) - (firstName.top + firstName.height / 2)) : 999;
      return {visibleCols: ths.length, maxThDelta, actionDelta};
    });
    assert.equal(jobgridCheck.visibleCols, 3, `B14: ${vp.width}px compact jobgrid must show 3 aligned columns`);
    assert.ok(jobgridCheck.maxThDelta <= 4, `B14: ${vp.width}px compact jobgrid headers wrapped (delta=${jobgridCheck.maxThDelta})`);
    assert.ok(jobgridCheck.actionDelta <= 12, `B14: ${vp.width}px compact jobgrid action button dropped row (delta=${jobgridCheck.actionDelta})`);
  }
});

test('Prospecting Astra Ultra R2 regressions (R2-1 to R2-6): pending/error scope isolation, draft-from-scratch, goBack batch reset, version-conflict & saving lock, bounced 500 disable, and 390px long-subject preview', async context => {
  const nowIso = '2026-12-31T08:00:00.000Z';
  const data = qaWorkspace();
  const companyId = data.companies[0].id;
  const batchAId = 'ba200001-1111-4111-8111-111111111111';
  const batchBId = 'bb200002-2222-4222-8222-222222222222';
  const leadFreshId = 'lb200001-1111-4111-8111-111111111111';
  const leadNoEmailId = 'lb200002-2222-4222-8222-222222222222';
  const leadSendingId = 'lb200003-3333-4333-8333-333333333333';

  const longSubject96 = 'PrecisionHydraulicValveAssemblyDistributorInquiryForSoutheastAsiaIndustrialSupplyChainPartners96';
  assert.equal(longSubject96.length, 96);

  const batches = [
    {
      id: batchAId,
      query: '空批次任务 A',
      sourceMode: 'public_web',
      effectiveSource: 'public_web',
      fallbackReason: null,
      rawHitCount: 0,
      counts: {new_company: 0, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 0, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2026-12-29T09:00:00.000Z',
    },
    {
      id: batchBId,
      query: '德国液压阀 B',
      sourceMode: 'public_web',
      effectiveSource: 'public_web',
      fallbackReason: null,
      rawHitCount: 2,
      counts: {new_company: 2, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 0, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2026-12-28T09:00:00.000Z',
    },
  ];

  const leadFresh = {
    id: leadFreshId, companyName: 'Munich Fresh Valve GmbH', domain: 'munichfresh.de', email: 'buy@munichfresh.de',
    country: '德国', sourceBatchId: batchBId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, hasContacted: false, outreachStatus: null,
    dimensions: {company_identity: 'verified', product_fit: 'verified', direct_import_signal: 'verified', contact_channel: 'verified'},
    outreachEligibility: {eligible: true, reason: null},
  };
  const leadNoEmail = {
    id: leadNoEmailId, companyName: 'Dresden NoEmail GmbH', domain: 'dresdennoemail.de', email: '',
    country: '德国', sourceBatchId: batchBId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, hasContacted: false, outreachStatus: null,
    dimensions: {company_identity: 'verified', product_fit: 'verified', direct_import_signal: 'verified', contact_channel: 'not_found'},
    outreachEligibility: {eligible: false, reason: '联系方式未查到'},
  };
  const leadSending = {
    id: leadSendingId, companyName: 'Stuttgart Sending AG', domain: 'stuttgartsending.de', email: 'ops@stuttgartsending.de',
    country: '德国', sourceBatchId: batchBId, sourceTypes: ['public_web'], crmCustomerId: null,
    linkedCrmCustomerId: null, linkedCrm: null, convertedAt: null, dossierUpdatedAt: nowIso,
    status: 'active', dnc: false, hasContacted: false, outreachStatus: 'sending',
    dimensions: {company_identity: 'verified', product_fit: 'verified', direct_import_signal: 'verified', contact_channel: 'verified'},
    outreachEligibility: {eligible: true, reason: null},
  };

  const allPassedGates = [
    {code: 'dnc', status: 'passed', reason: '未命中禁联名单'},
    {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
    {code: 'unsubscribed_or_refused', status: 'passed', reason: '无退订或拒联记录'},
    {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
    {code: 'dossier_not_eligible', status: 'passed', reason: '背调四维均已核实'},
    {code: 'evidence_revoked', status: 'passed', reason: '无关键证据撤销记录'},
    {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
    {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
    {code: 'missing_recipient_or_email', status: 'passed', reason: '收件人和邮箱已核对'},
  ];

  const draftSending = {
    id: 'draft-r2-sending', leadId: leadSendingId, senderCompanyId: companyId, recipientName: 'Herr Klein', recipientEmail: 'ops@stuttgartsending.de',
    modelSubject: 'Valve Quote', modelBody: 'Sending body', editedSubject: 'Valve Quote', editedBody: 'Sending body',
    status: 'sending', pendingSendOpId: 'op-r2-sending-1', senderEmail: 'sales@company.test', mailChannel: 'gmail',
    providerMessageId: null, providerThreadId: null, sentAt: null, sendError: null, invalidatedReason: null,
    version: 1, createdAt: nowIso, updatedAt: nowIso, lead: leadSending, gates: allPassedGates,
  };

  let draftsList = [draftSending];
  let workspaceMode = 'delay'; // 'delay' | 'error' | 'ok'
  let releaseWorkspace = null;
  let holdSaveDraft = false;
  let releaseSaveDraft = null;
  let failFollowups = true;
  let failAnalytics = false;
  let analyticsBounced = [];
  const savedRequests = [];

  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  context.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(id => localStorage.setItem('trade-kit-current-company', id), companyId);

  await page.route('**/*', async route => {
    const req = route.request();
    const {pathname} = new URL(req.url());
    if (req.isNavigationRequest()) return route.fulfill({path: 'dist/index.html'});
    if (pathname.startsWith('/assets/')) return route.fulfill({path: join('dist/assets', basename(pathname))});
    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') return route.fulfill({status: 204});
    if (pathname === '/api/session') return route.fulfill({json: {configured: true, openAccess: false, standalone: false, user: {id: 'qa', role: 'admin', name: '测试员'}}});
    if (pathname === '/api/state' && req.method() === 'GET') return route.fulfill({json: {revision: 1, data}});
    if (pathname === '/api/bots/me') return route.fulfill({json: {pendingReviewCount: 0, policy: {enabled: false}, activeRun: null, killSwitch: {disabled: false, reason: ''}}});
    if (pathname === '/api/bots/workspace') return route.fulfill({json: {bots: [], chats: [], automations: []}});
    if (pathname === '/api/bots/chats/by-scope') return route.fulfill({json: {chat: null, messages: []}});
    if (pathname === '/api/crm/snapshot') return route.fulfill({json: makeBrowserCrmSnapshot([])});
    if (pathname === '/api/prospecting/workspace') {
      if (workspaceMode === 'delay') {
        await new Promise(resolve => { releaseWorkspace = resolve; });
      }
      if (workspaceMode === 'error') {
        return route.fulfill({status: 500, json: {error: 'workspace temporarily down'}});
      }
      return route.fulfill({json: {permissions: {canResearch: true, canProspect: true}, reports: [], batches, mailbox: null, mailboxError: null}});
    }
    if (pathname === '/api/prospecting/leads') return route.fulfill({json: [leadFresh, leadNoEmail, leadSending]});
    if (pathname === '/api/prospecting/outreach') return route.fulfill({json: draftsList});
    if (pathname === '/api/prospecting/followups') {
      if (failFollowups) return route.fulfill({status: 500, json: {error: 'followups down'}});
      return route.fulfill({json: {followups: [], logs: []}});
    }
    if (pathname === '/api/prospecting/analytics') {
      if (failAnalytics) return route.fulfill({status: 500, json: {error: 'analytics down'}});
      return route.fulfill({json: {totalLeads: 3, draftCount: draftsList.length, sentCount: 0, unbouncedCount: 0, repliedCount: 0, bouncedCount: analyticsBounced.length, unsubscribedCount: 0, replyRate: 0, repliedLeads: [], bouncedLeads: analyticsBounced, recentLogs: []}});
    }
    if (pathname === `/api/prospecting/batches/${batchAId}`) return route.fulfill({json: {...batches[0], hits: []}});
    if (pathname === `/api/prospecting/batches/${batchBId}`) return route.fulfill({json: {...batches[1], hits: []}});
    const saveMatch = pathname.match(/^\/api\/prospecting\/leads\/([^/]+)\/outreach\/draft$/);
    if (saveMatch && req.method() === 'POST') {
      const leadId = saveMatch[1];
      const body = req.postDataJSON();
      savedRequests.push({leadId, body});
      if (holdSaveDraft) {
        await new Promise(resolve => { releaseSaveDraft = resolve; });
      }
      const leadObj = [leadFresh, leadNoEmail, leadSending].find(l => l.id === leadId) || leadFresh;
      const prev = draftsList.find(d => d.leadId === leadId);
      const nextDraft = {
        id: prev?.id ?? `draft-${leadId}`,
        leadId,
        senderCompanyId: companyId,
        recipientName: body.recipientName ?? '',
        recipientEmail: body.recipientEmail ?? '',
        modelSubject: prev?.modelSubject ?? body.editedSubject ?? '',
        modelBody: prev?.modelBody ?? body.editedBody ?? '',
        editedSubject: body.editedSubject ?? '',
        editedBody: body.editedBody ?? '',
        status: 'internal_draft',
        senderEmail: '',
        mailChannel: '',
        providerMessageId: null,
        providerThreadId: null,
        sentAt: null,
        sendError: null,
        invalidatedReason: null,
        version: (prev?.version ?? 0) + 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        lead: leadObj,
        gates: allPassedGates,
      };
      draftsList = [...draftsList.filter(d => d.leadId !== leadId), nextDraft];
      return route.fulfill({json: nextDraft});
    }
    errors.push(`unexpected route: ${req.method()} ${pathname}`);
    return route.fulfill({status: 404, json: {error: 'unexpected'}});
  });

  // R2-1a: Delayed workspace on /prospecting/flow?batch=A must stay in pending scope with 0 Batch B leads & 0 write actions
  await page.goto(`https://vela.test/prospecting/flow?batch=${batchAId}`);
  await page.locator('[data-autoflow-scope="pending"]').waitFor();
  assert.equal(await page.getByText('Munich Fresh Valve GmbH').count(), 0, 'R2-1: pending workspace must never leak Batch B leads');
  assert.equal(await page.getByRole('button', {name: '通过门禁并定稿'}).count(), 0);
  // Release workspace -> resolves to empty Batch A with 0 Batch B cards
  workspaceMode = 'ok';
  releaseWorkspace();
  await page.locator('[data-autoflow-workspace="true"]').waitFor();
  await page.locator('[data-flow-step="4"]').click();
  assert.equal(await page.getByText('Munich Fresh Valve GmbH').count(), 0, 'R2-1: resolved empty Batch A must have 0 Batch B leads');

  // R2-1b: Initial workspace 500 on /prospecting/flow?batch=A must show error scope + Retry (0 Batch B leads), then recover on Retry
  workspaceMode = 'error';
  await page.goto(`https://vela.test/prospecting/flow?batch=${batchAId}`);
  await page.locator('[data-autoflow-scope="error"]').waitFor();
  assert.equal(await page.getByText('Munich Fresh Valve GmbH').count(), 0, 'R2-1: workspace 500 must never leak Batch B leads');
  assert.equal(await page.getByRole('button', {name: '通过门禁并定稿'}).count(), 0);
  workspaceMode = 'ok';
  await page.locator('[data-autoflow-scope="error"]').getByRole('button', {name: '重试'}).click();
  await page.locator('[data-autoflow-workspace="true"]').waitFor();
  assert.equal(await page.getByText('Munich Fresh Valve GmbH').count(), 0);

  // R2-2: Step 3 allows drafting from scratch (verified lead AND missing-email lead) while keeping sending draft locked
  await page.getByLabel('当前任务').selectOption(batchBId);
  await page.waitForURL(new RegExp(`batch=${batchBId}`));
  await page.locator('[data-flow-step="3"]').click();
  const freshRow = page.locator(`[data-flow-draft-lead="${leadFreshId}"]`);
  const noEmailRow = page.locator(`[data-flow-draft-lead="${leadNoEmailId}"]`);
  const sendingRow = page.locator(`[data-flow-draft-lead="${leadSendingId}"]`);
  await freshRow.waitFor();
  assert.equal(await freshRow.locator('input[type="checkbox"]').isDisabled(), false, 'R2-2: fresh lead without draft must be selectable');
  assert.equal(await freshRow.getByRole('button', {name: '起草开发信'}).isDisabled(), false, 'R2-2: fresh lead without draft must allow drafting');
  assert.equal(await noEmailRow.locator('input[type="checkbox"]').isDisabled(), false, 'R2-2: missing-email lead without draft must be selectable');
  assert.equal(await noEmailRow.getByRole('button', {name: '起草开发信'}).isDisabled(), false, 'R2-2: missing-email lead must allow saving internal draft');
  assert.equal(await sendingRow.locator('input[type="checkbox"]').isDisabled(), true, 'R2-2: sending draft must stay read-only');
  assert.equal(await sendingRow.getByRole('button', {name: '编辑草稿'}).isDisabled(), true, 'R2-2: sending draft edit button must stay disabled');

  // Draft from scratch for missing-email lead -> saves internal draft cleanly
  await noEmailRow.getByRole('button', {name: '起草开发信'}).click();
  await noEmailRow.getByLabel('主题').fill('Internal Draft No Email');
  await noEmailRow.getByLabel('正文').fill('Draft body without email');
  await noEmailRow.getByRole('button', {name: '保存内部草稿'}).click();
  await noEmailRow.getByRole('button', {name: '收起编辑器'}).click();
  await noEmailRow.getByRole('button', {name: '编辑草稿'}).waitFor();
  assert.equal(savedRequests.at(-1)?.leadId, leadNoEmailId);

  // Draft from scratch for fresh lead -> creates v1 with 96-char spaceless subject for R2-4 & R2-6
  await freshRow.getByRole('button', {name: '起草开发信'}).click();
  await freshRow.getByLabel('主题').fill(longSubject96);
  await freshRow.getByLabel('正文').fill('Initial body v1');
  await freshRow.getByRole('button', {name: '保存内部草稿'}).click();
  await freshRow.getByRole('button', {name: '对照模型初稿'}).waitFor();

  // R2-4a: External version upgrade while local edits exist -> keeps KEEP_ME and shows version-conflict alert with 采纳新版
  await freshRow.getByLabel('主题').fill('KEEP_ME');
  draftsList = draftsList.map(d =>
    d.leadId === leadFreshId ? {...d, version: d.version + 1, editedSubject: 'Remote Subject v2'} : d,
  );
  await page.getByRole('button', {name: '刷新'}).click();
  await freshRow.locator(`[data-flow-draft-conflict="${leadFreshId}"]`).waitFor();
  assert.equal(await freshRow.getByLabel('主题').inputValue(), 'KEEP_ME', 'R2-4: remote version upgrade must preserve local unsaved edit');
  await freshRow.locator(`[data-flow-draft-conflict="${leadFreshId}"]`).getByRole('button', {name: '采纳新版'}).click();
  assert.equal(await freshRow.getByLabel('主题').inputValue(), 'Remote Subject v2', 'R2-4: 采纳新版 adopts remote subject');

  // R2-4b: Delayed save locks editor inputs while in flight so edits cannot be silently dropped
  await freshRow.getByLabel('主题').fill(longSubject96);
  holdSaveDraft = true;
  await freshRow.getByRole('button', {name: '保存内部草稿'}).click();
  assert.equal(await freshRow.getByLabel('主题').isDisabled(), true, 'R2-4: subject input must be disabled while save is in flight');
  assert.equal(await freshRow.getByLabel('正文').isDisabled(), true, 'R2-4: body textarea must be disabled while save is in flight');
  holdSaveDraft = false;
  releaseSaveDraft();
  await page.locator(`[data-flow-draft-lead="${leadFreshId}"] button:has-text("保存内部草稿"):enabled`).waitFor();

  // R2-6: 390x844 Step 4 preview with 96-char spaceless Latin subject -> 0 horizontal overflow on preview, head, pr-app, root
  await page.locator('[data-flow-step="4"]').click();
  await page.setViewportSize({width: 390, height: 844});
  await page.waitForTimeout(80);
  const r26Overflow = await page.evaluate(leadId => {
    const card = document.querySelector(`[data-flow-send-lead="${leadId}"]`);
    const head = card?.querySelector('.pr-flow-item-head');
    const preview = card?.querySelector('[data-flow-body-preview]');
    const app = document.querySelector('.pr-app');
    return {
      preview: preview ? preview.scrollWidth - preview.clientWidth : -1,
      head: head ? head.scrollWidth - head.clientWidth : -1,
      app: app ? app.scrollWidth - app.clientWidth : -1,
      root: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  }, leadFreshId);
  assert.equal(r26Overflow.preview, 0, `R2-6: 390px preview overflow=${r26Overflow.preview}`);
  assert.equal(r26Overflow.head, 0, `R2-6: 390px card head overflow=${r26Overflow.head}`);
  assert.equal(r26Overflow.app, 0, `R2-6: 390px pr-app overflow=${r26Overflow.app}`);
  assert.equal(r26Overflow.root, 0, `R2-6: 390px root overflow=${r26Overflow.root}`);

  // R2-3: Browser goBack/goForward/reload consistency on /prospecting/leads and /prospecting/flow
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('https://vela.test/prospecting/leads');
  await page.locator('.pr-batch-summary-card h2', {hasText: '空批次任务 A'}).waitFor();
  assert.equal(await page.getByLabel('当前任务').inputValue(), batchAId);
  await page.getByLabel('当前任务').selectOption(batchBId);
  await page.waitForURL(new RegExp(`batch=${batchBId}`));
  await page.locator('.pr-batch-summary-card h2', {hasText: '德国液压阀 B'}).waitFor();
  await page.goBack();
  await page.waitForURL(/^https:\/\/vela\.test\/prospecting\/leads$/);
  await page.locator('.pr-batch-summary-card h2', {hasText: '空批次任务 A'}).waitFor();
  assert.equal(await page.getByLabel('当前任务').inputValue(), batchAId, 'R2-3: goBack on /leads must reset select to default Batch A');
  await page.reload();
  await page.locator('.pr-batch-summary-card h2', {hasText: '空批次任务 A'}).waitFor();
  assert.equal(await page.getByLabel('当前任务').inputValue(), batchAId);
  await page.goForward();
  await page.waitForURL(new RegExp(`batch=${batchBId}`));
  await page.locator('.pr-batch-summary-card h2', {hasText: '德国液压阀 B'}).waitFor();

  await page.goto('https://vela.test/prospecting/flow');
  await page.locator('.pr-heading-wrap h2', {hasText: '空批次任务 A'}).waitFor();
  await page.getByLabel('当前任务').selectOption(batchBId);
  await page.waitForURL(new RegExp(`batch=${batchBId}`));
  await page.locator('.pr-heading-wrap h2', {hasText: '德国液压阀 B'}).waitFor();
  await page.goBack();
  await page.waitForURL(/^https:\/\/vela\.test\/prospecting\/flow$/);
  await page.locator('.pr-heading-wrap h2', {hasText: '空批次任务 A'}).waitFor();
  assert.equal(await page.getByLabel('当前任务').inputValue(), batchAId, 'R2-3: goBack on /flow must reset select to default Batch A');

  // R2-5: Overview bounced button disabled when followups 500 & known bounced=0 (and when analytics also 500); enabled with '至少 1 家' when analytics has bouncedLeads
  failFollowups = true;
  failAnalytics = false;
  analyticsBounced = [];
  await page.goto('https://vela.test/prospecting');
  const bouncedBtn = page.locator('[data-bi-bounced="true"]');
  await bouncedBtn.waitFor();
  assert.equal(await bouncedBtn.isDisabled(), true, 'R2-5: bounced button must be disabled when followups 500 & known bounced=0');
  assert.match((await bouncedBtn.textContent()) || '', /—/);

  failAnalytics = true;
  await page.reload();
  await bouncedBtn.waitFor();
  assert.equal(await bouncedBtn.isDisabled(), true, 'R2-5: bounced button must stay disabled when both followups and analytics return 500');

  failAnalytics = false;
  analyticsBounced = [{leadId: leadFreshId, companyName: leadFresh.companyName, email: leadFresh.email, occurredAt: nowIso}];
  await page.reload();
  await bouncedBtn.waitFor();
  assert.equal(await bouncedBtn.isDisabled(), false, 'R2-5: bounced button stays enabled when analytics has known bounced leads');
  assert.match((await bouncedBtn.textContent()) || '', /至少 1 家/);
});
