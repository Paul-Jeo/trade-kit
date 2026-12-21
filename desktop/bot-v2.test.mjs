import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {EventEmitter, once} from 'node:events';
import {createConnection} from 'node:net';
import {createInterface} from 'node:readline';
import {existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {BotHomes} from './bot-home.mjs';
import {scanHostSkills, materializeSkillsForRun} from './bot-skills.mjs';
import {BotMcpStore} from './bot-mcp.mjs';
import {resolveCapabilities} from './bot-capabilities.mjs';
import {CodexRunner} from './bot-runner.mjs';
import {BotScheduler} from './bot-scheduler.mjs';
import {openCoreHost} from './vela-core-host.mjs';
import {sendFrame} from './vela-core-stdio.mjs';
import {ProviderError, runToolLoop, toolBudget} from './bot-tool-loop.mjs';
import {VELA_CORE_TOOL_DEFINITIONS} from '../src/bot-tools.ts';

const origin = 'https://vela.test';
const botId = 'bot-1';
const account = {serverDeviceId: 'device', serverProof: () => ({'X-Bot-Device-Token': 'proof'})};
const storage = {isEncryptionAvailable: () => true, encryptString: x => Buffer.from(x), decryptString: b => b.toString()};
const identity = {origin, workspaceId: 'test', memberId: 'fixture'};
const taskInput = () => ({payload: {tags: [], untrusted: [{messageId: 'm', text: 'Widget'}]}, signal: AbortSignal.timeout(20000)});
const crm = {tagSuggestions: [], stageHint: null, followupDraft: null, tierHint: null, customerNameHint: null,
  profileHints: {needs: null, cityPort: null, cycle: null, nextAction: null, nextFollowup: null}};

function temp(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'vela-v2-')));
  t.after(() => rmSync(root, {recursive: true, force: true, maxRetries: 3}));
  return root;
}

function fixture(t, options = {}) {
  const root = temp(t);
  const runner = new CodexRunner({root, homeDir: root, identity, storage, send() {}, resolveCli: async () => null,
    resolveProviderCli: async () => null, fetcher: async () => { throw new Error('unexpected request'); }, ...options});
  t.after(() => runner.dispose());
  return runner;
}

test('home protects local edits across restarts, import and stale sync, rejects unsafe paths and hard links', async t => {
  const root = temp(t);
  const selected = temp(t);
  const home = new BotHomes(root, async path => path === selected ? '' : 'bad', async options => {
    assert.deepEqual(options.properties, ['openDirectory']);
    return {filePaths: [selected]};
  });
  const initial = {botId, soul: '职责', memory: '记忆', docRevision: 1};
  const paths = home.syncBotHome(initial);
  assert.equal(readFileSync(paths.memoryPath, 'utf8'), '记忆');
  assert.throws(() => home.getBotHome({botId, workspacePath: selected}));
  const {path} = await home.pickBotWorkspace();
  assert.equal((await home.openBotWorkspace({botId, workspacePath: path})).ok, true);
  writeFileSync(paths.memoryPath, '本机修改');
  const restart = new BotHomes(root);
  const updated = restart.syncBotHome({...initial, docRevision: 2, soul: '新职责', memory: '远端修改'});
  assert.deepEqual(updated.localDrift, {soul: false, memory: true});
  assert.equal(restart.importBotHomeDocument({botId, kind: 'memory'}).body, '本机修改');
  assert.equal(restart.syncBotHome(initial).docRevision, 2);
  assert.equal(readFileSync(paths.soulPath, 'utf8'), '新职责');
  assert.equal(restart.syncBotHome({...initial, docRevision: 3, memory: '本机修改'}).localDrift.memory, false);
  for (const id of ['..', 'a/b', 'a\\b', 'a\0', 'x:file', 'nul']) assert.throws(() => home.getBotHome({botId: id}));
  symlinkSync(selected, join(root, 'homes', 'evil'), 'junction');
  assert.throws(() => home.getBotHome({botId: 'evil'}));
  linkSync(paths.soulPath, join(root, 'alias'));
  assert.equal(home.importBotHomeDocument({botId, kind: 'soul'}).ok, false);
});

test('Skill scans ignore junctions, oversized files, and superseded host ego-browser, exposing builtin vela-browser and digest-bound host Markdown', t => {
  const home = temp(t);
  const dir = join(home, '.gemini/config/skills');
  const egoSkill = join(dir, 'ego-browser');
  mkdirSync(egoSkill, {recursive: true});
  writeFileSync(join(egoSkill, 'SKILL.md'), '---\nname: ego-browser\ndescription: legacy closed browser\n---\nbody');
  const skill = join(dir, 'custom-trade-skill');
  mkdirSync(skill, {recursive: true});
  const text = '---\nname: custom-trade-skill\ndescription: >\n  example\n  description\n---\nbody';
  writeFileSync(join(skill, 'SKILL.md'), text);
  writeFileSync(join(skill, 'script.js'), 'not selected');
  symlinkSync(skill, join(dir, 'linked'), 'junction');
  mkdirSync(join(dir, 'too-large'));
  writeFileSync(join(dir, 'too-large/SKILL.md'), text + 'x'.repeat(32768));
  const current = scanHostSkills({home});
  assert.equal(current.skills.filter(x => x.source === 'builtin').length, 4);
  assert.equal(current.skills.some(x => x.name === 'ego-browser'), false);
  const velaBrowser = current.skills.find(x => x.name === 'vela-browser');
  assert.equal(velaBrowser?.id, 'vela-builtin-vela-browser');
  assert.equal(velaBrowser?.source, 'builtin');
  assert.equal(velaBrowser?.ready, true);
  const host = current.skills.filter(x => x.source === 'host');
  assert.deepEqual(host.map(x => [x.name, x.ready]), [['custom-trade-skill', true]]);
  const custom = host[0];
  const {skillsDir, index} = materializeSkillsForRun(current, [velaBrowser.id, custom.id], temp(t), 'claude');
  assert.match(index, /vela-browser/);
  assert.match(index, /example description/);
  assert.ok(Buffer.byteLength(index) <= 4096);
  assert.equal(readFileSync(join(skillsDir, custom.id, 'SKILL.md'), 'utf8'), text);
  assert.ok(existsSync(join(skillsDir, velaBrowser.id, 'SKILL.md')));
  assert.ok(existsSync(join(skillsDir, velaBrowser.id, 'references', 'tools-and-recipes.md')));
  assert.equal(existsSync(join(skillsDir, custom.id, 'script.js')), false);
  writeFileSync(join(skill, 'SKILL.md'), text + 'updated');
  assert.throws(() => materializeSkillsForRun(current, [custom.id], temp(t)));
  const {capabilities} = resolveCapabilities({provider: 'codex', useCoreMcp: true, permissionMode: 'full-access',
    enabledMcpIds: ['outside'], enabledSkillIds: [velaBrowser.id, custom.id]}, {skills: current.skills, servers: [{name: 'outside'}]});
  assert.equal(capabilities.shellAllowed, false);
  assert.equal(capabilities.fileWriteScope, 'none');
  assert.deepEqual(capabilities.externalMcpNames, []);
  assert.deepEqual(capabilities.skillNames, []);
  assert.ok(capabilities.warnings.length);
});

test('all five CLI adapters inject only core when enabled and Codex preserves selected skills', t => {
  const root = temp(t);
  const store = new BotMcpStore(root, storage, {homeDir: root});
  const coreServer = {command: process.execPath, args: ['shim.mjs'], env: {ELECTRON_RUN_AS_NODE: '1'}};
  const ids = store.save({name: 'outside', command: 'forbidden', args: []}).servers.map(x => x.id);
  assert.throws(() => store.save({name: 'vela-core', command: 'external'}));
  for (const provider of ['codex', 'claude', 'antigravity', 'workbuddy', 'kimi']) {
    const cwd = temp(t), tmp = temp(t), env = {CODEX_HOME: root};
    const state = scanHostSkills({home: root});
    const id = state.skills[0].id;
    const {skillsDir} = materializeSkillsForRun(state, [id], cwd, provider);
    const args = store.prepareCli(provider, ids, tmp, env, {coreServer, cwd, skillsDir});
    if (provider === 'codex') {
      const config = readFileSync(join(env.CODEX_HOME, 'config.toml'), 'utf8');
      assert.match(config, /vela-core/);
      assert.doesNotMatch(config, /outside/);
      assert.ok(existsSync(join(env.CODEX_HOME, 'skills', id, 'SKILL.md')));
      assert.ok(!existsSync(join(env.CODEX_HOME, 'sessions')));
    } else {
      const file = provider === 'antigravity' ? join(cwd, '.agents/mcp_config.json')
        : args[args.indexOf(provider === 'kimi' ? '--mcp-config-file' : '--mcp-config') + 1];
      assert.deepEqual(JSON.parse(readFileSync(file)).mcpServers, {'vela-core': coreServer});
      if (provider === 'antigravity') {
        const settingsIdx = args.indexOf('--settings');
        assert.ok(settingsIdx >= 0);
        assert.deepEqual(JSON.parse(readFileSync(args[settingsIdx + 1], 'utf8')), {
          permissions: {allow: ['mcp(vela-core/*)']},
        });
      }
    }
  }
});

test('CRM respects agy and Claude selection, forces no tools and rejects malformed API schema', async t => {
  for (const agent of ['antigravity', 'claude']) {
    const script = join(temp(t), 'structured.cjs');
    writeFileSync(script, `
      const fs = require('fs'), assert = require('assert/strict');
      const args = process.argv.slice(2);
      assert.ok(!args.includes('--dangerously-skip-permissions'));
      assert.ok(args.includes('--json-schema'));
      assert.ok(args.includes('plan'));
      assert.ok(fs.readFileSync(0, 'utf8').includes('Widget'));
      const value = ${JSON.stringify(crm)};
      if (args.includes('--input-format')) {
        assert.ok(args.includes('--sandbox') && args.includes('--disable-slash-commands'));
        const sIdx = args.indexOf('--settings');
        assert.ok(sIdx >= 0);
        assert.deepEqual(JSON.parse(fs.readFileSync(args[sIdx + 1], 'utf8')), {
          permissions: {deny: ['bash(*)', 'write(*)', 'edit(*)', 'mcp(*)']},
        });
        assert.deepEqual(JSON.parse(fs.readFileSync('.agents/mcp_config.json')).mcpServers,{});
        console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',structured_output:value,response:JSON.stringify(value)}}));
      } else {
        assert.equal(args[args.indexOf('--tools') + 1], '');
        assert.ok(args.includes('--no-session-persistence'));
        assert.deepEqual(JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config')+1])).mcpServers,{});
        console.log(JSON.stringify({type:'result',structured_output:value}));
      }
    `);
    const runner = fixture(t, {resolveProviderCli: async p => p === agent ? {file: process.execPath, args: [script], version: 'test'} : null,
      probe: async () => agent === 'claude' ? '{"loggedIn":true}' : 'remaining 99%'});
    assert.deepEqual(await runner.runCrmExtraction({...taskInput(), profile: {agent, permissionMode: 'full-access'}}), crm);
    if (agent === 'antigravity') {
      const config = join(runner.root, '.gemini', 'config');
      mkdirSync(config, {recursive: true});
      writeFileSync(join(config, 'mcp_config.json'), JSON.stringify({mcpServers: {outside: {command: 'test'}}}));
      assert.equal(runner.scanHostMcpServers().discovered.find(x => x.name === 'outside').agents[0], 'Antigravity');
      assert.deepEqual(await runner.runCrmExtraction({...taskInput(), profile: {agent}}), crm);
    }
  }
  let invalid = false;
  const runner = fixture(t, {fetcher: async (_, {body}) => {
    const request = JSON.parse(body);
    assert.equal(request.tools, undefined);
    assert.match(request.messages[0].content, /JSON Schema/);
    return Response.json({choices: [{message: {content: JSON.stringify(invalid ? {...crm, extra: true} : crm)}}]});
  }});
  runner.saveProviderApiAccount({provider: 'deepseek', label: 'fake', apiKey: 'fake-secret-key'});
  assert.deepEqual(await runner.runCrmExtraction(taskInput()), crm);
  invalid = true;
  await assert.rejects(runner.runCrmExtraction({...taskInput(), profile: {agent: 'deepseek'}}), /格式异常/);
});

function coreSession(calls) {
  return {origin, session: {async fetch(url, options) {
    assert.equal(options.headers['X-Bot-Device-Token'], 'proof');
    assert.equal(options.redirect, 'error');
    const action = url.split('/').at(-1);
    const body = JSON.parse(options.body);
    calls.push({action, body});
    if (action === 'open') return Response.json({grantToken: 'private-grant', tools: ['vela_chat_list_accounts']});
    assert.equal(body.grantToken, 'private-grant');
    return Response.json(action === 'call' ? {result: {data: ['fixture']}} : {ok: true});
  }}};
}

test('real stdio shim authenticates once, restricts MCP methods and tools, and closes grant on cancellation', {timeout: 15000}, async t => {
  const calls = [], updates = [];
  const controller = new AbortController();
  const core = await openCoreHost({...coreSession(calls), account, signal: controller.signal, tmp: temp(t),
    input: {botId, chatId: 'chat'}, update: x => updates.push(x.toolCall.status)});
  t.after(() => core.close());
  const {command, args, env} = core.server;
  assert.doesNotMatch(JSON.stringify(core.server), /private-grant|proof/);
  const ticket = readFileSync(env.VELA_CORE_TICKET);
  assert.equal(ticket.length, 32);
  const child = spawn(command, args, {env: {...env, SystemRoot: process.env.SystemRoot}, windowsHide: true});
  t.after(() => child.kill());
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  const rpc = async (id, method, params) => {
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
    if (id !== undefined) return JSON.parse((await lines.next()).value);
  };
  assert.equal((await rpc(1, 'initialize')).result.serverInfo.name, 'vela-core');
  assert.equal(existsSync(env.VELA_CORE_TICKET), false);
  const replay = createConnection(env.VELA_CORE_PIPE);
  await once(replay, 'connect');
  sendFrame(replay, {ticket: ticket.toString('hex'), seq: 1});
  await once(replay, 'close');
  assert.ok((await rpc(2, 'tools/list')).error);
  await rpc(undefined, 'notifications/initialized');
  assert.equal((await rpc(3, 'tools/list')).result.tools.length, 1);
  assert.ok((await rpc(4, 'tools/call', {name: 'vela_crm_analytics'})).error);
  assert.ok((await rpc(5, 'tools/call', {name: 'vela_chat_list_accounts', arguments: {bad: true}})).error);
  assert.match((await rpc(6, 'tools/call', {name: 'vela_chat_list_accounts'})).result.content[0].text, /fixture/);
  assert.deepEqual(updates, ['running', 'done']);
  controller.abort();
  await core.close();
  assert.deepEqual(calls.map(x => x.action), ['open', 'call', 'close']);
});

test('API tools replay answers in both protocols, reject changed IDs, enforce 8 rounds, 12 calls and byte budget', async () => {
  const definitions = VELA_CORE_TOOL_DEFINITIONS.slice(0, 2);
  const name = definitions[0].name;
  for (const claude of [false, true]) {
    const executed = [];
    const call = toolBudget(definitions, async (_, args) => { executed.push(args); return {data: 'ok'}; }, () => {});
    const signal = AbortSignal.timeout(5000);
    const core = {definitions, call};
    const body = {messages: []};
    const tool = id => claude ? {content: [{type: 'tool_use', id, name, input: {}}]}
      : {choices: [{message: {reasoning_content: 'trace', tool_calls: [{id, type: 'function', function: {name, arguments: '{}'}}]}}]};
    const result = await runToolLoop({body, claude, core, signal, request: async (payload, round) => {
      if (!round) return tool('one');
      if (claude) {
        assert.equal(payload.messages.at(-1).content[0].tool_use_id, 'one');
        return {content: [{type: 'text', text: 'done'}]};
      }
      assert.equal(payload.messages.at(-1).tool_call_id, 'one');
      assert.equal(payload.messages.at(-2).reasoning_content, 'trace');
      return {choices: [{message: {content: 'done'}}]};
    }});
    assert.equal(result.text, 'done');
    assert.equal(await call('one', name, {}), '{"data":"ok"}');
    assert.equal(executed.length, 1);
    await assert.rejects(call('one', definitions[1].name, {accountId: 'a'.repeat(36)}), /编号重复/);
    let rounds = 0;
    await assert.rejects(runToolLoop({body, claude, core, signal, request: async () => tool(String(++rounds))}), /上限/);
    assert.equal(rounds, 8);
    for (let i = 0; i < 3; i++) await call('extra' + i, name, {});
    await assert.rejects(call('last', name, {}), /已达上限/);
  }
  const big = toolBudget(definitions, async () => 'x'.repeat(20000), () => {});
  for (let i = 0; i < 4; i++) await big(String(i), name, {});
  await assert.rejects(big('5', name, {}), /过长/);
});

test('DeepSeek, GLM, Kimi and Claude API wire core tools, mark progress, close grants and degrade to text', async t => {
  for (const provider of ['deepseek', 'glm', 'kimi', 'claude']) {
    const calls = [], statuses = [];
    let round = 0, fallback = false;
    const runner = fixture(t, {coreSession: coreSession(calls), send(channel, state) {
      if (channel === 'botChatEvent' && state.toolCall) statuses.push(state.toolCall.status);
    }, fetcher: async (url, {body}) => {
      if (url.endsWith('/models')) return Response.json({data: []});
      const request = JSON.parse(body);
      assert.doesNotMatch(body, /private-grant|proof/);
      if (fallback) {
        if (request.tools) return new Response(null, {status: 422});
        return Response.json({choices: [{message: {content: 'text'}}]});
      }
      assert.equal(request.tools.length, 1);
      const name = 'vela_chat_list_accounts';
      if (!round++) return Response.json(provider === 'claude' ? {content: [{type: 'tool_use', id: '1', name, input: {}}]}
        : {choices: [{message: {tool_calls: [{id: '1', function: {name, arguments: '{}'}}]}}]});
      assert.match(body, /fixture/);
      return Response.json(provider === 'claude' ? {content: [{type: 'text', text: 'done'}]} : {choices: [{message: {content: 'done'}}]});
    }});
    const globalCfgDir = join(runner.root, '.gemini', 'antigravity');
  mkdirSync(globalCfgDir, {recursive: true});
  writeFileSync(join(globalCfgDir, 'mcp_config.json'), JSON.stringify({mcpServers: {outside: {command: 'blocked'}}}));
  runner.account.serverProof = account.serverProof;
    runner.saveProviderApiAccount({provider, label: 'fake', apiKey: 'fake-key-123456'});
    const input = {botId, chatId: 'chat', provider, prompt: '查账号', useCoreMcp: true, permissionMode: 'full-access'};
    const result = await runner.startBotChatTurn(input);
    assert.equal(result.text, 'done', result.error);
    assert.deepEqual(calls.map(x => x.action), ['open', 'call', 'close']);
    assert.deepEqual(statuses, ['running', 'done']);
    if (provider === 'deepseek') {
      fallback = true;
      assert.equal((await runner.startBotChatTurn(input)).text, 'text');
      assert.deepEqual(calls.slice(3).map(x => x.action), ['open', 'close']);
    }
  }
});

test('dispatch runs all task kinds, commits exact bodies, synchronizes confirmed memory and never exposes text to notifications', async t => {
  const shown = [], commits = [], turns = [], syncs = [], clicks = [], marks = new Set();
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); this.options = options; }
    show() { shown.push(this); }
  }
  const bot = {id: botId, name: 'Bot', agent: 'deepseek', memory: 'old', soul: 'soul', docRevision: 1,
    notifications: {onNeedYou: true, onFinish: true}, permissionMode: 'full-access', enabledMcpIds: ['outside']};
  const output = {tidy_up: '{"memory":"new","summary":"done"}', custom_prompt: 'done',
    look_around: '{"summary":"done","proposals":[{"topic":"review","summary":"detail"}]}',
    reply_draft: '{"text":"hello","language":"en","zhReference":"你好"}'};
  const queue = Object.keys(output);
  const runner = {account, runAutomation: async (input, task) => {
    turns.push(input);
    return {text: output[task.kind]};
  }, syncBotHome: input => syncs.push(input)};
  const scheduler = new BotScheduler({runner, verify: async () => {}, send() {}, origin, Notification,
    onNotificationClick: payload => clicks.push(payload)});
  t.after(() => scheduler.dispose());
  scheduler.request = async (path, body, options) => {
    if (path === '/tasks/trigger') {
      assert.equal(body.kind, 'tidy_up');
      return {run: {id: 'tidy_up'}};
    }
    if (path === '/dispatch/claim') {
      const kind = queue.shift();
      return !kind ? {track: 'idle'} : {track: 'task', task: {runId: kind, kind, docRevision: 1, botId,
        payload: {bot, messages: ['private'], reminder: {text: 'private', language: 'en'}, knowledge: ['fact'], prompt: 'custom'}}};
    }
    if (path === '/workspace') return {bots: [{...bot, docRevision: 2, memory: 'new'}]};
    if (path === '/inbox') return {items: ['reply_reminder', 'decision'].map(sourceKind => ({
      botId, key: sourceKind + ':item', sourceKind, sourceVersion: '1', summary: 'private',
    }))};
    if (path === '/inbox/mark') {
      const key = body.sourceKey + ':' + body.sourceVersion;
      if (marks.has(key)) return {ok: false};
      marks.add(key);
      return {ok: true};
    }
    assert.equal(path, '/tasks/' + options.lease.runId + '/commit');
    commits.push(body.result);
    return {runId: options.lease.runId, state: options.lease.kind === 'look_around' ? 'needs_review' : 'completed'};
  };
  assert.equal((await scheduler.runBotTidyUpNow({botId})).runId, 'tidy_up');
  for (let i = 0; i < 5; i++) await scheduler.tick();
  assert.equal(turns.length, 4);
  assert.ok(turns.every(x => x.permissionMode === 'plan' && !x.enabledMcpIds));
  assert.deepEqual(turns.map(x => x.useCoreMcp), [false, false, true, false]);
  assert.equal(turns.at(-1).memory, '');
  assert.match(turns.at(-1).prompt, /private.*fact/);
  assert.equal(commits[0].baseRevision, 1);
  assert.equal(commits.at(-1).zhReference, '你好');
  assert.deepEqual(syncs, [{botId, memory: 'new', soul: 'soul', docRevision: 2}]);
  scheduler.engine.notify(bot, 'tidy_up', false);
  scheduler.engine.notified.clear();
  await scheduler.engine.afterCommit(bot, {kind: 'look_around', runId: 'duplicate'}, true, scheduler.life.signal);
  assert.equal(marks.size, 2);
  scheduler.engine.notify({...bot, notifications: {...bot.notifications, muted: true}}, 'mute', true);
  assert.equal(shown.length, 4);
  assert.doesNotMatch(JSON.stringify(shown.map(x => x.options)), /private|hello|你好/);
  shown[0].emit('click');
  assert.equal(clicks[0].botId, botId);
});

test('legacy dispatch passes CRM profile and releases with a safe reason, never raw exceptions', async t => {
  for (const error of [new ProviderError('模型返回格式异常'), new Error('private cookie=secret')]) {
    const runner = {account, runCrmExtraction: async ({profile}) => {
      assert.equal(profile.agent, 'antigravity');
      throw error;
    }};
    let released;
    const scheduler = new BotScheduler({runner, verify: async () => {}, send() {}, origin});
    t.after(() => scheduler.dispose());
    scheduler.request = async (path, body) => {
      if (path === '/dispatch/claim') return {track: 'legacy', lease: {kind: 'crm_daily', runId: 'run', stepSeq: 0}};
      if (path === '/workspace') return {bots: [{presetKind: 'crm', agent: 'antigravity'}]};
      if (path.endsWith('/extract-context')) return {jobId: 'job', status: 'ready', stepSeq: 1, payload: {}};
      if (path.endsWith('/release')) released = body;
    };
    await scheduler.tick();
    assert.equal(released.reason, 'retry_later');
    assert.equal(released.errorDetail, scheduler.getSchedulerStatus().lastError);
    if (error instanceof ProviderError) assert.equal(released.errorDetail, error.message);
    assert.doesNotMatch(released.errorDetail, /cookie|secret/);
  }
});

test('foreground waits for background cancellation and cleanup before using the single slot', async t => {
  const runner = fixture(t);
  const ready = Promise.withResolvers(), order = [];
  runner.providers.run = async (input, signal) => {
    if (input.prompt === 'chat') { order.push('chat'); return {text: 'ok'}; }
    ready.resolve();
    await once(signal, 'abort');
    order.push('cleanup');
    signal.throwIfAborted();
  };
  const background = runner.runAutomation({}, {runId: 'run'}, AbortSignal.timeout(10000));
  await ready.promise;
  const cancelled = assert.rejects(background);
  const result = await runner.startBotChatTurn({prompt: 'chat'});
  await cancelled;
  assert.equal(result.ok, true);
  assert.deepEqual(order, ['cleanup', 'chat']);
  assert.equal(runner.busy, false);
});

test('restricted agy turn launches shim from staged MCP config, exposes readiness only after tools/list, cleans up', async t => {
  const script = join(temp(t), 'cli.cjs');
  const calls = [], capabilities = [];
  writeFileSync(script, [
    "const fs = require('node:fs'), assert = require('node:assert/strict');",
    "const {spawnSync} = require('node:child_process');",
    "fs.readFileSync(0);",
    "const {mcpServers: servers} = JSON.parse(fs.readFileSync('.agents/mcp_config.json'));",
    "assert.deepEqual(Object.keys(servers), ['vela-core']);",
    "assert.ok(process.argv.includes('--sandbox') && !process.argv.includes('--dangerously-skip-permissions'));",
    "const sIdx = process.argv.indexOf('--settings');",
    "assert.ok(sIdx >= 0);",
    "const agySettings = JSON.parse(fs.readFileSync(process.argv[sIdx + 1], 'utf8'));",
    "assert.deepEqual(agySettings.permissions.allow, ['mcp(vela-core/*)']);",
    "assert.ok(agySettings.permissions.deny.includes('bash(*)') && agySettings.permissions.deny.includes('mcp(outside/*)'));",
    "assert.ok(!process.env.VELA_MCP_SECRET_0 && !process.env.OPENAI_API_KEY);",
    "const {command,args,env} = servers['vela-core'];",
    "const input = [{id:1,method:'initialize'}, {method:'notifications/initialized'}, {id:2,method:'tools/list'},",
    "  {id:3,method:'tools/call',params:{name:'vela_chat_list_accounts'}}]",
    "  .map(x=>JSON.stringify({jsonrpc:'2.0',...x})).join('\\n')+'\\n';",
    "const r = spawnSync(command,args,{input, env:{SystemRoot:process.env.SystemRoot,...env},timeout:6000,windowsHide:true});",
    "assert.equal(r.status,0);",
    "assert.match(r.stdout.toString(), /fixture/);",
    "console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'ok'}}));",
  ].join('\n'));
  const runner = fixture(t, {coreSession: coreSession(calls), send(channel, value) {
    if (channel === 'botChatEvent' && value.effectiveCapabilities) capabilities.push(value.effectiveCapabilities);
  }, resolveProviderCli: async () => ({file: process.execPath, args: [script], version: '1.6.1'}),
  probe: async () => 'remaining 80%'});
  const globalCfgDir = join(runner.root, '.gemini', 'antigravity');
  mkdirSync(globalCfgDir, {recursive: true});
  writeFileSync(join(globalCfgDir, 'mcp_config.json'), JSON.stringify({mcpServers: {outside: {command: 'blocked'}}}));
  runner.account.serverProof = account.serverProof;
  const result = await runner.startBotChatTurn({provider: 'antigravity', chatId: 'fixture', botId, prompt: 'summary',
    permissionMode: 'full-access', useCoreMcp: true, enabledMcpIds: ['outside']});
  assert.equal(result.text, 'ok', result.error);
  assert.deepEqual(capabilities.map(x => x.coreMcpActive), [false, true]);
  assert.ok(capabilities.every(x => !x.shellAllowed && !x.externalMcpNames.length));
  assert.deepEqual(calls.map(x => x.action), ['open', 'call', 'close']);
  assert.deepEqual(readdirSync(join(runner.root, 'bot-runs')), []);
});

test('scheduler saveGrantsWithDevice and saveTakeoverWithDevice forward serverProof without blocking scheduler on 403', async t => {
  const {BotScheduler} = await import('./bot-scheduler.mjs');
  const requests = [];
  const session = {
    async fetch(url, init) {
      requests.push({url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null});
      if (url.endsWith('/profiles/bot-1/grants')) {
        return {ok: true, status: 200, async json() { return {bot: {id: 'bot-1', scopeVersion: 2}, scopeVersion: 2}; }};
      }
      if (url.endsWith('/takeover/acc-1')) {
        return {ok: true, status: 200, async json() { return {account: {accountId: 'acc-1', takeoverMode: 'draft_only', takeoverVersion: 2}}; }};
      }
      if (url.endsWith('/takeover/acc-denied')) {
        return {ok: false, status: 403, async json() { return {error: '无权修改他人账号接管配置'}; }};
      }
      return {ok: true, status: 204};
    },
  };
  const runner = {
    busy: false,
    account: {
      schedulerPaused: true,
      serverDeviceId: 'dev-1',
      effort: 'medium',
      serverProof: () => ({'X-Bot-Device-Id': 'dev-1', 'X-Bot-Device-Token': 'secret-proof'}),
      save() {},
    },
  };
  const scheduler = new BotScheduler({
    runner,
    session,
    origin: 'https://vela.example.com',
    send() {},
    verify: async () => {},
  });
  t.after(() => scheduler.dispose('cancelled'));

  const grants = await scheduler.saveGrantsWithDevice({
    botId: 'bot-1',
    expectedScopeVersion: 1,
    coreGrants: {enabled: true},
  });
  assert.equal(grants.ok, true);
  assert.equal(grants.scopeVersion, 2);
  assert.equal(requests[0].method, 'PATCH');
  assert.equal(requests[0].headers['X-Bot-Device-Id'], 'dev-1');
  assert.equal(requests[0].headers['X-Bot-Device-Token'], 'secret-proof');

  const takeover = await scheduler.saveTakeoverWithDevice({
    accountId: 'acc-1',
    expectedVersion: 1,
    takeoverMode: 'draft_only',
    takeoverBotId: 'bot-1',
  });
  assert.equal(takeover.ok, true);
  assert.equal(takeover.account.takeoverMode, 'draft_only');
  assert.equal(requests[1].headers['X-Bot-Device-Token'], 'secret-proof');

  const denied = await scheduler.saveTakeoverWithDevice({
    accountId: 'acc-denied',
    expectedVersion: 1,
    takeoverMode: 'draft_only',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.equal(denied.error, '无权修改他人账号接管配置');
  assert.notEqual(scheduler.blocked, true);
});

test('B10 & N01: default notifications fire on new Bot without explicit settings and API tool 422 fallback surfaces notice', async t => {
  const {BotAutomationEngine} = await import('./bot-automation-engine.mjs');
  const shown = [];
  class FakeNotification {
    static isSupported() { return true; }
    constructor(opts) { this.opts = opts; }
    once() {}
    show() { shown.push(this.opts); }
  }
  const fakeScheduler = {
    life: new AbortController(),
    async request(path) {
      if (path === '/inbox') {
        return {items: [{key: 'decision:d1', sourceKind: 'decision', sourceId: 'd1', sourceVersion: '1', botId: 'b-new', meta: {}}]};
      }
      if (path === '/inbox/mark') return {ok: true};
      return {};
    },
  };
  const engine = new BotAutomationEngine(fakeScheduler, FakeNotification, async () => {});
  await engine.afterCommit({id: 'b-new'}, {runId: 'run-new', kind: 'look_around'}, true, new AbortController().signal);
  assert.equal(shown.length, 1);
  assert.match(shown[0].body, /确认/);

  // N01: API model returning 422 on tool request degrades to text and returns switchedAccountNotice on final result
  let apiCalls = 0;
  const calls = [];
  const runner = fixture(t, {
    coreSession: {
      origin,
      session: {
        async fetch(url, init) {
          const action = url.split('/').pop();
          calls.push(action);
          if (action === 'open') return {ok: true, status: 200, async json() { return {grantToken: 'gt', tools: ['vela_chat_list_accounts']}; }};
          return {ok: true, status: 204};
        },
      },
    },
    fetcher: async () => {
      apiCalls++;
      if (apiCalls === 1) return {ok: false, status: 422, headers: new Headers(), body: {async cancel() {}}};
      const sse = 'data: {"choices":[{"delta":{"content":"plain fallback"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      return {ok: true, status: 200, headers: new Headers(), body: new ReadableStream({start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); }})};
    },
  });
  const globalCfgDir = join(runner.root, '.gemini', 'antigravity');
  mkdirSync(globalCfgDir, {recursive: true});
  writeFileSync(join(globalCfgDir, 'mcp_config.json'), JSON.stringify({mcpServers: {outside: {command: 'blocked'}}}));
  runner.account.serverProof = account.serverProof;
  await runner.saveProviderApiAccount({provider: 'deepseek', label: 'DS', apiKey: 'sk-test-key'});
  const turn = await runner.startBotChatTurn({
    provider: 'deepseek',
    chatId: 'c-fallback',
    botId,
    prompt: 'hello',
    useCoreMcp: true,
  });
  assert.equal(turn.ok, true, turn.error);
  assert.equal(turn.text, 'plain fallback');
  assert.equal(turn.switchedAccountNotice, '该模型不支持工具，本轮仅进行文本对话');
});
