import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  VelaBrowserManager,
  budgetSnapshotLines,
  checkChatAutomationGuardrails,
  diffSnapshotLines,
  validateBrowserUrl,
} from './vela-browser.mjs';
import {scanHostSkills} from './bot-skills.mjs';
import {resolveCapabilities} from './bot-capabilities.mjs';
import {openCoreHost} from './vela-core-host.mjs';

function browserSession(partition) {
  return {
    partition,
    getUserAgent: () => 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Vela/1 Chrome/149.0 Electron/45.7 Safari/537.36',
    setUserAgent(ua) { this.ua = ua; },
    setPermissionCheckHandler(fn) { this.check = fn; },
    setPermissionRequestHandler(fn) { this.ask = fn; },
    setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {},
  };
}

test('prospect MCP passes only granted tools and notifies after committed writes', async t => {
  const tools = ['summary','save_research','ingest_candidates','add_evidence','save_draft'].map(s => 'vela_prospect_'+s);
  const events = [];
  const host = await openCoreHost({
    input:{botId:'bot',coreGrants:{enabled:true,modules:{prospecting:true}}},signal:new AbortController().signal,
    account:{serverProof:() => ({})},origin:'https://vela.test',native:false,update:() => {},
    session:{fetch:async (url,{body}) => {
      if (url.endsWith('/open')) return Response.json({tools,writeMode:'direct',grantToken:'local'});
      const {tool,opId} = JSON.parse(body);
      return Response.json({result:{data:{}},receipt:tool && tool !== tools[0]
        ? {tool,opId,status:'committed',mutatedScopes:['prospecting']} : undefined});
    }},
    onWorkspaceMutated:event => events.push(event),
  });
  t.after(() => host.close());
  assert.deepEqual(host.definitions.map(t => t.name).sort(),[...tools].sort());
  const leadId = '11223344-1122-4123-8123-111122223333';
  const source = {url:'https://buyer.test',excerpt:'Buyer',lineRef:'L1'};
  const calls = [{},{productName:'pumps'},{query:'pumps',candidates:[{companyName:'Buyer',...source}]},
    {leadId,evidences:[{...source,dimensionKey:'company_identity',sourceKind:'public_web',verdict:'pending'}]},
    {leadId,editedSubject:'Pumps',editedBody:'Interested?'}];
  for (const [i,tool] of tools.entries()) await host.call(tool,tool,calls[i]);
  assert.deepEqual(events.map(e => e.tool),tools.slice(1));
  assert.ok(events.every(e => e.mutatedScopes.join() === 'prospecting'));
});

test('validateBrowserUrl permits external web origins and blocks loopback, metadata, and Vela origin', () => {
  assert.equal(validateBrowserUrl('https://www.alibaba.com/trade/search', ['https://vela.example.com']), 'https://www.alibaba.com/trade/search');
  assert.throws(() => validateBrowserUrl('file:///C:/Windows/win.ini'), /http/);
  assert.throws(() => validateBrowserUrl('http://127.0.0.1:5173/api/state'), /回环/);
  assert.throws(() => validateBrowserUrl('http://127.0.0.2/'), /回环/);
  assert.throws(() => validateBrowserUrl('http://sub.localhost:3000/'), /回环/);
  assert.throws(() => validateBrowserUrl('http://169.254.169.254/latest/meta-data/'), /元数据/);
  assert.throws(() => validateBrowserUrl('https://vela.example.com/settings', ['https://vela.example.com']), /Vela 自身/);
});

test('snapshot budgeting preserves element ref and delta reports unchanged/added/removed lines', () => {
  const longLine = 'button "' + 'A'.repeat(260) + '" [ref=e42]';
  const budgeted = budgetSnapshotLines([longLine], true);
  assert.equal(budgeted.lines.length, 1);
  assert.match(budgeted.lines[0], /\[ref=e42\]$/);
  assert.equal(budgeted.truncated, true);

  const same = diffSnapshotLines(['button "Send" [ref=e1]'], ['button "Send" [ref=e1]']);
  assert.equal(same.kind, 'unchanged');

  const changed = diffSnapshotLines(['button "Old" [ref=e1]'], ['button "Old" [ref=e1]', 'link "New" [ref=e2]']);
  assert.equal(changed.kind, 'delta');
  assert.deepEqual(changed.lines, ['+ link "New" [ref=e2]']);
});

test('chat automation guardrails enforce commercial high-risk block, 24h peer cooldown, and rate caps', () => {
  const cooldown = new Map();
  const usage = new Map();
  const blockedPrice = checkChatAutomationGuardrails({
    text: 'Our price is USD 1,250 per unit FOB.',
    accountId: 'acc-1',
    peerJid: '84901234567@c.us',
    cooldownMap: cooldown,
    accountUsageMap: usage,
  });
  assert.equal(blockedPrice.ok, false);
  assert.equal(blockedPrice.code, 'high_risk_commercial');

  const ok = checkChatAutomationGuardrails({
    text: 'Thank you for your inquiry. Our sales manager will check and reply shortly.',
    accountId: 'acc-1',
    peerJid: '84901234567@c.us',
    cooldownMap: cooldown,
    accountUsageMap: usage,
    now: 1_000_000,
  });
  assert.equal(ok.ok, true);
  cooldown.set('acc-1:84901234567@c.us', 1_000_000);
  const dup = checkChatAutomationGuardrails({
    text: 'Following up again.',
    accountId: 'acc-1',
    peerJid: '84901234567@c.us',
    cooldownMap: cooldown,
    accountUsageMap: usage,
    now: 1_000_000 + 3600_000,
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'peer_cooldown');
});

test('VelaBrowserManager runs batch actions, respects user_control pause, and bridges native chat reply', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'vela-browser-test-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  let currentUrl = 'about:blank';
  let snapshotStep = 0;
  class FakeWindow {
    constructor(opts) {
      this.opts = opts;
      this.destroyed = false;
      this.listeners = new Map();
      this.webContents = {
        getURL: () => currentUrl,
        getTitle: () => 'Supplier Portal',
        loadURL: async url => { currentUrl = url; },
        sendInputEvent: () => {},
        capturePage: async () => ({toPNG: () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])}),
        executeJavaScript: async code => {
          if (code.includes('data-vela-ref')) {
            if (code.includes('.click()') || code.includes('InputEvent')) return true;
            snapshotStep++;
            return {
              url: currentUrl,
              title: 'Supplier Portal',
              heading: 'Catalog',
              lines: snapshotStep === 1
                ? ['textbox "Search" [ref=e1]', 'button "Go" [ref=e2]']
                : ['textbox "Search" value="drill" [ref=e1]', 'button "Go" [ref=e2]', 'link "Result 1" [ref=e3]'],
              count: snapshotStep === 1 ? 2 : 3,
              truncated: false,
            };
          }
          return true;
        },
      };
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return true; }
    show() {}
    on(event, fn) { this.listeners.set(event, fn); }
    destroy() { this.destroyed = true; this.listeners.get('closed')?.(); }
  }

  let sentPayload = null;
  const manager = new VelaBrowserManager({
    BrowserWindow: FakeWindow,
    session: {fromPartition: browserSession},
    partition: 'persist:vela-browser-test',
    blockedOrigins: ['https://vela.local'],
    screenshotRoot: dir,
    chatBridge: {
      sendNativeInLoggedInView: async payload => {
        sentPayload = payload;
        return {ok: true, sentAt: new Date().toISOString()};
      },
    },
  });

  const opened = await manager.openPage({space: 'sourcing', url: 'https://example.com'});
  assert.equal(opened.ok, true);
  assert.equal(opened.page, 'p1');
  assert.equal(opened.snapshot.kind, 'full');

  const batch = await manager.runBatch({
    space: 'sourcing',
    page: 'p1',
    steps: [
      {action: 'fill', target: '@e1', value: 'drill'},
      {action: 'click', target: '@e2', settleMs: 10},
      {action: 'screenshot'},
      {action: 'snapshot', delta: true},
    ],
  });
  assert.equal(batch.ok, true);
  assert.equal(batch.snapshot.kind, 'delta');
  assert.ok(batch.snapshot.lines.some(l => l.includes('Result 1')));
  const shotStep = batch.trace.find(x => x.action === 'screenshot');
  assert.ok(shotStep?.path && existsSync(shotStep.path));

  manager.setUserControl('sourcing', true);
  await assert.rejects(() => manager.runBatch({space: 'sourcing', page: 'p1', steps: [{action: 'snapshot'}]}), /用户正在接管/);
  manager.setUserControl('sourcing', false);

  const chatRes = await manager.sendChatViaBrowserAutomation({
    accountId: 'acc-1',
    platform: 'whatsapp',
    waJid: '8613800138000@c.us',
    peerJid: '84901234567@c.us',
    text: 'Thank you for your message, our specialist will respond shortly.',
  });
  assert.equal(chatRes.ok, true);
  assert.equal(sentPayload?.peerJid, '84901234567@c.us');

  const secondSamePeer = await manager.sendChatViaBrowserAutomation({
    accountId: 'acc-1',
    platform: 'whatsapp',
    waJid: '8613800138000@c.us',
    peerJid: '84901234567@c.us',
    text: 'Second ping',
  });
  assert.equal(secondSamePeer.ok, false);
  assert.equal(secondSamePeer.code, 'peer_cooldown');

  manager.dispose();
  assert.deepEqual(manager.listSpaces().spaces, []);
});

test('vela-browser installs navigation guards, is discovered as builtin skill, and respects capability boundaries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'vela-browser-cap-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  const wcListeners = new Map();
  let openHandler = null;
  class GuardFakeWindow {
    constructor({webPreferences}) {
      const {session, ...prefs} = webPreferences;
      assert.deepEqual(prefs, {sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true});
      assert.equal(session.partition, 'persist:vela-browser-guard');
      assert.match(session.ua, /Chrome\/149\.0 Safari\/537\.36$/);
      assert.doesNotMatch(session.ua, /Vela|Electron/);
      const requestingUrl = 'https://web.whatsapp.com';
      assert.equal(session.check(null, 'notifications', requestingUrl), false);
      session.ask({getURL: () => requestingUrl}, 'notifications', ok => assert.equal(ok, false), {requestingUrl, isMainFrame: true});
      this.destroyed = false;
      this.webContents = {
        getURL: () => 'https://example.com',
        getTitle: () => 'Example',
        loadURL: async () => {},
        on: (evt, fn) => wcListeners.set(evt, fn),
        setWindowOpenHandler: fn => { openHandler = fn; },
        executeJavaScript: async () => ({url: 'https://example.com', title: 'Example', heading: '', lines: [], count: 0, truncated: false}),
      };
    }
    isDestroyed() { return this.destroyed; }
    on() {}
    destroy() { this.destroyed = true; }
  }

  const manager = new VelaBrowserManager({
    BrowserWindow: GuardFakeWindow,
    session: {fromPartition: browserSession},
    partition: 'persist:vela-browser-guard',
    blockedOrigins: ['https://vela.local'],
  });
  await manager.openPage({space: 'guard', url: 'https://example.com'});
  let blockedNav = false;
  wcListeners.get('will-navigate')({preventDefault: () => { blockedNav = true; }}, 'https://vela.local/api/state');
  assert.equal(blockedNav, true);
  wcListeners.get('will-navigate')({url: 'https://example.com', preventDefault: assert.fail});
  blockedNav = false;
  wcListeners.get('will-redirect')({url: 'https://vela.local', preventDefault: () => { blockedNav = true; }}, 'https://example.com');
  assert.equal(blockedNav, true);
  let allowedNav = false;
  wcListeners.get('will-redirect')({preventDefault: () => { allowedNav = true; }}, 'https://www.1688.com/');
  assert.equal(allowedNav, false);
  assert.deepEqual(openHandler?.({url: 'https://example.com/popup'}), {action: 'deny'});

  const scanned = scanHostSkills({home: dir, env: {}});
  const velaSkill = scanned.skills.find(s => s.name === 'vela-browser');
  assert.ok(velaSkill, 'builtin vela-browser skill should be discovered');
  assert.equal(velaSkill.source, 'builtin');
  assert.equal(velaSkill.ready, true);

  const openCaps = resolveCapabilities(
    {provider: 'antigravity', permissionMode: 'full-access', enabledSkillIds: [velaSkill.id], useCoreMcp: false},
    {api: false, skills: scanned.skills},
  );
  assert.ok(openCaps.enabled.some(s => s.name === 'vela-browser'));

  const fullCoreCaps = resolveCapabilities(
    {provider: 'antigravity', permissionMode: 'full-access', enabledSkillIds: [velaSkill.id], useCoreMcp: true},
    {api: false, skills: scanned.skills},
  );
  assert.equal(fullCoreCaps.enabled.some(s => s.name === 'vela-browser'), true);

  const restrictedCaps = resolveCapabilities(
    {provider: 'antigravity', permissionMode: 'plan', enabledSkillIds: [velaSkill.id], useCoreMcp: true},
    {api: false, skills: scanned.skills},
  );
  assert.equal(restrictedCaps.enabled.some(s => s.name === 'vela-browser'), false);
  assert.ok(restrictedCaps.capabilities.warnings.some(w => w.includes('超出当前权限')));

  const hostReadOnly = await openCoreHost({
    input: {chatId: 'c1'},
    signal: new AbortController().signal,
    native: false,
    useCoreMcp: false,
    browser: manager,
    allowBrowserTools: true,
    allowChatBrowserReply: false,
  });
  assert.equal(hostReadOnly.definitions.length, 6);
  assert.equal(hostReadOnly.definitions.some(d => d.name === 'vela_browser_chat_reply'), false);
  await hostReadOnly.close();

  const hostFull = await openCoreHost({
    input: {chatId: 'c1'},
    signal: new AbortController().signal,
    native: false,
    useCoreMcp: false,
    browser: manager,
    allowBrowserTools: true,
    allowChatBrowserReply: true,
  });
  assert.equal(hostFull.definitions.length, 7);
  assert.equal(hostFull.definitions.some(d => d.name === 'vela_browser_chat_reply'), true);
  await hostFull.close();
  manager.dispose();
});

test('B04 & B05: browser window menu toggles user_control pause/resume and chat send distinguishes delivery states', async () => {
  let latestTitle = '';
  let latestMenuTemplate = null;
  class MenuFakeWindow {
    constructor() {
      this.destroyed = false;
      this.webContents = {
        getURL: () => 'https://example.com',
        getTitle: () => 'Portal',
        loadURL: async () => {},
        on() {},
        setWindowOpenHandler() {},
        executeJavaScript: async () => ({url: 'https://example.com', title: 'Portal', heading: '', lines: ['button "Go" [ref=e1]'], count: 1, truncated: false}),
      };
    }
    setTitle(t) { latestTitle = t; }
    setMenu(m) { latestMenuTemplate = m; }
    setMenuBarVisibility() {}
    isDestroyed() { return this.destroyed; }
    on() {}
    destroy() { this.destroyed = true; }
  }

  let bridgeMode = 'not_sent';
  const manager = new VelaBrowserManager({
    BrowserWindow: MenuFakeWindow,
    Menu: {buildFromTemplate: tpl => tpl},
    session: {fromPartition: browserSession},
    partition: 'persist:vela-browser-menu',
    blockedOrigins: ['https://vela.local'],
    chatBridge: {
      sendNativeInLoggedInView: async ({platform}) => {
        if (bridgeMode === 'not_sent') {
          return {ok: false, code: 'view_not_visible', deliveryStatus: 'not_sent', reason: '聊天视图不在前台，未执行发送'};
        }
        if (bridgeMode === 'unknown') {
          return {ok: false, code: 'send_not_confirmed', deliveryStatus: 'dispatched_unconfirmed', reason: '未确认发出，不自动重试'};
        }
        return {ok: true, deliveryStatus: 'confirmed', platform, sentAt: new Date().toISOString()};
      },
    },
  });

  await manager.openPage({space: 'portal', url: 'https://example.com'});
  const pauseItem = latestMenuTemplate[0].submenu.find(item => item.label.includes('人工接管'));
  assert.equal(pauseItem.enabled, true);
  pauseItem.click();
  assert.match(latestTitle, /人工接管中/);
  await assert.rejects(() => manager.runBatch({space: 'portal', page: 'p1', steps: [{action: 'snapshot'}]}), /用户正在接管/);

  const resumeItem = latestMenuTemplate[0].submenu.find(item => item.label.includes('交回'));
  assert.equal(resumeItem.enabled, true);
  resumeItem.click();
  assert.doesNotMatch(latestTitle, /人工接管中/);
  const resumed = await manager.runBatch({space: 'portal', page: 'p1', steps: [{action: 'snapshot'}]});
  assert.equal(resumed.ok, true);

  // B04: not_sent does NOT arm cooldown and does NOT claim fake draft creation
  bridgeMode = 'not_sent';
  const r1 = await manager.sendChatViaBrowserAutomation({
    accountId: 'acc-1', platform: 'whatsapp', waJid: '1@c.us', peerJid: '2@c.us', text: 'Hello there',
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.deliveryStatus, 'not_sent');
  assert.doesNotMatch(r1.reason, /已转为待人工确认草稿/);

  // B04: dispatched_unconfirmed returns ok:false AND arms cooldown so auto-retry is blocked
  bridgeMode = 'unknown';
  const r2 = await manager.sendChatViaBrowserAutomation({
    accountId: 'acc-1', platform: 'whatsapp', waJid: '1@c.us', peerJid: '2@c.us', text: 'Hello there',
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.deliveryStatus, 'dispatched_unconfirmed');
  bridgeMode = 'confirmed';
  const r3 = await manager.sendChatViaBrowserAutomation({
    accountId: 'acc-1', platform: 'whatsapp', waJid: '1@c.us', peerJid: '2@c.us', text: 'Retry attempt',
  });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, 'peer_cooldown');

  // Different peer succeeds with deliveryStatus=confirmed
  const r4 = await manager.sendChatViaBrowserAutomation({
    accountId: 'acc-1', platform: 'whatsapp', waJid: '1@c.us', peerJid: '3@c.us', text: 'Hello new peer',
  });
  assert.equal(r4.ok, true);
  assert.equal(r4.deliveryStatus, 'confirmed');
  manager.dispose();
});

test('idle threshold blocks before navigation and propagates safety settings to native view', async () => {
  let idle = 59, calls = 0;
  const manager = new VelaBrowserManager({getSystemIdleTime: () => idle, chatBridge: {
    sendNativeInLoggedInView: async data => {
      calls++;
      assert.equal(data.getSystemIdleTime(),60);
      assert.equal(data.allowAutoSwitchChat,true);
      assert.equal(data.idleThresholdSeconds,60);
      return {ok:true};
    },
  }});
  const input = {accountId:'a',peerJid:'b',waJid:'c',platform:'whatsapp',text:'Hello',
    idleThresholdSeconds:60,allowAutoSwitchChat:true};
  assert.equal((await manager.sendChatViaBrowserAutomation(input)).code,'user_active');
  assert.equal(calls,0);
  idle = 60;
  assert.equal((await manager.sendChatViaBrowserAutomation({...input,text:'USD 5'})).code,'high_risk_commercial');
  assert.equal((await manager.sendChatViaBrowserAutomation(input)).deliveryStatus,'confirmed');
  assert.equal(calls,1);
});

test('WhatsApp openChat navigates only a matching direct chat and preserves unsent text', async () => {
  const {runWhatsApp} = await import('./wa-adapter.mjs');
  const {runInNewContext} = await import('node:vm');
  const waJid = '111111@c.us', peerJid = '222222@c.us';
  let chat = {id:'333333@c.us'}, switches = 0;
  const box = {innerText:'pending'};
  const modules = {
    WAWebUserPrefsMeUser:{getMaybeMeUser: () => waJid},
    WAWebChatCollection:{ChatCollection:{getActive: () => chat, _models:[{id:peerJid}]}},
    WAWebMsgCollection:{MsgCollection:{}},
    WAWebCmd:{Cmd:{openChatBottom: target => { switches++; chat = target; }}},
  };
  const origin = 'https://web.whatsapp.com';
  const env = {location:{origin},window:{require: name => modules[name]},document:{
    querySelector: selector => selector.includes('#pane-side') || selector.includes('footer') ? box : null,
  }};
  const page = {isDestroyed: () => false, isLoadingMainFrame: () => false, mainFrame:{url:origin+'/',
    executeJavaScript: script => runInNewContext(script,env)}};
  const open = (patch = {}) => runWhatsApp(page,'openChat',{waJid,peerJid,...patch});
  assert.equal((await open()).code,'composer_busy');
  box.innerText = '';
  assert.equal((await open({peerJid:'222222@g.us'})).ok,false);
  assert.equal((await open({waJid:'444444@c.us'})).ok,false);
  assert.equal((await open()).switched,true);
  assert.equal((await open()).alreadyActive,true);
  assert.equal(switches,1);
  const events = {};
  env.document.addEventListener = (name, fn) => { events[name] = fn; };
  await runWhatsApp(page,'peek',{sendConfig: {enabled:true}});
  box.innerText = 'Hello';
  const verify = () => runWhatsApp(page,'verifyFill',{waJid,peerJid,args:['Hello'],nativeReply:true});
  assert.equal((await verify()).ok,true);
  const enter = {isTrusted:true,key:'Enter',target:box,preventDefault:assert.fail,stopImmediatePropagation:assert.fail};
  events.keydown(enter);
  assert.equal((await verify()).ok,true);
  box.innerText = 'Changed';
  let blocked = false;
  events.keydown({...enter, preventDefault() { blocked = true; }, stopImmediatePropagation() {}});
  assert.equal(blocked,true);
});
