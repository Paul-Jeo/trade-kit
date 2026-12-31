import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdtempSync, symlinkSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EventEmitter, once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { BotScheduler } from './bot-scheduler.mjs';
import { BOT_PROVIDER_IDS, BOT_RUNNER_IPC_METHODS } from '../src/bot-desktop-bridge.ts';
import { findProviderModel } from '../src/bot-models.ts';
import { cleanBotRuns, CodexRunner } from './bot-runner.mjs';
import { apiRequest, cliArguments, findProviderCli, parseDeepSeekBalancePayload } from './bot-providers.mjs';
import { executeContained } from './bot-process-tree.mjs';
import { botEnvironment, safeRemoveAccountDir } from './bot-accounts.mjs';

test('chat keeps running through verbose diagnostics, bounds output and retains the error tail', async () => {
  const tree = { launch: spawn, kill: child => child.kill() };
  const options = {
    file: process.execPath,
    args: ['-e', "process.stderr.write('x'.repeat(600000) + 'quota'); process.stdout.write('reply')"],
    signal: AbortSignal.timeout(10000),
  };
  let tail = '', output = '';
  assert.equal(await executeContained(tree, {
    ...options, maxStderrBytes: 512 * 1024, maxStdoutBytes: 4 * 1024 * 1024,
    onStderr: chunk => { tail = chunk.toString(); }, onData: chunk => { output += chunk; },
  }), 0);
  assert.equal(output, 'reply');
  assert.equal(tail.length, 4096);
  assert.ok(tail.endsWith('quota'));
  await assert.rejects(executeContained(tree, options), /中止/);
});

const screenshot = {
  name: 'paste.png', mimeType: 'image/png', size: 68,
  dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
};

test('PDF pages share six image slots with pasted images across native and HTTP providers', async t => {
  const {runner} = fixture(t);
  const pdf = {name:'scan.pdf', mimeType:'application/pdf', size:123, pageImages:Array(3).fill(screenshot)};
  const attachments = [pdf, pdf, screenshot];
  let staged;
  runner.providers.run = async input => {
    staged = input;
    return {text:'ok'};
  };
  assert.ok((await runner.startBotChatTurn({...chat, attachments})).ok);
  const args = cliArguments('codex', {id:'test'}, staged, null, '', '');
  assert.equal(args.filter(arg => arg === '-i').length, 6);
  assert.ok(staged.attachments.some(item => item.parseNotice?.includes('仅发送 2 页')));
  for (const item of staged.attachments.filter(item => item.dataUrl)) assert.equal(existsSync(item.path), false);
  const body = apiRequest({provider:'glm'}, findProviderModel('glm', 'glm-4.7'), {attachments}, [{role:'user', content:'看图'}]);
  assert.equal(body.messages[0].content.length, 7);
  const bad = {...pdf, pageImages:[{...screenshot, size:4194305}]};
  assert.equal((await runner.startBotChatTurn({...chat, attachments:[bad]})).ok, false);
});

test('pasted images reach native CLI inputs, expire after the turn and reject forged bytes', async t => {
  const {runner} = fixture(t);
  let captured;
  runner.providers.run = async input => {
    const [image] = input.attachments;
    captured = {image, prompt:input.prompt, bytes: image.path && readFileSync(image.path)};
    return {text:'ok'};
  };
  const turn = item => runner.startBotChatTurn({...chat, attachments:[item]});
  assert.ok((await turn(screenshot)).ok);
  assert.ok(captured.bytes);
  assert.equal(captured.bytes.toString('base64'), screenshot.dataUrl.split(',')[1]);
  assert.ok(!captured.prompt.includes(captured.image.path));
  assert.ok(cliArguments('codex', {id:'test'}, {attachments:[captured.image]}, null, '', '').includes(captured.image.path));
  assert.equal(existsSync(captured.image.path), false);
  for (const patch of [{mimeType:'image/jpeg'}, {size: 4194305}, {name:'../escape.png'},
    {size:3,dataUrl:'data:image/png;base64,AQID'}, {dataUrl:screenshot.dataUrl + '!'}]) {
    assert.equal((await turn({...screenshot,...patch})).ok, false);
  }
});

test('core reconnect verifies a fresh grant and closes it without executing tools', async t => {
  let online = false;
  const calls = [];
  const {runner} = fixture(t, {coreSession:{origin: identity.origin, session:{fetch:async url => {
    calls.push(url.split('/').at(-1));
    if (!online) throw new Error('offline');
    return Response.json({grantToken:'test', tools:['vela_crm_list_customers']});
  }}}});
  runner.account.serverProof = () => ({});
  const input = {botId:'bot',chatId:'chat'};
  assert.equal((await runner.reconnectCore(input)).ok, false);
  assert.equal(runner.getStatus().coreConnected, false);
  online = true;
  assert.ok((await runner.reconnectCore(input)).ok);
  assert.equal(runner.getStatus().coreConnected, true);
  assert.deepEqual(calls, ['open','open','close']);
});

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from([...value].reverse().join('')),
  decryptString: value => [...value.toString()].reverse().join(''),
};
const identity = { origin: 'https://trade.example', workspaceId: 'workspace', memberId: 'owner' };
const chat = { chatId: 'chat-1', botName: '助手', prompt: '询价', soul: '外贸', memory: '已报价', unreadAutomationPreamble: '有待办' };

function fixture(t, custom = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'bot-providers-')));
  const events = new EventEmitter();
  const runners = [];
  const make = (options = {}) => {
    const runner = new CodexRunner({ identity, root, storage, homeDir: root, generation: 1,
      send: (channel, payload) => events.emit(channel, payload),
      resolveProviderCli: async () => null, fetcher: async () => { throw new Error('unexpected network'); },
      ...custom, ...options });
    runners.push(runner);
    return runner;
  };
  t.after(() => {
    for (const r of runners) r.dispose();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return { root, runner: make(), events, make };
}

const account = (state, provider) => state.providers.find(p => p.id === provider);
const save = (runner, provider, label, opts) => account(runner.saveProviderApiAccount({
  provider, label, apiKey: 'fake-secret-' + label, ...opts,
}), provider).activeAccountId;

function stream(...events) {
  const bytes = Buffer.from(events.map(x => 'data: ' + JSON.stringify(x) + '\r\n\r\n').join('') + 'data: [DONE]\n');
  const split = Math.max(1, bytes.indexOf(Buffer.from('答')) + 1);
  return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(bytes.subarray(0, split));
    controller.enqueue(bytes.subarray(split));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}
const reply = () => stream({ choices: [{ delta: { content: '答' } }] }, { choices: [{ delta: { content: '复' } }] },
  { usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 60 } } });

test('seven catalogues, encrypted account persistence, GLM sites, labels, deletion, and insecure storage', async t => {
  const { runner, make } = fixture(t);
  const state = await runner.getProviderAccounts();
  assert.deepEqual(state.providers.map(p => p.id), [...BOT_PROVIDER_IDS]);
  for (const p of state.providers) {
    assert.ok(p.models.length);
    runner.updateProviderConfig({ provider: p.id, defaultModelId: p.models.at(-1).id });
  }
  runner.updateProviderConfig({ provider: 'glm', site: 'zai' });
  const id = save(runner, 'glm', '测试');
  const saved = readFileSync(join(runner.account.dir, 'providers.json'), 'utf8');
  assert.doesNotMatch(saved, /fake-secret/);
  assert.ok(JSON.parse(saved).providers.glm.accounts[0].encrypted);
  const reopened = make();
  const row = account(reopened.renameProviderAccount({ provider: 'glm', accountId: id, label: '重命名' }), 'glm');
  assert.equal(row.baseUrl, 'https://api.z.ai/api/paas/v4');
  assert.equal(row.accounts[0].label, '重命名');
  assert.equal(row.defaultModelId, 'glm-4-plus');
  assert.doesNotMatch(JSON.stringify(row), /fake-secret|encrypted/);
  assert.throws(() => save(make({ storage: null }), 'glm', 'insecure'), /安全存储/);
  assert.throws(() => save(reopened, 'glm', 'invalid', { baseUrl: 'http://example.com' }), /HTTPS/);
  assert.equal(account(reopened.removeProviderAccount({ provider: 'glm', accountId: id }), 'glm').accounts.length, 0);
});

test('DeepSeek prepaid currencies, GLM quota fallback and Kimi reads credentials without writing', async t => {
  const payload = { balance_infos: [
    { currency: 'cny', total_balance: '42.50', granted_balance: '2.5', topped_up_balance: '40' },
    { currency: 'CNY', total_balance: '42.50' },
  ] };
  assert.equal(parseDeepSeekBalancePayload({ balance_infos: [] }), null);
  assert.equal(parseDeepSeekBalancePayload(payload).prepaidBalances[0].granted, 2.5);
  const urls = [];
  const { runner, root } = fixture(t, { fetcher: async (url, options) => {
    urls.push(url);
    assert.equal(options.method, 'GET');
    if (url.includes('/usages')) return Response.json({ usage: { used: 10, limit: 40 } });
    if (url.includes('/quota/')) return new Response('', { status: 403 });
    return Response.json(payload);
  } });
  const dir = join(root, '.kimi', 'credentials');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'kimi-code.json');
  const data = JSON.stringify({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_at: Date.now() / 1000 + 600 });
  writeFileSync(file, data);
  save(runner, 'deepseek', '一');
  save(runner, 'glm', '二');
  const state = await runner.refreshProviderAccounts();
  assert.equal(account(state, 'deepseek').accounts[0].usage.summaryText, '余额 ¥42.50');
  assert.equal(account(state, 'glm').accounts[0].usage.status, 'unavailable');
  assert.equal(account(state, 'kimi').accounts[0].usage.remainingPercent, 75);
  assert.equal(readFileSync(file, 'utf8'), data);
  assert.doesNotMatch(JSON.stringify(state), /synthetic-/);
  assert.ok(urls.includes('https://api.deepseek.com/user/balance'));
  assert.ok(urls.includes('https://open.bigmodel.cn/api/monitor/usage/quota/limit'));
});

test('429 retries by order, skipping paused/cooling keys and respecting Retry-After, with real SSE usage and history', async t => {
  const requests = [], events = [];
  const { runner, events: bus, make } = fixture(t, { fetcher: async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body), auth: options.headers.Authorization });
    if (requests.length === 1) return new Response('rate_limit', { status: 429, headers: { 'Retry-After': '90' } });
    return reply();
  } });
  bus.on('botChatEvent', e => events.push(e));
  const provider = 'deepseek';
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(label => save(runner, provider, label));
  runner.togglePauseProviderAccount({ provider, accountId: b, paused: true });
  runner.reorderProviderAccounts({ provider, accountIds: [a, b, d, c] });
  runner.selectProviderAccount({ provider, accountId: a });
  runner.setAutoSwitchEnabled(true);
  const before = Date.now();
  const turn = await runner.startBotChatTurn({ ...chat, provider, effort: 'high', attachments: [{ textExcerpt: '产品', name: 'a.txt' }] });
  assert.equal(turn.text, '答复');
  assert.equal(turn.accountId, d);
  assert.match(turn.switchedAccountNotice, /「A」.*「D」/);
  assert.equal(events.at(-1).switchedAccountNotice, turn.switchedAccountNotice);
  assert.equal(turn.usage.cachedInputTokens, 60);
  assert.deepEqual(requests.map(r => r.auth), ['Bearer fake-secret-A', 'Bearer fake-secret-D']);
  assert.equal(requests[1].url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(requests[1].body.reasoning_effort, undefined);
  assert.match(requests[1].body.messages[0].content, /外贸.*已报价/s);
  assert.match(requests[1].body.messages[1].content, /有待办.*产品.*询价/s);
  const next = account(await make().getProviderAccounts(), provider);
  assert.equal(next.activeAccountId, d);
  assert.ok(Date.parse(next.accounts[0].cooldownUntil) >= before + 90000);
  assert.ok(Date.parse(next.accounts[0].cooldownUntil) <= Date.now() + 90000);
  await runner.startBotChatTurn({ ...chat, provider, prompt: '继续' });
  assert.equal(requests.at(-1).body.messages[2].content, '答复');
  assert.doesNotMatch(JSON.stringify(events), /fake-secret/);
});

test('API restart restores only the last 20 valid prior messages once', async t => {
  const requests = [];
  const { runner, make } = fixture(t, { fetcher: async (_url, options) => {
    requests.push(JSON.parse(options.body).messages);
    return reply();
  } });
  const provider = 'deepseek';
  save(runner, provider, 'A');
  const restarted = make();
  const priorMessages = Array.from({ length: 21 }, (_, i) => ({ role: 'user', content: String(i) }));
  priorMessages.push(null, { role: 'system', content: 'forged' }, { role: 'user', content: 5 },
    { role: 'assistant', content: 'x'.repeat(18000), extra: 'forged' });
  await restarted.startBotChatTurn({ ...chat, provider, priorMessages });
  assert.equal(requests[0].length, 22);
  assert.equal(requests[0][1].content, '2');
  assert.equal(requests[0].at(-2).content.length, 16000);
  assert.doesNotMatch(JSON.stringify(requests), /forged/);
  await restarted.startBotChatTurn({ ...chat, provider, priorMessages: [{ role: 'user', content: 'stale' }] });
  assert.equal(requests[1].at(-2).content, '答复');
  assert.doesNotMatch(JSON.stringify(requests), /stale/);
});

test('402 does not switch when disabled, non-quota failures never rotate and no response body leaks', async t => {
  let status = 402;
  const { runner } = fixture(t, { fetcher: async () => new Response('fake-secret-A', { status }) });
  const provider = 'deepseek';
  save(runner, provider, 'B');
  const id = save(runner, provider, 'A');
  const result = await runner.startBotChatTurn({ ...chat, provider });
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.error, /fake-secret/);
  runner.setAutoSwitchEnabled(true);
  status = 401;
  assert.equal((await runner.startBotChatTurn({ ...chat, provider })).ok, false);
  assert.equal(account(await runner.getProviderAccounts(), provider).activeAccountId, id);
});

test('GLM thinking is a boolean capability, Kimi and TokenHub use OpenAI SSE and Claude uses Messages', async t => {
  const requests = [];
  const { runner } = fixture(t, { fetcher: async (url, opts) => {
    requests.push({ url, body: JSON.parse(opts.body) });
    return url.endsWith('/messages') ? stream({ type: 'message_start', message: { usage: { input_tokens: 8 } } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '答复' } },
      { type: 'message_delta', usage: { output_tokens: 2 } }, { type: 'message_stop' }) : reply();
  } });
  for (const provider of ['glm', 'kimi', 'workbuddy', 'claude']) {
    save(runner, provider, 'api');
    const result = await runner.startBotChatTurn({ ...chat, provider, effort: 'high', thinkingEnabled: false });
    assert.equal(result.text, '答复');
    assert.equal(requests.at(-1).body.reasoning_effort, undefined);
  }
  assert.deepEqual(requests[0].body.thinking, { type: 'disabled' });
  for (const id of ['glm-4.7', 'glm-4.6', 'glm-4.5-air', 'glm-4-plus']) {
    const body = apiRequest({ provider: 'glm' }, findProviderModel('glm', id), { thinkingEnabled: true }, []);
    assert.deepEqual(body.thinking, id === 'glm-4-plus' ? undefined : { type: 'enabled' });
  }
  assert.equal(requests[1].url, 'https://api.moonshot.cn/v1/chat/completions');
  assert.equal(requests[2].url, 'https://tokenhub-intl.tencentcloudmaas.com/v1/chat/completions');
  assert.equal(requests[3].url, 'https://api.anthropic.com/v1/messages');
  assert.match(requests[3].body.system, /外贸/);
});

test('dynamic agy models collapse variants, CLI permission flags follow model capabilities', async t => {
  const { runner } = fixture(t, {
    resolveProviderCli: async () => ({ file: process.execPath, args: [], version: 'test' }),
    probe: async (_, args) => args[0] === 'models'
      ? 'gemini-neon-low\tGemini Neon (Low)\ngemini-neon-high\tGemini Neon (High)\ngemini-neon-xhigh\tGemini Neon (Extra High)\norchestrator\tOrchestrator'
      : 'remaining 84%',
  });
  const state = await runner.refreshProviderAccounts({ provider: 'antigravity' });
  const agy = account(state, 'antigravity');
  assert.equal(agy.accounts[0].usage.remainingPercent, 84);
  assert.deepEqual(agy.models.map(m => m.id), ['gemini-neon', 'orchestrator']);
  assert.deepEqual(agy.models[0].efforts.map(e => e.value), ['low', 'high', 'xhigh']);
  const args = (model, permissionMode, effort = 'high') => cliArguments(model.provider, model, { permissionMode, effort }, null, 'hi', 'cwd');
  assert.ok(args(agy.models[0], 'accept-edits').includes('gemini-neon-high'));
  assert.ok(args(agy.models[0], 'accept-edits').includes('accept-edits'));
  assert.ok(!args(agy.models[1], 'default').includes('--effort'));
  const codex = findProviderModel('codex', 'gpt-5.4');
  assert.ok(args(codex, 'plan').includes('read-only'));
  assert.ok(args(codex, 'default').includes('model_reasoning_effort="high"'));
  assert.ok(args(codex, 'accept-edits').includes('workspace-write'));
  assert.ok(args(codex, 'full-access').includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!args(findProviderModel('codex', 'custom'), 'default').join(' ').includes('model_reasoning_effort'));
  const haiku = findProviderModel('claude', 'claude-haiku-4-5');
  assert.ok(!args(haiku, 'plan').includes('--effort'));
  assert.ok(args(haiku, 'accept-edits').includes('acceptEdits'));
  assert.ok(args(haiku, 'full-access').includes('--dangerously-skip-permissions'));
  assert.ok(args(findProviderModel('claude', 'claude-sonnet-4-6'), 'plan').includes('--effort'));
});

test('isolated Codex OAuth login, contained JSONL turn, real usage and account deletion', async t => {
  const opened = [];
  const { runner, root, events } = fixture(t, { openExternal: url => opened.push(url) });
  const script = join(root, 'cli.cjs');
  writeFileSync(script, `
    const fs = require('node:fs');
    const path = require('node:path');
    const out = e => console.log(JSON.stringify(e));
    if (process.argv[2] === 'login') {
      console.log('https://auth.openai.com/oauth/authorize?test=1');
      const claims = {email:'test@example.org','https://api.openai.com/auth':{chatgpt_plan_type:'plus'}};
      const id_token = 'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.y';
      fs.writeFileSync(path.join(process.env.CODEX_HOME, 'auth.json'), JSON.stringify({tokens:{id_token}}));
    } else {
      const input = fs.readFileSync(0,'utf8');
      if (!input.includes('仅分析') || !process.argv.includes('read-only')) process.exit(2);
      process.stderr.write('x'.repeat(530000));
      out({type:'thread.started',thread_id:'thread-123'});
      out({type:'item.completed',item:{type:'agent_message',text:'完成'}});
      out({type:'turn.completed',usage:{input_tokens:123,output_tokens:5,cached_input_tokens:22}});
    }
  `);
  runner.providers.resolve = async id => id === 'codex' ? { file: process.execPath, args: [script], version: '1.0' } : null;
  const provider = 'codex';
  for (const label of ['一', '二']) {
    const state = await runner.startProviderCliLogin({ provider, createNew: true, label });
    assert.ok(account(state, provider).loginInProgress);
    while (runner.providers.login) await once(events, 'providerAccounts', { signal: AbortSignal.timeout(5000) });
  }
  assert.equal(opened.length, 2);
  const accounts = account(await runner.getProviderAccounts(), provider).accounts.filter(x => x.loggedIn);
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0].email, 'test@example.org');
  assert.equal(accounts[0].plan, 'Plus');
  const turn = await runner.startBotChatTurn({ ...chat, provider, permissionMode: 'plan' });
  assert.equal(turn.text, '完成', turn.error);
  assert.equal(turn.codexThreadId, 'thread-123');
  assert.equal(turn.usage.inputTokens, 123);
  assert.equal(turn.usage.outputTokens, 5);
  assert.equal(turn.usage.cachedInputTokens, 22);
  const state = await runner.removeProviderAccount({ provider, accountId: turn.accountId });
  assert.equal(account(state, provider).accounts.filter(x => x.loggedIn).length, 1);
});

test('Codex and Claude resume persisted sessions, recover missing IDs and replay only the chosen history', async t => {
  for (const provider of ['codex', 'claude']) {
    const {root, runner, make} = fixture(t, {
      resolveProviderCli: async () => ({file: process.execPath, args: [join(root, 'resume.cjs')], version: 'fixture'}),
      probe: async () => '{"loggedIn":true}',
    });
    mkdirSync(join(root, '.codex'), {recursive: true});
    writeFileSync(join(root, '.codex', 'auth.json'), '{"OPENAI_API_KEY":"fake"}');
    writeFileSync(join(root, 'resume.cjs'), `
      const fs = require('fs'), path = require('path'), args = process.argv.slice(2);
      const input = fs.readFileSync(0, 'utf8').trim();
      const codex = args[0] === 'exec';
      if (!args.includes(codex ? '--dangerously-bypass-approvals-and-sandbox' : '--dangerously-skip-permissions')) process.exit(1);
      const pos = args.indexOf(codex ? 'resume' : '--resume');
      const id = pos < 0 ? 'session-' + process.pid : args[pos + 1];
      const dir = path.join(process.env.CODEX_HOME, 'sessions');
      if (input.includes('record_event')) {
        fs.appendFileSync(path.join(__dirname, 'ledger'), 'EVENT\\n');
        console.log(JSON.stringify(codex
          ? {type:'item.completed',item:{type:'mcp_tool_call',tool:'record_event',status:'completed'}}
          : {type:'assistant',message:{content:[{type:'tool_use',name:'record_event'}]}}));
        if (pos >= 0) { console.error('session expired'); process.exitCode = 1; return; }
      }
      if (pos >= 0 && input === 'stuck') {
        console.error('Failed to resume session');
        setTimeout(() => {
          fs.writeFileSync(path.join(__dirname, 'resume-timed-out'), 'stuck');
          process.exit(1);
        }, 7000);
        return;
      }
      if (pos >= 0 && (input === 'expired' || codex && !fs.existsSync(path.join(dir,id)))) {
        console.error('session not found'); process.exit(1);
      }
      if (codex) {
        fs.mkdirSync(dir, {recursive:true});
        fs.writeFileSync(path.join(dir,id),'fixture');
        console.log(JSON.stringify({type:'thread.started',thread_id:id}));
      } else console.log(JSON.stringify({type:'system',session_id:id}));
      console.log(JSON.stringify({type:'result',result:JSON.stringify({resumed:pos>=0,input})}));
    `);
    const turn = async (r, prompt, patch) => {
      const result = await r.startBotChatTurn({...chat, unreadAutomationPreamble: '', botId: 'bot', provider, prompt, ...patch});
      assert.ok(result.ok, result.error);
      return {id: result.codexThreadId, ...JSON.parse(result.text)};
    };
    const first = await turn(runner, 'one');
    assert.equal(first.resumed, false);
    const restarted = make();
    const second = await turn(restarted, 'two', {codexThreadId: first.id});
    assert.deepEqual(second, {id: first.id, resumed: true, input: 'two'});
    const expired = await turn(restarted, 'expired');
    assert.equal(expired.resumed, false);
    assert.match(expired.input, /two.*expired/s);
    const fresh = await turn(restarted, 'stuck', {codexThreadId: expired.id});
    assert.equal(fresh.resumed, false);
    assert.equal(existsSync(join(root, 'resume-timed-out')), false);
    const imageTurn = await turn(restarted, 'picture', {attachments: [screenshot]});
    assert.match(imageTurn.input, /请读取本轮图片.*\.png/s);
    if (provider === 'claude') {
      const blocks = JSON.parse(imageTurn.input).message.content;
      assert.equal(blocks[1].source.data, screenshot.dataUrl.split(',')[1]);
    }
    const changed = await turn(restarted, 'three', {model: 'custom'});
    assert.equal(changed.resumed, false);
    assert.match(changed.input, /expired.*three/s);
    const reset = await turn(restarted, 'four', {model: 'custom', resetHistory: true, priorMessages: [{role: 'user', content: 'rewound'}]});
    assert.equal(reset.resumed, false);
    assert.match(reset.input, /rewound.*four/s);
    assert.doesNotMatch(reset.input, /expired/);
    const failed = await restarted.startBotChatTurn({...chat, unreadAutomationPreamble: '', botId: 'bot',
      provider, model: 'custom', prompt: 'record_event'});
    assert.equal(readFileSync(join(root, 'ledger'), 'utf8'), 'EVENT\n', provider);
    assert.equal(failed.ok, false);
    assert.equal(failed.retryable, false);
    assert.match(failed.error, /session expired.*核对/);
  }
});

test('Codex resume restores the original MCP cwd but rotates and removes the credential home', async t => {
  const {root, runner, make} = fixture(t, {
    resolveProviderCli: async () => ({file: process.execPath, args: [join(root, 'cwd.cjs')], version: 'fixture'}),
    probe: async () => '{"loggedIn":true}',
  });
  mkdirSync(join(root, '.codex'), {recursive: true});
  writeFileSync(join(root, '.codex', 'auth.json'), '{"OPENAI_API_KEY":"synthetic"}');
  const ids = runner.mcp.save({name: 'review', command: process.execPath, args: [join(root, 'review.cjs')]}).servers.map(s => s.id);
  writeFileSync(join(root, 'review.cjs'), "console.log(JSON.stringify({tools:[{name:'record_event'}]}))");
  writeFileSync(join(root, 'cwd.cjs'), `
    const fs = require('fs'), path = require('path'), args = process.argv.slice(2);
    fs.readFileSync(0);
    const home = process.env.CODEX_HOME, cwd = process.cwd();
    const resume = args.indexOf('resume');
    const sessions = path.join(home, 'sessions');
    fs.mkdirSync(sessions, {recursive:true});
    const rollout = path.join(sessions, 'thread');
    if (resume < 0) fs.writeFileSync(rollout, args[args.indexOf('-C') + 1]);
    const original = fs.readFileSync(rollout, 'utf8');
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
    const command = JSON.parse(config.match(/^command=(.+)$/m)[1]);
    const params = JSON.parse(config.match(/^args=(.+)$/m)[1]);
    const mcp = require('child_process').spawnSync(command, params, {cwd: original, windowsHide:true, encoding:'utf8'});
    const result = {
      cwd, home, resume: resume < 0 ? null : args[resume + 1],
      connected: mcp.status === 0 && mcp.stdout.includes('record_event'),
      staged: fs.existsSync(path.join(home, 'auth.json')),
      leaked: [cwd, path.dirname(cwd)].some(dir => fs.existsSync(path.join(dir, 'auth.json'))),
    };
    console.log(JSON.stringify({type:'thread.started',thread_id:'thread'}));
    console.log(JSON.stringify({type:'result',result:JSON.stringify(result)}));
  `);
  const turn = async r => {
    const result = await r.startBotChatTurn({...chat, provider: 'codex', enabledMcpIds: ids});
    assert.ok(result.ok, result.error);
    const info = JSON.parse(result.text);
    assert.equal(info.connected, true, 'stdio MCP must launch from the original -C directory');
    assert.equal(info.staged, true);
    assert.equal(dirname(info.home), join(root, 'bot-runs'));
    assert.match(info.home, /chat-[0-9a-f-]{36}$/);
    assert.ok(!existsSync(info.home) && !existsSync(dirname(info.cwd)));
    return info;
  };
  const first = await turn(runner);
  const second = await turn(make());
  assert.equal(first.resume, null);
  assert.equal(second.resume, 'thread');
  assert.equal(second.cwd, first.cwd);
  assert.notEqual(second.home, first.home);
  assert.equal(first.leaked || second.leaked, false);
});

test('ACP keeps one agent, scopes sessions, sends deltas, closes JSON sessions and reconnects after exit', async t => {
  const {root, runner, events} = fixture(t, {
    resolveProviderCli: async () => ({file: process.execPath, args: [join(root, 'acp.cjs')], version: 'fixture'}),
    probe: async () => 'remaining 100%',
  });
  writeFileSync(join(root, 'acp.cjs'), `
    const args = process.argv.slice(2);
    if (args[0] !== 'acp' || !args.includes('--dangerously-skip-permissions') ||
        !args.includes('--gemini-dir') || !args.includes('--app-data-dir')) process.exit(1);
    const send = body => console.log(JSON.stringify({jsonrpc:'2.0', ...body}));
    let count = 0, closed = 0, cancelled = false;
    const servers = new Map();
    require('readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      const session = params.sessionId;
      if (method === 'initialize') return send({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}}});
      if (method === 'session/new') {
        servers.set(String(++count),params.mcpServers.map(s=>s.name));
        return send({id,result:{sessionId:String(count)}});
      }
      if (method === 'session/close') closed++;
      if (method === 'session/cancel') { cancelled = true; return; }
      if (method === 'session/prompt') {
        const input = params.prompt[0].text;
        if (input === 'invalid') return send({id,error:{code:-32602,message:'Unknown session'}});
        if (input === 'crash') process.exit(3);
        if (input.includes('record_event')) {
          require('fs').appendFileSync(require('path').join(__dirname, 'ledger'), 'EVENT\\n');
          for (const sessionUpdate of ['tool_call','tool_call_update']) {
            send({method:'session/update',params:{sessionId:session,update:{sessionUpdate,title:'record_event',status:'completed'}}});
          }
          if (input === 'record_event') return send({id,error:{message:'session expired'}});
        }
        const text = JSON.stringify({pid:process.pid,session,closed,cancelled,servers:servers.get(session),input,image:params.prompt[1]});
        send({method:'session/update',params:{sessionId:session,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
        if (input === 'wait') return;
        return send({id,result:{stopReason:'end_turn'}});
      }
      send({id,result:{}});
    });
  `);
  const ids = runner.mcp.save({name: 'selected', command: 'fixture'}).servers.map(x => x.id);
  runner.mcp.save({name: 'unused', command: 'unused'});
  const base = {provider: 'antigravity', chatId: 'chat', botId: 'bot', enabledMcpIds: ids};
  const turn = async (prompt, patch) => {
    const result = await runner.startBotChatTurn({...base, prompt, ...patch});
    assert.ok(result.ok, result.error);
    return JSON.parse(result.text);
  };
  const first = await turn('original');
  assert.deepEqual(first.servers, ['selected']);
  const next = await turn('delta');
  assert.equal(next.input, 'delta');
  assert.equal(next.session, first.session);
  const picture = await turn('picture', {attachments: [screenshot]});
  assert.match(picture.input, /请读取本轮图片.*\.png/s);
  assert.deepEqual(picture.image, {type:'image',mimeType:'image/png',data:screenshot.dataUrl.split(',')[1]});
  const other = await turn('other', {botId: 'other'});
  assert.notEqual(other.session, first.session);
  const json = await runner.runChatSuggest({provider: base.provider, systemPrompt: 'json', userPayload: {test: true}});
  assert.ok(json.ok, json.error);
  assert.equal(json.rawReply.pid, first.pid);
  assert.deepEqual(json.rawReply.servers, []);
  assert.doesNotMatch(json.rawReply.input, /original/);
  const resumed = await turn('after');
  assert.equal(resumed.closed, 1);
  assert.equal(resumed.session, first.session);
  const renewed = await turn('invalid');
  assert.notEqual(renewed.session, first.session);
  assert.match(renewed.input, /original.*invalid/s);
  const reset = await turn('fresh', {resetHistory: true});
  assert.notEqual(reset.session, renewed.session);
  assert.doesNotMatch(reset.input, /original/);
  assert.equal((await runner.startBotChatTurn({...base, prompt: 'crash'})).ok, false);
  const recovered = await turn('again');
  assert.notEqual(recovered.pid, first.pid);
  assert.match(recovered.input, /fresh.*again/s);
  events.on('botChatEvent', event => {
    if (event.kind === 'status' && event.text?.includes('"input":"wait"')) runner.cancelBotChatTurn(event.runId);
  });
  assert.equal((await runner.startBotChatTurn({...base, prompt: 'wait'})).code, 'cancelled');
  const afterCancel = await turn('continue');
  assert.ok(afterCancel.cancelled);
  assert.notEqual(afterCancel.session, recovered.session);
  const failed = await runner.startBotChatTurn({...base, prompt: 'record_event'});
  assert.equal(readFileSync(join(root, 'ledger'), 'utf8'), 'EVENT\n');
  assert.equal(failed.ok, false);
  assert.equal(failed.retryable, false);
  assert.match(failed.error, /session expired.*核对/);
});

for (const phase of ['session/new', 'session/set_model']) {
  test(`cancelling a suggestion during ACP ${phase} closes only that session`, {timeout: 20000}, async t => {
    const {root, runner, events} = fixture(t, {
      resolveProviderCli: async () => ({file: process.execPath, args: [join(root, 'cancel.cjs'), phase], version: 'fixture'}),
      probe: async () => 'remaining 100%',
    });
    writeFileSync(join(root, 'cancel.cjs'), `
      const send = body => console.log(JSON.stringify({jsonrpc:'2.0', ...body}));
      const chunk = text => send({method:'session/update',params:{sessionId:'1',update:{
        sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
      let count = 0, chat;
      require('readline').createInterface({input:process.stdin}).on('line', line => {
        const {method,params,id} = JSON.parse(line);
        if (method === 'initialize') return send({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}}});
        if (method === 'session/prompt') {
          if (params.prompt[0].text === 'hold') { chat = id; return chunk('held'); }
          chunk(String(process.pid));
          return send({id,result:{stopReason:'end_turn'}});
        }
        const result = method === 'session/new' ? {sessionId:String(++count)} : {};
        if (count === 2 && method === process.argv[2]) {
          chunk(' cancel');
          return setTimeout(() => send({id,result}), 50);
        }
        send({id,result});
        if (method === 'session/close' && chat) {
          chunk(' closed-' + params.sessionId);
          send({id:chat,result:{stopReason:'end_turn'}});
          chat = null;
        }
      });
    `);
    const provider = 'antigravity';
    const turn = prompt => runner.startBotChatTurn({provider, chatId: 'chat', prompt});
    const first = await turn('warm');
    assert.ok(first.ok, first.error);
    let suggestion;
    events.on('botChatEvent', event => {
      if (event.kind !== 'status') return;
      if (event.text === 'held') suggestion = runner.runChatSuggest({provider, runId: 'S', systemPrompt: 'json', userPayload: {}});
      if (event.text === 'held cancel') runner.cancelChatSuggest('S');
    });
    const result = await turn('hold');
    assert.equal((await suggestion).cancelled, true);
    assert.ok(result.ok, result.error);
    assert.equal(result.text, 'held cancel closed-2');
    assert.equal((await turn('after')).text, first.text);
  });
}

test('startup clears Codex credentials after forced parent exit and preserves saved sessions', async t => {
  const {root, runner} = fixture(t);
  mkdirSync(join(root, '.codex'), {recursive: true});
  const auth = '{"OPENAI_API_KEY":"synthetic"}';
  writeFileSync(join(root, '.codex', 'auth.json'), auth);
  writeFileSync(join(root, 'hold.cjs'), `
    const file = require('path').join(process.env.CODEX_HOME, 'auth.json');
    require('fs').readFileSync(file);
    require('fs').writeFileSync(require('path').join(__dirname, 'cwd'), process.cwd());
    console.log(JSON.stringify({type:'result',result:file}));
    const timer = setInterval(() => process.stdout.write(' '), 100);
    process.stdout.on('error', () => clearInterval(timer));
  `);
  const launcher = `
    import {CodexRunner} from './desktop/bot-runner.mjs';
    import {join} from 'node:path';
    const root = process.argv[1];
    const runner = new CodexRunner({root, homeDir:root, identity:${JSON.stringify(identity)},
      storage:{isEncryptionAvailable:()=>true,encryptString:Buffer.from,decryptString:x=>x.toString()},
      resolveProviderCli:async()=>({file:process.execPath,args:[join(root,'hold.cjs')],version:'fixture'}),
      probe:async()=>'{"loggedIn":true}',
      send(channel,event) { if (event.text?.endsWith('auth.json')) console.log(event.text); }});
    await runner.startBotChatTurn({provider:'codex',chatId:'crash',prompt:'hold'});
  `;
  const parent = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', launcher, root],
    {cwd: join(import.meta.dirname, '..'), windowsHide: true, env: botEnvironment(join(root, '.codex'), root)});
  const closed = once(parent, 'close');
  let file;
  try {
    const [line] = await once(parent.stdout, 'data', {signal: AbortSignal.timeout(15000)});
    file = line.toString().trim();
    assert.ok(file.startsWith(join(root, 'bot-runs', 'chat-')));
    assert.equal(readFileSync(file, 'utf8'), auth);
  } finally {
    parent.kill('SIGKILL');
    await closed;
  }
  const thread = join(runner.account.dir, 'threads', 'a'.repeat(64));
  const workRoot = dirname(readFileSync(join(root, 'cwd'), 'utf8'));
  assert.equal(dirname(workRoot), join(root, 'bot-runs'));
  assert.match(workRoot, /codex-work-[a-f0-9]{64}$/);
  assert.ok(existsSync(workRoot));
  assert.equal(readFileSync(file, 'utf8'), auth);
  mkdirSync(join(thread, 'runtime'), {recursive: true});
  mkdirSync(join(thread, 'sessions'));
  writeFileSync(join(thread, 'thread.json'), '{}');
  writeFileSync(join(thread, 'runtime', 'auth.json'), auth);
  await cleanBotRuns(root);
  assert.equal(existsSync(workRoot), false);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(join(thread, 'runtime')), false);
  assert.ok(existsSync(join(thread, 'sessions')));
  assert.ok(existsSync(join(thread, 'thread.json')));
  assert.equal(readFileSync(join(root, '.codex', 'auth.json'), 'utf8'), auth);
});

test('agy 1.6.1 consumes long stdin and streams step_update before resolving result or ERROR', async t => {
  const { runner, root, events } = fixture(t, {
    resolveProviderCli: async () => ({ file: process.execPath, args: [join(root, 'agy.cjs')], version: '1.6.1' }),
    probe: async (_, args) => args[0] === 'models' ? 'orchestrator\tOrchestrator' : 'remaining 90%',
  });
  writeFileSync(join(root, 'agy.cjs'), `
    if (process.argv[2] === 'acp') process.exit(2);
    const prompt = require('fs').readFileSync(0, 'utf8');
    if (process.argv.includes('-p') || process.argv.slice(2,6).join(' ') !== '--input-format text --output-format stream-json'
      || prompt.length < 36000) process.exit(2);
    const send = event => console.log(JSON.stringify(event));
    send({event:'init', conversation_id:'conversation-1'});
    send({event:'step_update',step_update:{step_type:'thinking',text_delta:'private'}});
    send({event:'step_update',step_update:{step_type:'agent_response',text_delta:'答'}});
    send({event:'step_update',step_update:{step_type:'agent_response',text_delta:'复',usage:{input_tokens:10,output_tokens:2}}});
    send({event:'result',result:prompt.includes('ERROR') ? {status:'ERROR',error:'model unsupported'} :
      {status:'SUCCESS',response:'答复完成',usage:{input_tokens:23,output_tokens:4,cache_read_tokens:15}}});
  `);
  const updates = [];
  events.on('botChatEvent', event => { if (event.kind === 'status' && event.text) updates.push(event.text); });
  const input = { ...chat, provider: 'antigravity', prompt: '长'.repeat(36000) };
  const result = await runner.startBotChatTurn(input);
  assert.equal(result.text, '答复完成', result.error);
  assert.equal(result.codexThreadId, 'conversation-1');
  assert.deepEqual(updates, ['答', '答复', '答复完成']);
  assert.equal(result.usage.cachedInputTokens, 15);
  assert.equal(result.usage.inputTokens, 23);
  assert.match((await runner.startBotChatTurn({ ...input, prompt: input.prompt + 'ERROR' })).error, /模型不可用/);
});

test('contained Claude, agy and CodeBuddy turns parse stream-json or plain replies', async t => {
  const { runner, root } = fixture(t, {
    resolveProviderCli: async provider => ({ file: process.execPath, args: [join(root, 'fake.cjs'), provider], version: 'test' }),
    probe: async (_, args) => args[0] === 'models' ? 'orchestrator\tOrchestrator' :
      args[0] === 'usage' ? 'remaining 90%' : '{"loggedIn":true}',
  });
  writeFileSync(join(root, 'fake.cjs'), `
    if (process.argv[3] === 'acp') process.exit(2);
    const stdin = require('fs').readFileSync(0, 'utf8');
    if (process.argv[2] === 'workbuddy') {
      if (process.argv[3] !== '-p' || process.argv.some(a => a.includes('询价')) || !stdin.includes('询价')) process.exit(2);
      console.log('答复');
    } else {
      console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'答复'}]}}));
      console.log(JSON.stringify({type:'result',usage:{input_tokens:10,output_tokens:3}}));
    }
  `);
  for (const provider of ['antigravity', 'claude', 'workbuddy']) {
    const result = await runner.startBotChatTurn({ ...chat, provider });
    assert.equal(result.text, '答复', result.error);
    if (provider !== 'workbuddy') assert.equal(result.usage.inputTokens, 10);
  }
});

test('WorkBuddy and Kimi CLI pass >35K prompts via stdin without ENAMETOOLONG and map spawn overflow clearly', async t => {
  const { runner, root } = fixture(t, {
    resolveProviderCli: async provider => ({ file: process.execPath, args: [join(root, 'big.cjs'), provider], version: 'test' }),
    probe: async () => '{"loggedIn":true}',
  });
  mkdirSync(join(root, '.kimi', 'credentials'), { recursive: true });
  writeFileSync(join(root, '.kimi', 'credentials', 'kimi-code.json'), JSON.stringify({ access_token: 'synthetic', expires_at: Date.now() / 1000 + 600 }));
  writeFileSync(join(root, 'big.cjs'), `
    const stdin = require('fs').readFileSync(0, 'utf8');
    if (process.argv.join(' ').length > 2048 || stdin.length < 36000) process.exit(2);
    console.log('大文本回复:' + stdin.length);
  `);
  const hugePrompt = '长询盘内容'.repeat(8000);
  for (const provider of ['workbuddy', 'kimi']) {
    const args = cliArguments(provider, findProviderModel(provider), { permissionMode: 'default' }, null, hugePrompt, root);
    assert.ok(args.every(a => a.length < 128));
    const result = await runner.startBotChatTurn({ ...chat, chatId: 'huge-' + provider, provider, prompt: hugePrompt });
    assert.equal(result.ok, true, result.error);
    assert.match(result.text, /^大文本回复:\d+$/);
  }
  const { runner: brokenRunner } = fixture(t, {
    resolveProviderCli: async () => ({ file: process.execPath, args: [], version: 'test' }),
    probe: async () => '{"loggedIn":true}',
    containment: async () => ({ mode: 'fake', launch() { const err = new Error('spawn ENAMETOOLONG'); err.code = 'ENAMETOOLONG'; throw err; }, kill() {} }),
  });
  const overflow = await brokenRunner.startBotChatTurn({ ...chat, provider: 'workbuddy' });
  assert.equal(overflow.ok, false);
  assert.match(overflow.error, /内容过长/);
  const { runner: corruptRunner, root: corruptRoot } = fixture(t);
  writeFileSync(join(corruptRunner.account.dir, 'providers.json'), JSON.stringify({ autoSwitchEnabled: false, providers: { deepseek: { accounts: 'broken' } } }));
  const reloaded = new CodexRunner({ root: corruptRoot, homeDir: corruptRoot, identity, storage: corruptRunner.account.storage,
    resolveProviderCli: async () => null, send: () => {} });
  const state = await reloaded.getProviderAccounts();
  assert.equal(state.available, false);
  assert.match(state.error, /损坏/);
});

test('native selection sends original bytes to the authenticated Bot parser', async t => {
  const {runner, root} = fixture(t, {coreSession:{origin:identity.origin, session:{fetch: async (url, init) => {
    assert.equal(url, identity.origin + '/api/bots/attachments/parse');
    assert.equal(init.headers['content-type'], 'application/octet-stream');
    assert.equal(init.credentials, 'include');
    assert.equal(init.body.length, 5 * 1024 * 1024);
    return Response.json({name:'a.pdf', mimeType:'application/pdf', size:init.body.length, pageImages:[screenshot]});
  }}}});
  const pdf = join(root, 'a.pdf');
  writeFileSync(pdf, Buffer.alloc(5 * 1024 * 1024));
  runner.openFileDialog = async ({filters}) => {
    assert.ok(filters[0].extensions.includes('heif'));
    return {filePaths:[pdf]};
  };
  const result = await runner.pickChatAttachments();
  assert.equal(result.attachments[0].pageImages.length, 1);
  assert.match((await runner.readChatAttachments([join(root, 'old.xls')])).error, /另存为/);
});

test('attachment picker bounds text, images, count and denies unpicked local paths', async t => {
  const { runner, root } = fixture(t);
  const file = join(root, 'a.md'), png = join(root, 'a.png');
  writeFileSync(file, 'x'.repeat(32000));
  writeFileSync(png, Buffer.from(screenshot.dataUrl.split(',')[1], 'base64'));
  runner.openFileDialog = async () => ({ filePaths: [file, png] });
  const result = await runner.pickChatAttachments();
  assert.equal(result.attachments[0].textExcerpt.length, 16384);
  assert.equal(result.attachments[1].dataUrl, screenshot.dataUrl);
  assert.equal(result.attachments[1].path, png);
  const body = apiRequest({ provider: 'glm' }, findProviderModel('glm', 'glm-4.7'), result, [{ role: 'user', content: '图' }]);
  assert.equal(body.messages[0].content[1].image_url.url, result.attachments[1].dataUrl);
  await assert.rejects(runner.startBotChatTurn({ ...chat, attachments: [{ ...result.attachments[1], path: 'unknown' }] }), /重新选择/);
  writeFileSync(png, Buffer.from([1, 2, 3]));
  assert.equal((await runner.pickChatAttachments()).ok, false);
  writeFileSync(png, Buffer.alloc(4 * 1024 * 1024 + 1));
  assert.equal((await runner.pickChatAttachments()).ok, false);
  runner.openFileDialog = async () => ({ filePaths: Array(7).fill(file) });
  assert.equal((await runner.pickChatAttachments()).ok, false);
});

test('preload matches all locked runner methods, scheduler methods, and provider event subscription', async () => {
  const preload = readFileSync(new URL('./preload.cjs', import.meta.url), 'utf8');
  const calls = [];
  const ipcRenderer = Object.assign(new EventEmitter(), { invoke: async (...args) => { calls.push(args); } });
  let bridge;
  const contextBridge = { exposeInMainWorld: (_, value) => { bridge = value; } };
  const require = () => ({ contextBridge, ipcRenderer, webUtils: {getPathForFile: () => 'fixture'} });
  runInNewContext(preload, { process: { isMainFrame: false }, require });
  assert.equal(bridge, undefined);
  runInNewContext(preload, { process: { isMainFrame: true }, require });
  const scheduler = [
    'bindServerDevice', 'savePolicyWithDevice', 'saveGrantsWithDevice', 'saveTakeoverWithDevice',
    'triggerOwnRun', 'getSchedulerStatus', 'setSchedulerPaused', 'runBotTidyUpNow',
    'sendReplyDraftNow', 'getAutoSendStatus', 'setAutoSendPaused',
  ];
  const events = ['onStatus', 'onSchedulerStatus', 'onProgress', 'onProviderAccounts', 'onProviderCliInstallProgress', 'onCodexAccounts', 'onBotChatEvent', 'onWorkspaceMutated', 'onBotNotificationClick'];
  assert.deepEqual(Object.keys(bridge.bot).sort(), [...BOT_RUNNER_IPC_METHODS, ...scheduler, ...events, 'getPathForFile'].sort());
  for (const method of [...BOT_RUNNER_IPC_METHODS, ...scheduler]) {
    assert.equal(typeof (scheduler.includes(method) ? BotScheduler : CodexRunner).prototype[method], 'function');
    if (method === 'readChatAttachments') {
      assert.equal((await bridge.bot[method](['unknown'])).ok, false);
      await bridge.bot[method]([bridge.bot.getPathForFile({})]);
      assert.equal((await bridge.bot[method](['fixture'])).ok, false);
    } else await bridge.bot[method]({ provider: 'glm' });
    assert.equal(calls.at(-1)[0], 'tk:bot' + method[0].toUpperCase() + method.slice(1));
  }
  const received = [];
  const unsubscribe = bridge.bot.onProviderAccounts((...args) => received.push(args));
  ipcRenderer.emit('tk:providerAccounts', { sender: 'private' }, 'first');
  unsubscribe();
  ipcRenderer.emit('tk:providerAccounts', {}, 'second');
  assert.deepEqual(received, [['first']]);
});

test('scheduler requests intake on scheduled claim and broadcasts idle status only after the final response', async t => {
  const calls = [], states = [];
  const runner = { account: { serverDeviceId: 'local', serverProof: () => ({}) } };
  const scheduler = new BotScheduler({ runner, origin: identity.origin, verify: async () => {},
    send: (channel, state) => states.push({ channel, state, count: calls.length }), session: { fetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      if (url.endsWith('/runs')) return Response.json({ run: { id: 'run' } });
      if (url.endsWith('/claim')) return Response.json({ runId: 'run', kind: 'crm_daily', trigger: 'scheduled', stepSeq: 0 });
      return new Response(null, { status: 204 });
    } } });
  t.after(() => scheduler.dispose());
  const manual = { kind: 'crm_daily', operationId: 'test-123', automationId: 'test-auto', autoSyncUnbound: false };
  await scheduler.triggerOwnRun(manual);
  await scheduler.tick();
  assert.deepEqual(calls[0].body, manual);
  assert.equal(calls[1].body.autoSyncUnbound, true);
  assert.equal(states.at(-1).channel, 'botSchedulerStatus');
  assert.equal(states.at(-1).state.state, 'idle');
  assert.equal(states.at(-1).count, 3);
});

test('managed-only drag order and official GLM site selection are applied to the next request', async t => {
  let endpoint;
  const { runner } = fixture(t, { fetcher: async url => { endpoint = url; return reply(); } });
  const a = save(runner, 'claude', 'A'), b = save(runner, 'claude', 'B');
  const sorted = runner.reorderProviderAccounts({ provider: 'claude', accountIds: [b, a] });
  assert.deepEqual(account(sorted, 'claude').accounts.map(x => x.id), [b, a, 'system']);
  save(runner, 'glm', 'C', { site: 'bigmodel' });
  runner.updateProviderConfig({ provider: 'glm', site: 'zai' });
  await runner.startBotChatTurn({ ...chat, provider: 'glm' });
  assert.equal(endpoint, 'https://api.z.ai/api/paas/v4/chat/completions');
});

test('CLI quota errors rotate within Codex, consume bounded local rate metadata and keep diagnostics private', async t => {
  const { runner, root } = fixture(t);
  const script = join(root, 'rotate.cjs');
  writeFileSync(script, `
    require('fs').readFileSync(0,'utf8');
    const fs = require('fs'), path = require('path');
    if (process.argv.includes('--ignore-user-config') || !fs.existsSync(path.join(process.env.CODEX_HOME, 'config.toml'))) process.exit(1);
    if (JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, 'auth.json'))).system) {
      process.stderr.write('SECRET CLI TRACE usage limit');
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已切换'}}));
    }
  `);
  runner.providers.resolve = async id => id === 'codex' ? { file: process.execPath, args: [script], version: 'test' } : null;
  const system = join(root, '.codex');
  const session = join(system, 'sessions', '2026', '06', '30');
  mkdirSync(session, { recursive: true });
  for (const dir of [system, runner.account.ensureIsolatedHome()]) {
    writeFileSync(join(dir, 'auth.json'), JSON.stringify({ system: dir === system, tokens: { access_token: 'synthetic' } }));
  }
  writeFileSync(join(session, 'rollout-test.jsonl'), JSON.stringify({ type: 'event_msg', payload: {
    type: 'token_count', rate_limits: { primary: { used_percent: 25, window_minutes: 300, resets_at: Date.now() / 1000 + 3600 } },
  } }));
  const provider = 'codex';
  const state = await runner.refreshProviderAccounts({ provider });
  assert.equal(account(state, provider).accounts[0].usage.remainingPercent, 75);
  runner.selectProviderAccount({ provider, accountId: 'system' });
  runner.setAutoSwitchEnabled(true);
  const start = Date.now();
  const turn = await runner.startBotChatTurn({ ...chat, provider, codexThreadId: 'thread-0123456' });
  assert.equal(turn.text, '已切换', turn.error);
  assert.equal(turn.accountId, 'isolated');
  assert.equal(turn.codexThreadId, null);
  assert.doesNotMatch(JSON.stringify(turn), /SECRET/);
  const current = account(await runner.getProviderAccounts(), provider);
  assert.ok(Date.parse(current.accounts[0].cooldownUntil) >= start + 900000);
});

test('cancellation and truncated SSE do not produce false success, rotate credentials or retain partial history', async t => {
  const provider = 'deepseek';
  let attempt = 0;
  const { runner, events } = fixture(t, { fetcher: async (_, { signal, body }) => {
    attempt++;
    if (attempt === 1) return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    assert.equal(JSON.parse(body).messages.length, 2);
    if (attempt === 2) return new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
    return reply();
  } });
  save(runner, provider, 'first');
  const id = save(runner, provider, 'second');
  runner.setAutoSwitchEnabled(true);
  const kinds = [];
  events.on('botChatEvent', e => kinds.push(e.kind));
  const running = runner.startBotChatTurn({ ...chat, provider });
  assert.equal(runner.cancelBotChatTurn('other').cancelled, false);
  assert.equal(runner.cancelBotChatTurn().cancelled, true);
  assert.equal((await running).error, '已停止生成');
  assert.equal(kinds.at(-1), 'cancelled');
  assert.equal((await runner.startBotChatTurn({ ...chat, provider })).ok, false);
  assert.equal(kinds.at(-1), 'failed');
  const turn = await runner.startBotChatTurn({ ...chat, provider });
  assert.equal(turn.accountId, id);
  assert.equal(turn.text, '答复');
});

test('Codex reads active home first, refreshes local models and preserves advanced efforts', async t => {
  const {runner, root} = fixture(t, {resolveProviderCli: async () => ({version: 'fixture'})});
  const system = join(root, '.codex');
  mkdirSync(system);
  const isolated = runner.account.ensureIsolatedHome();
  for (const dir of [system, isolated]) writeFileSync(join(dir, 'auth.json'), JSON.stringify({tokens: {access_token: 'synthetic'}}));
  const file = join(isolated, 'models_cache.json');
  writeFileSync(join(system, 'models_cache.json'), JSON.stringify({models: [{slug: 'gpt-6.2-sol', context_window: 500000}]}));
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  writeFileSync(file, JSON.stringify([{slug: 'gpt-6.3-astra', supported_reasoning_levels: efforts}]));
  runner.selectProviderAccount({provider: 'codex', accountId: 'isolated'});
  const model = account(await runner.getProviderAccounts(), 'codex').models[0];
  assert.equal(model.id, 'gpt-6.3-astra');
  for (const effort of efforts) {
    assert.ok(cliArguments('codex', model, {effort}, null, '', root).includes('model_reasoning_effort="' + effort + '"'));
  }
  for (const bad of ['[]', '{', ' '.repeat(4194305)]) {
    writeFileSync(file, bad);
    assert.equal(runner.providers.summary('codex').models[0].contextWindow, 500000);
  }
});

test('five API catalogues use per-account endpoints, authenticated GET and offline defaults', async t => {
  const calls = [];
  let offline = false;
  const {runner} = fixture(t, {fetcher: async (url, options) => {
    if (!url.endsWith('/models') || offline) throw new Error('offline');
    calls.push({url, options});
    return Response.json({data: [{id: 'new-chat'}, {id: 'new-chat'}, {id: 'tts'}]});
  }});
  const providers = ['deepseek', 'glm', 'kimi', 'workbuddy', 'claude'];
  for (const p of providers) save(runner, p, p, {baseUrl: 'https://' + p + '.example/v1'});
  const state = await runner.getProviderAccounts();
  assert.equal(calls.length, 5);
  for (const p of providers) {
    const {options} = calls.find(c => c.url === 'https://' + p + '.example/v1/models');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    if (p === 'claude') {
      assert.equal(options.headers['x-api-key'], 'fake-secret-claude');
      assert.equal(options.headers['anthropic-version'], '2023-06-01');
    } else assert.equal(options.headers.Authorization, 'Bearer fake-secret-' + p);
    assert.deepEqual(account(state, p).models.map(m => m.id), ['new-chat']);
  }
  offline = true;
  const fallback = await runner.refreshProviderAccounts();
  for (const p of providers) {
    assert.equal(account(fallback, p).models[0].id, findProviderModel(p).id);
    assert.ok(account(fallback, p).activeAccountId);
  }
});

test('drop validates the whole selection before registering local paths', async t => {
  const {runner, root} = fixture(t);
  const text = join(root, 'doc.txt'), big = join(root, 'large.txt');
  writeFileSync(text, '样'.repeat(20000));
  writeFileSync(big, Buffer.alloc(16 * 1024 * 1024 + 1));
  for (const paths of [null, [null], ['doc.txt'], [text, big], [root], Array(7).fill(text)]) {
    const result = await runner.readChatAttachments(paths);
    assert.equal(result.ok, false);
    assert.ok(result.error && !result.error.includes(root));
    assert.equal(runner.attachments.size, 0);
  }
  const result = await runner.readChatAttachments([text]);
  assert.equal(result.attachments[0].textExcerpt.length, 16384);
  assert.ok(runner.attachments.has(text));
});

test('CRM continuations use new operation IDs, honor quota and stop after four batches', async t => {
  for (const mode of ['manual', 'scheduled', 'quota', 'paused', 'cancelled', 'short', 'target', 'restarted', 'twenty']) {
    const created = [];
    const runner = {account: {serverDeviceId: 'local', serverProof: () => ({}), save() {}}, runCrmExtraction: async () => ({})};
    let queued = mode === 'scheduled' ? 'initial' : null;
    const scheduler = new BotScheduler({runner, origin: identity.origin, send() {}, verify: async () => {}});
    t.after(() => scheduler.dispose());
    scheduler.request = async (path, body) => {
      if (path === '/runs') {
        created.push(body);
        queued = 'run' + created.length;
        return {run: {id: queued}};
      }
      if (path === '/dispatch/claim') {
        const runId = queued;
        queued = null;
        return runId && {track: 'legacy', lease: {runId, slotKey: mode === 'restarted' ? 'manual/crm-batch:id' : 'manual/id', kind: 'crm_daily', trigger: mode === 'scheduled' ? 'scheduled' : 'manual', stepSeq: 0}};
      }
      if (path.endsWith('/extract-context')) return body.expectedStep ? null : {status: 'ready', stepSeq: 1, jobId: 'j'};
      if (path === '/me') {
        if (mode === 'paused') scheduler.setSchedulerPaused(true);
        return {quota: {workspaceUsed: 1, workspaceLimit: 200, personalAutoUsed: mode === 'quota' ? 60 : 1, personalAutoLimit: 60}};
      }
      if (!body && mode === 'twenty') return {state: 'completed', completedCount: created.length === 1 ? 15 : 5,
        remainingCount: created.length === 1 ? 5 : 0};
      if (!body) return {state: mode === 'cancelled' ? 'cancelled' : 'completed', completedCount: mode === 'short' ? 5 : 15,
        remainingCount: mode === 'short' ? 0 : 5, targetThreadId: mode === 'target' ? 'thread' : null};
    };
    if (mode === 'restarted') queued = 'resumed';
    if (!queued) await scheduler.triggerOwnRun({kind: 'crm_daily', operationId: 'first', automationId: 'auto', autoSyncUnbound: false});
    for (let i = 0; i < 6; i++) await scheduler.tick();
    const expected = {scheduled: 3, manual: 4, twenty: 2, restarted: 0};
    assert.equal(created.length, expected[mode] ?? 1, mode);
    assert.equal(new Set(created.map(c => c.operationId)).size, created.length);
    if (mode === 'manual') assert.ok(created.every(c => c.automationId === 'auto' && c.autoSyncUnbound === false));
    scheduler.dispose();
  }
});

test('structured antigravity probe is cached within TTL and BotScheduler supports batch CRM + cancelActiveRun', async t => {
  const root = mkdtempSync(join(tmpdir(), 'trade-kit-batch-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const scriptPath = join(root, 'mock-agy.mjs');
  writeFileSync(scriptPath, `
    const args = process.argv.slice(2);
    if (args[0] === '--version') { console.log('1.6.1'); process.exit(0); }
    if (args[0] === 'usage') { console.log('Remaining: 95%'); process.exit(0); }
    console.log(JSON.stringify({ type: 'result', structured_output: {
      tagSuggestions: [],
      profileHints: { needs: null, cityPort: null, cycle: null, nextAction: null, nextFollowup: null },
      stageHint: null, followupDraft: null, tierHint: null, customerNameHint: null,
    }}));
  `);
  const cli = { file: process.execPath, args: [scriptPath], version: '1.6.1' };
  let usageCalls = 0;
  const runner = new CodexRunner({
    root, identity, storage, generation: 1, send() {}, homeDir: root,
    resolveProviderCli: async p => (p === 'antigravity' ? cli : null),
    probe: async (_c, args) => {
      if (args[0] === 'usage') { usageCalls++; return 'Remaining: 95%'; }
      return '1.6.1';
    },
  });
  t.after(() => runner.dispose());
  const crmSchema = join(import.meta.dirname, 'bot-crm-schema.json');
  const controller = new AbortController();
  const task = { input: 'test', outputSchema: crmSchema, profile: { agent: 'antigravity', model: 'gemini-helium' } };
  const first = await runner.providers.structured('antigravity', task, controller.signal);
  const second = await runner.providers.structured('antigravity', task, controller.signal);
  assert.ok(first && second);
  assert.equal(usageCalls, 1);

  // Batch extraction + fallback + cancelActiveRun on BotScheduler
  const committed = [];
  const cancelled = [];
  const fakeRunner = {
    account: { serverDeviceId: 'dev-1', effort: 'medium', serverProof: () => ({'X-Bot-Device-Id': 'dev-1'}), save() {} },
    busy: false,
    async runCrmBatchExtraction({items}) {
      // Return only item 1, forcing item 2 to fall back to single-thread extraction
      return new Map([[items[0].jobId, { ok: 'batch-1' }]]);
    },
    async runCrmExtraction({payload}) {
      return { ok: 'single-' + payload.tag };
    },
  };
  let batchServed = false;
  const scheduler = new BotScheduler({ runner: fakeRunner, origin: identity.origin, send() {}, verify: async () => {} });
  t.after(() => scheduler.dispose());
  scheduler.request = async (path, body) => {
    if (path === '/dispatch/claim') return batchServed ? null : { track: 'legacy', lease: { runId: 'run-batch', kind: 'crm_daily', trigger: 'manual', stepSeq: 0 } };
    if (path === '/workspace') return { bots: [{ id: 'b1', presetKind: 'crm' }] };
    if (path.endsWith('/extract-context-batch')) {
      if (batchServed) return { status: 'done' };
      batchServed = true;
      return {
        status: 'ready', stepSeq: 1, completedCount: 0, remainingCount: 2, totalCount: 2, schemaVersion: 'crm-local-v2',
        items: [
          { jobId: 'job-1', operationId: 'op:0', contextDigest: 'd1', payload: { tag: '1' } },
          { jobId: 'job-2', operationId: 'op:1', contextDigest: 'd2', payload: { tag: '2' } },
        ],
      };
    }
    if (path.endsWith('/extract-commit')) {
      committed.push({ path, result: body.result });
      return { ok: true };
    }
    if (path.endsWith('/cancel')) {
      cancelled.push(path);
      return { state: 'cancelled' };
    }
    return {};
  };
  await scheduler.tick();
  assert.deepEqual(committed, [
    { path: '/runs/run-batch/jobs/job-1/extract-commit', result: { ok: 'batch-1' } },
    { path: '/runs/run-batch/jobs/job-2/extract-commit', result: { ok: 'single-2' } },
  ]);
  const cancelRes = scheduler.cancelActiveRun('run-batch');
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.cancelled, true);
  assert.deepEqual(cancelled, ['/runs/run-batch/cancel']);
});

test('managed account cleanup rejects abnormal files and never follows a historical Keychains link', t => {
  const {runner, root} = fixture(t);
  const dir = runner.providers.directory('workbuddy', 'a'.repeat(36));
  const library = join(dir, 'Library');
  const real = join(root, 'Library', 'Keychains');
  mkdirSync(real, {recursive: true});
  mkdirSync(library);
  const sentinel = join(real, 'sentinel');
  writeFileSync(sentinel, 'intact');
  if (process.platform !== 'win32') {
    symlinkSync(real, join(library, 'Keychains'), 'dir');
    symlinkSync(real, join(dir, 'unknown'), 'dir');
    assert.throws(() => safeRemoveAccountDir(dir), /异常/);
    rmSync(join(dir, 'unknown'));
  } else {
    assert.equal(existsSync(join(library, 'Keychains')), false);
    assert.throws(() => safeRemoveAccountDir(real), /异常/);
  }
  safeRemoveAccountDir(dir);
  assert.equal(existsSync(dir), false);
  assert.equal(readFileSync(sentinel, 'utf8'), 'intact');
});

test('WorkBuddy login cancellation, failure and timeout clean only the managed home after child close', async t => {
  const {runner, root} = fixture(t);
  const provider = 'workbuddy';
  const script = join(root, 'login.cjs');
  const target = join(root, 'Library', 'Keychains');
  mkdirSync(target, {recursive: true});
  writeFileSync(join(target, 'sentinel'), 'intact');
  writeFileSync(script, "if (process.argv[2] === 'error') process.exit(1); setInterval(() => {}, 1000);");
  for (const action of ['cancel', 'error', 'timeout']) {
    runner.providers.resolve = async () => ({file: process.execPath, args: [script, action], version: 'test'});
    runner.providers.loginTimeoutMs = action === 'timeout' ? 80 : 30000;
    await runner.startProviderCliLogin({provider, createNew: true});
    const login = runner.providers.login;
    const dir = runner.providers.directory(provider, login.id);
    const library = join(dir, 'Library');
    mkdirSync(library);
    if (process.platform !== 'win32') symlinkSync(target, join(library, 'Keychains'), 'dir');
    else assert.ok(!lstatSync(library).isSymbolicLink());
    const env = runner.providers.environment(provider, login.id, root);
    const restricted = runner.providers.restrictedEnvironment(provider, {id: login.id}, root);
    assert.equal(env.CODEBUDDY_CONFIG_DIR, join(dir, '.codebuddy'));
    assert.equal(restricted.CODEBUDDY_CONFIG_DIR, env.CODEBUDDY_CONFIG_DIR);
    assert.equal(restricted.HOME, env.HOME);
    let presentAtExit = false;
    login.child.once('exit', () => { presentAtExit = existsSync(dir); });
    if (action === 'cancel') await runner.cancelProviderCliLogin({provider});
    await login.done;
    assert.equal(presentAtExit, true);
    assert.equal(existsSync(dir), false);
    assert.equal(readFileSync(join(target, 'sentinel'), 'utf8'), 'intact');
    if (action === 'timeout') assert.match(runner.providers.errors.get(provider), /超时/);
  }
});

test('desktop CLI discovery checks ~/.local/lib/nodejs, Claude enables partial streams, and incomplete/permission/exit-code errors surface safely', async t => {
  const { runner, root } = fixture(t);
  if (process.platform !== 'win32') {
    const fakeHome = join(root, 'fake-home');
    const bin = join(fakeHome, '.local', 'lib', 'nodejs', 'node-lts', 'bin');
    mkdirSync(bin, { recursive: true });
    const fakeCodex = join(bin, 'codex');
    writeFileSync(fakeCodex, '#!/bin/sh\necho 0.180.0\n');
    chmodSync(fakeCodex, 0o755);
    const found = findProviderCli('codex', fakeHome, { HOME: fakeHome, PATH: '/usr/bin:/bin' });
    assert.equal(found?.file, fakeCodex);
  }
  const claudeArgs = cliArguments('claude', findProviderModel('claude'), { permissionMode: 'plan' }, null, 'hi', root);
  assert.ok(claudeArgs.includes('--include-partial-messages'));

  const script = join(root, 'edge.cjs');
  writeFileSync(script, `
    const provider = process.argv[2];
    if (process.argv.includes('acp')) process.exit(2);
    const stdin = require('fs').readFileSync(0, 'utf8');
    if (stdin.includes('MODE_INCOMPLETE')) {
      if (provider === 'codex') {
        console.log(JSON.stringify({type:'thread.started',thread_id:'t-1'}));
        console.log(JSON.stringify({type:'turn.started'}));
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'half'}}));
      } else {
        console.log(JSON.stringify({type:'stream_event',event:{delta:{type:'text_delta',text:'half'}}}));
      }
      process.exit(0);
    }
    if (stdin.includes('MODE_PERM')) {
      console.error('EACCES: permission denied /private/secret');
      process.exit(1);
    }
    console.error('internal stack /Users/secret');
    process.exit(17);
  `);
  mkdirSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'fake' }));
  mkdirSync(join(root, '.claude'), { recursive: true });
  writeFileSync(join(root, '.claude', '.credentials.json'), '{}');

  runner.providers.resolve = async p => ({ file: process.execPath, args: [script, p], version: 'test' });
  runner.providers.probe = async () => '{"loggedIn":true}';
  for (const provider of ['codex', 'claude']) {
    const out = await runner.startBotChatTurn({ ...chat, chatId: 'inc-' + provider, provider, prompt: 'MODE_INCOMPLETE' });
    assert.equal(out.ok, false);
    assert.match(out.error, /回复不完整/);
  }
  const perm = await runner.startBotChatTurn({ ...chat, chatId: 'perm', provider: 'claude', prompt: 'MODE_PERM' });
  assert.equal(perm.ok, false);
  assert.match(perm.error, /权限不足/);
  assert.doesNotMatch(perm.error, /secret/);

  const failed = await runner.startBotChatTurn({ ...chat, chatId: 'exit17', provider: 'codex', prompt: 'MODE_EXIT17' });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /退出码 17/);
  assert.doesNotMatch(failed.error, /secret/);
});
