import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { botDirectory, botPath } from './boundaries.mjs';

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, 64);
}

function cleanStringRecord(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = typeof k === 'string' ? k.trim() : '';
    if (!key || key.length > 120 || /[\r\n\0]/.test(key)) continue;
    if (typeof v !== 'string' || v.length > 4096 || /[\r\n\0]/.test(v)) continue;
    out[key] = v;
  }
  return out;
}

function parseTomlString(raw) {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    const inner = trimmed.slice(1, -1);
    return trimmed.startsWith('"')
      ? inner.replace(/\\(["\\nrt])/g, (_, ch) => (ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch))
      : inner;
  }
  return trimmed;
}

function parseTomlStringArray(raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return [];
  const inner = trimmed.slice(1, -1);
  const items = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) cur += inner[++i];
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      if (cur.trim()) items.push(parseTomlString(cur));
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) items.push(parseTomlString(cur));
  return items;
}

function parseTomlInlineTable(raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return {};
  const inner = trimmed.slice(1, -1);
  const out = {};
  const pairs = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) cur += inner[++i];
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      if (cur.trim()) pairs.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) pairs.push(cur);
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const k = parseTomlString(pair.slice(0, eq));
    const v = parseTomlString(pair.slice(eq + 1));
    if (k) out[k] = v;
  }
  return out;
}

/** Zero-dependency TOML parser for `[mcp_servers.<name>]` sections (Codex / Grok style). */
export function parseTomlMcpServers(text) {
  const servers = new Map();
  let currentName = null;
  let subSection = null;
  const ensure = name => {
    if (!servers.has(name)) servers.set(name, { name, command: '', args: [], url: '', env: {}, headers: {} });
    return servers.get(name);
  };
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    // Strip trailing comments outside quotes
    let line = '';
    let q = null;
    for (let i = 0; i < rawLine.length; i++) {
      const ch = rawLine[i];
      if (q) {
        line += ch;
        if (ch === '\\' && q === '"' && i + 1 < rawLine.length) line += rawLine[++i];
        else if (ch === q) q = null;
      } else if (ch === '"' || ch === "'") {
        q = ch;
        line += ch;
      } else if (ch === '#') {
        break;
      } else {
        line += ch;
      }
    }
    const trimmed = line.trim();
    if (!trimmed) continue;
    const header = trimmed.match(/^\[([^\]]+)\]$/);
    if (header) {
      const parts = header[1].split('.').map(p => parseTomlString(p.trim()));
      if (parts[0] === 'mcp_servers' && parts[1]) {
        currentName = parts[1];
        subSection = parts[2] || null;
        ensure(currentName);
      } else {
        currentName = null;
        subSection = null;
      }
      continue;
    }
    if (!currentName) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = parseTomlString(trimmed.slice(0, eq));
    const val = trimmed.slice(eq + 1).trim();
    const target = ensure(currentName);
    if (subSection === 'env') {
      target.env[key] = parseTomlString(val);
    } else if (subSection === 'http_headers' || subSection === 'headers') {
      target.headers[key] = parseTomlString(val);
    } else if (!subSection) {
      if (key === 'command') target.command = parseTomlString(val);
      else if (key === 'args') target.args = parseTomlStringArray(val);
      else if (key === 'url') target.url = parseTomlString(val);
      else if (key === 'env') Object.assign(target.env, parseTomlInlineTable(val));
      else if (key === 'http_headers' || key === 'headers') Object.assign(target.headers, parseTomlInlineTable(val));
    }
  }
  const results = [];
  for (const s of servers.values()) {
    if (s.url && /^https?:\/\//i.test(s.url)) {
      results.push({ name: s.name, transport: 'http', url: s.url, headers: s.headers, env: {} });
    } else if (s.command) {
      results.push({ name: s.name, transport: 'stdio', command: s.command, args: s.args, env: s.env, headers: {} });
    }
  }
  return results;
}

function parseJsonMcpFile(text, agent) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const rawMap = agent === 'OpenCode' ? parsed.mcp : parsed.mcpServers;
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return [];
  const results = [];
  for (const [name, value] of Object.entries(rawMap)) {
    if (!name.trim() || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const url = typeof value.url === 'string' ? value.url.trim()
      : typeof value.serverUrl === 'string' ? value.serverUrl.trim() : '';
    const command = typeof value.command === 'string' ? value.command.trim()
      : Array.isArray(value.command) && typeof value.command[0] === 'string' ? value.command[0].trim() : '';
    const args = Array.isArray(value.args)
      ? value.args.filter(v => typeof v === 'string')
      : Array.isArray(value.command) && value.command.length > 1
        ? value.command.slice(1).filter(v => typeof v === 'string')
        : [];
    const env = cleanStringRecord(value.env ?? value.environment);
    const headers = cleanStringRecord(value.headers ?? value.httpHeaders);
    if (url && /^https?:\/\//i.test(url)) {
      results.push({ name: name.trim(), transport: 'http', url, headers, env: {} });
    } else if (command) {
      results.push({ name: name.trim(), transport: 'stdio', command, args, env, headers: {} });
    }
  }
  return results;
}

/**
 * Orca-style read-only host MCP config discovery.
 * Never modifies any host agent file; returns both sanitized public view and full entries for local import.
 */
export function discoverHostMcpRaw(homeDir = homedir(), env = process.env) {
  const xdg = env.XDG_CONFIG_HOME?.trim() || join(homeDir, '.config');
  const locations = [
    { agent: 'Codex', format: 'toml', path: join(homeDir, '.codex', 'config.toml') },
    { agent: 'Claude Code', format: 'json', path: join(homeDir, '.claude.json') },
    { agent: 'Claude Code', format: 'json', path: join(homeDir, '.claude', 'settings.json') },
    { agent: 'Claude Desktop', format: 'json', path: join(homeDir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') },
    ...(env.APPDATA ? [{ agent: 'Claude Desktop', format: 'json', path: join(env.APPDATA, 'Claude', 'claude_desktop_config.json') }] : []),
    { agent: 'Cursor', format: 'json', path: join(homeDir, '.cursor', 'mcp.json') },
    { agent: 'Antigravity', format: 'json', path: join(homeDir, '.gemini', 'antigravity', 'mcp_config.json') },
    { agent: 'Antigravity', format: 'json', path: join(homeDir, '.gemini', 'config', 'mcp_config.json') },
    { agent: 'Gemini CLI', format: 'json', path: join(homeDir, '.gemini', 'settings.json') },
    { agent: 'OpenCode', format: 'json', path: join(xdg, 'opencode', 'opencode.json') },
    { agent: 'Copilot', format: 'json', path: join(homeDir, '.copilot', 'mcp-config.json') },
  ];

  const merged = new Map();
  for (const loc of locations) {
    if (!existsSync(loc.path)) continue;
    let stat;
    try { stat = lstatSync(loc.path); } catch { continue; }
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
    let text;
    try { text = readFileSync(loc.path, 'utf8'); } catch { continue; }
    const entries = loc.format === 'toml' ? parseTomlMcpServers(text) : parseJsonMcpFile(text, loc.agent);
    for (const entry of entries) {
      const existing = merged.get(entry.name);
      if (existing) {
        if (!existing.agents.includes(loc.agent)) existing.agents.push(loc.agent);
        if (!existing.configPaths.includes(loc.path)) existing.configPaths.push(loc.path);
      } else {
        merged.set(entry.name, {
          ...entry,
          agents: [loc.agent],
          configPaths: [loc.path],
        });
      }
    }
  }
  return [...merged.values()];
}

function tomlEscape(value) {
  return JSON.stringify(String(value));
}

export class BotMcpStore {
  constructor(dir, storage, { homeDir = homedir(), env = process.env } = {}) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.dir = dir;
    this.file = botPath(dir, 'mcp-servers.json');
    this.storage = storage;
    this.homeDir = homeDir;
    this.env = env;
    this.secure = storage?.isEncryptionAvailable?.() === true && storage.getSelectedStorageBackend?.() !== 'basic_text';
    this.lastScannedAt = null;
    this.discoveredCache = [];
    this.records = this.load();
  }

  encryptSecretMap(map) {
    const cleaned = cleanStringRecord(map);
    const keys = Object.keys(cleaned);
    if (!keys.length) return { keys: [] };
    if (this.secure) {
      return { keys, encrypted: this.storage.encryptString(JSON.stringify(cleaned)).toString('base64') };
    }
    throw new Error('当前系统安全存储不可用，暂无法保存含密钥的 MCP 配置');
  }

  decryptSecretMap(box) {
    if (!box) return {};
    if (box.encrypted) {
      if (!this.secure) throw new Error('当前系统安全存储不可用，暂无法读取 MCP 密钥');
      try {
        const parsed = JSON.parse(this.storage.decryptString(Buffer.from(box.encrypted, 'base64')));
        return cleanStringRecord(parsed);
      } catch {
        throw new Error('无法读取 MCP 密钥，请检查系统安全存储');
      }
    }
    return cleanStringRecord(box.plain);
  }

  load() {
    if (!existsSync(this.file)) return [];
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'));
      return Array.isArray(raw?.servers) ? raw.servers : [];
    } catch {
      return [];
    }
  }

  persist(records) {
    for (const server of records) {
      for (const key of ['envBox', 'headerBox']) {
        if (server[key]?.plain) server[key] = this.encryptSecretMap(server[key].plain);
      }
    }
    const temp = botPath(this.dir, `mcp-${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify({ version: 1, servers: records }, null, 2), { flag: 'wx', mode: 0o600 });
      renameSync(temp, this.file);
      this.records = records;
    } finally {
      if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
    }
  }

  publicServers() {
    return this.records.map(r => ({
      id: r.id,
      name: r.name,
      transport: r.transport,
      enabled: r.enabled !== false,
      ...(r.transport === 'stdio' ? { command: r.command, args: r.args ?? [] } : { url: r.url }),
      envKeys: Array.isArray(r.envBox?.keys) ? r.envBox.keys : [],
      headerKeys: Array.isArray(r.headerBox?.keys) ? r.headerBox.keys : [],
      ...(r.sourceAgent ? { sourceAgent: r.sourceAgent } : {}),
      updatedAt: r.updatedAt,
    }));
  }

  publicDiscovered() {
    const importedNames = new Set(this.records.map(r => r.name.toLowerCase()));
    return this.discoveredCache.map(d => ({
      name: d.name,
      transport: d.transport,
      ...(d.transport === 'stdio' ? { command: d.command, args: d.args ?? [] } : { url: d.url }),
      envKeys: Object.keys(d.env ?? {}),
      headerKeys: Object.keys(d.headers ?? {}),
      agents: d.agents,
      configPaths: d.configPaths,
      alreadyImported: importedNames.has(d.name.toLowerCase()),
    }));
  }

  state() {
    return {
      available: true,
      servers: this.publicServers(),
      discovered: this.publicDiscovered(),
      lastScannedAt: this.lastScannedAt,
      error: '',
    };
  }

  scan() {
    this.discoveredCache = discoverHostMcpRaw(this.homeDir, this.env);
    this.lastScannedAt = new Date().toISOString();
    return this.state();
  }

  list() {
    if (!this.lastScannedAt) return this.scan();
    return this.state();
  }

  save(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('MCP 服务器参数无效');
    if (!this.secure && [input.env, input.headers].some(values => values && Object.keys(values).length)) {
      throw new Error('当前系统安全存储不可用，暂无法保存含密钥的 MCP 配置');
    }
    const name = cleanName(input.name);
    if (name.toLowerCase() === 'vela-core') throw new Error('vela-core 是内置服务保留名称');
    if (!name || !/^[a-zA-Z0-9._\-\u4e00-\u9fff ]{1,64}$/.test(name)) throw new Error('请填写有效的服务器名称');
    const transport = input.transport === 'http' ? 'http' : 'stdio';
    const existingIdx = input.id
      ? this.records.findIndex(r => r.id === input.id)
      : this.records.findIndex(r => r.name.toLowerCase() === name.toLowerCase());
    const previous = existingIdx >= 0 ? this.records[existingIdx] : null;
    if (this.records.some((r, idx) => idx !== existingIdx && r.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`已存在名为「${name}」的 MCP 服务器`);
    }

    let next;
    if (transport === 'http') {
      const url = typeof input.url === 'string' ? input.url.trim() : '';
      if (!/^https?:\/\/\S+$/i.test(url)) throw new Error('请填写 http:// 或 https:// 开头的服务器地址');
      const headerBox = input.headers !== undefined
        ? this.encryptSecretMap(input.headers)
        : previous?.headerBox ?? { keys: [] };
      next = {
        id: previous?.id ?? randomUUID(),
        name,
        transport: 'http',
        enabled: input.enabled ?? previous?.enabled ?? true,
        url,
        headerBox,
        sourceAgent: input.sourceAgent ?? previous?.sourceAgent,
        updatedAt: new Date().toISOString(),
      };
    } else {
      const command = typeof input.command === 'string' ? input.command.trim() : '';
      if (!command) throw new Error('请填写启动命令');
      const args = Array.isArray(input.args)
        ? input.args.filter(v => typeof v === 'string' && !v.includes('\0')).slice(0, 64)
        : [];
      const envBox = input.env !== undefined
        ? this.encryptSecretMap(input.env)
        : previous?.envBox ?? { keys: [] };
      next = {
        id: previous?.id ?? randomUUID(),
        name,
        transport: 'stdio',
        enabled: input.enabled ?? previous?.enabled ?? true,
        command,
        args,
        envBox,
        sourceAgent: input.sourceAgent ?? previous?.sourceAgent,
        updatedAt: new Date().toISOString(),
      };
    }

    const records = structuredClone(this.records);
    if (existingIdx >= 0) records[existingIdx] = next;
    else records.push(next);
    this.persist(records);
    return this.state();
  }

  toggle(id, enabled) {
    const records = structuredClone(this.records);
    const target = records.find(r => r.id === id);
    if (!target) throw new Error('未找到对应的 MCP 服务器');
    target.enabled = Boolean(enabled);
    target.updatedAt = new Date().toISOString();
    this.persist(records);
    return this.state();
  }

  delete(id) {
    const idx = this.records.findIndex(r => r.id === id);
    if (idx < 0) return this.state();
    const records = structuredClone(this.records);
    records.splice(idx, 1);
    this.persist(records);
    return this.state();
  }

  importFromHost(name) {
    if (!this.lastScannedAt) this.scan();
    const match = this.discoveredCache.find(d => d.name === name);
    if (!match) throw new Error(`未在本机配置中找到「${name}」`);
    return this.save({
      name: match.name,
      transport: match.transport,
      enabled: true,
      command: match.command,
      args: match.args,
      env: match.env,
      url: match.url,
      headers: match.headers,
      sourceAgent: match.agents.join(' / '),
    });
  }

  selected(ids) {
    const allowed = new Set(Array.isArray(ids) ? ids : []);
    return this.records.filter(r => {
      if (r.enabled === false || !allowed.has(r.id)) return false;
      if (r.name.toLowerCase() === 'vela-core') throw new Error('外部 MCP 与内置 vela-core 名称冲突，请重命名');
      return true;
    });
  }

  acpServers(ids, coreServer) {
    const pairs = values => Object.entries(values).map(([name, value]) => ({name, value}));
    const servers = this.selected(ids).map(s => s.transport === 'http'
      ? {type: 'http', name: s.name, url: s.url, headers: pairs(this.decryptSecretMap(s.headerBox))}
      : {name: s.name, command: s.command, args: s.args, env: pairs(this.decryptSecretMap(s.envBox))});
    if (coreServer) servers.push({name: 'vela-core', ...coreServer, env: pairs(coreServer.env)});
    return servers;
  }

  prepareCli(provider, ids, tmp, env, {coreServer, skillsDir, cwd = tmp, blockedMcpNames = [], mode} = {}) {
    const active = this.selected(ids);
    let secretSeq = 0;
    const bindEnvRef = value => {
      let varName;
      do {
        varName = 'VELA_MCP_SECRET_' + secretSeq++;
      } while (Object.hasOwn(env, varName));
      env[varName] = value;
      return varName;
    };
    if (['claude', 'antigravity', 'workbuddy', 'kimi'].includes(provider)) {
      const mcpServers = Object.fromEntries(active.map(s => {
        if (s.transport === 'http') {
          const raw = this.decryptSecretMap(s.headerBox);
          const headers = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, '${' + bindEnvRef(v) + '}']));
          return [s.name, { type: 'http', [provider === 'antigravity' ? 'serverUrl' : 'url']: s.url,
            ...(Object.keys(headers).length ? { headers } : {}) }];
        }
        const raw = this.decryptSecretMap(s.envBox);
        const mappedEnv = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, '${' + bindEnvRef(v) + '}']));
        return [s.name, { type: 'stdio', command: s.command, args: s.args, ...(Object.keys(mappedEnv).length ? { env: mappedEnv } : {}) }];
      }));
      if (coreServer) mcpServers['vela-core'] = coreServer;
      const file = provider === 'antigravity' ? botPath(botDirectory(cwd, '.agents'), 'mcp_config.json') : botPath(tmp, 'mcp.json');
      writeFileSync(file, JSON.stringify({ mcpServers }), { flag: 'wx', mode: 0o600 });
      if (provider === 'antigravity') {
        const names = Object.keys(mcpServers);
        const allow = names.map(name => `mcp(${name}/*)`);
        const deny = mode === 'default' || mode === 'plan' ? ['command(*)', 'write_file(*)']
          : mode === 'accept-edits' ? ['command(*)'] : [];
        for (const name of new Set(blockedMcpNames)) {
          if (!names.includes(name)) deny.push(`mcp(${name}/*)`);
        }
        const settingsFile = botPath(tmp, 'agy-settings.json');
        const permissions = { ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) };
        writeFileSync(settingsFile, JSON.stringify({ permissions }), { flag: 'wx', mode: 0o600 });
        return ['--no-server', '--settings', settingsFile];
      }
      if (provider === 'kimi') return ['--mcp-config-file', file, ...(skillsDir ? ['--skills-dir', skillsDir] : [])];
      return ['--strict-mcp-config', '--mcp-config', file];
    }
    if (provider !== 'codex') return [];
    const reserved = new Set(['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'CODEX_HOME', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'ELECTRON_RUN_AS_NODE']);
    const lines = ['cli_auth_credentials_store="file"', 'project_doc_max_bytes=0'];
    if (coreServer) {
      lines.push('[mcp_servers."vela-core"]', 'command=' + tomlEscape(coreServer.command),
        'args=' + JSON.stringify(coreServer.args), 'env={' + Object.entries(coreServer.env)
          .map(([k, v]) => tomlEscape(k) + '=' + tomlEscape(v)).join(', ') + '}');
    }
    for (const s of active) {
      lines.push(`[mcp_servers.${tomlEscape(s.name)}]`);
      if (s.transport === 'http') {
        lines.push('url=' + tomlEscape(s.url));
        const secrets = this.decryptSecretMap(s.headerBox);
        const pairs = Object.entries(secrets).map(([k, v]) => tomlEscape(k) + '=' + tomlEscape(bindEnvRef(v)));
        if (pairs.length) lines.push('env_http_headers={' + pairs.join(', ') + '}');
      } else {
        const secrets = this.decryptSecretMap(s.envBox);
        const entries = Object.entries(secrets);
        const canDirectForward = entries.every(([k, v]) =>
          /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !reserved.has(k.toUpperCase()) && (env[k] === undefined || env[k] === v));
        if (canDirectForward) {
          const names = entries.map(([k, v]) => {
            env[k] = v;
            return tomlEscape(k);
          });
          lines.push('command=' + tomlEscape(s.command), 'args=' + JSON.stringify(s.args ?? []));
          if (names.length) lines.push('env_vars=[' + names.join(', ') + ']');
        } else {
          const bindings = entries.map(([k, v]) => [k, bindEnvRef(v)]);
          const mapping = JSON.stringify(bindings);
          const runner = `const cp=require('node:child_process');for(const [k,r] of ${mapping}){if(process.env[r]!==undefined){process.env[k]=process.env[r];delete process.env[r];}}const c=cp.spawn(process.argv[1],process.argv.slice(2),{stdio:'inherit',windowsHide:true});c.on('exit',(code,sig)=>process.exit(code??(sig?1:0)));`;
          env.ELECTRON_RUN_AS_NODE = '1';
          lines.push(
            'command=' + tomlEscape(process.execPath),
            'args=' + JSON.stringify(['-e', runner, s.command, ...(s.args ?? [])]),
            'env_vars=' + JSON.stringify(['ELECTRON_RUN_AS_NODE', ...bindings.map(([, r]) => r)]),
          );
        }
      }
    }
    writeFileSync(botPath(tmp, 'config.toml'), lines.join('\n'), { flag: 'wx', mode: 0o600 });
    if (existsSync(env.CODEX_HOME)) {
      const auth = botPath(env.CODEX_HOME, 'auth.json');
      if (existsSync(auth)) writeFileSync(botPath(tmp, 'auth.json'), readFileSync(auth), {flag: 'wx', mode: 0o600});
    }
    if (skillsDir) cpSync(skillsDir, botPath(tmp, 'skills'), {recursive: true, force: false, errorOnExist: true});
    env.CODEX_HOME = env.USERPROFILE = tmp;
    if (process.platform === 'darwin') env.HOME = homedir();
    else env.HOME = tmp;
    return [];
  }
}
