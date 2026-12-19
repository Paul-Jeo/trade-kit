import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { botPath } from './boundaries.mjs';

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
    { agent: 'Cursor', format: 'json', path: join(homeDir, '.cursor', 'mcp.json') },
    { agent: 'Antigravity', format: 'json', path: join(homeDir, '.gemini', 'antigravity', 'mcp_config.json') },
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
    if (!keys.length) return { keys: [], encrypted: undefined, plain: undefined };
    if (this.secure) {
      return { keys, encrypted: this.storage.encryptString(JSON.stringify(cleaned)).toString('base64'), plain: undefined };
    }
    return { keys, encrypted: undefined, plain: cleaned };
  }

  decryptSecretMap(box) {
    if (!box) return {};
    if (box.encrypted && this.secure) {
      try {
        const parsed = JSON.parse(this.storage.decryptString(Buffer.from(box.encrypted, 'base64')));
        return cleanStringRecord(parsed);
      } catch {
        return {};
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

  persist() {
    const temp = botPath(this.dir, `mcp-${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify({ version: 1, servers: this.records }, null, 2), { flag: 'wx', mode: 0o600 });
      renameSync(temp, this.file);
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
    const name = cleanName(input.name);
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

    if (existingIdx >= 0) this.records[existingIdx] = next;
    else this.records.push(next);
    this.persist();
    return this.state();
  }

  toggle(id, enabled) {
    const target = this.records.find(r => r.id === id);
    if (!target) throw new Error('未找到对应的 MCP 服务器');
    target.enabled = Boolean(enabled);
    target.updatedAt = new Date().toISOString();
    this.persist();
    return this.state();
  }

  delete(id) {
    const idx = this.records.findIndex(r => r.id === id);
    if (idx < 0) return this.state();
    this.records.splice(idx, 1);
    this.persist();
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

  /** Build Codex CLI `-c` overrides for the Bot's selected enabled MCP servers. */
  buildCodexOverrides(enabledMcpIds) {
    if (!Array.isArray(enabledMcpIds) || !enabledMcpIds.length) {
      return ['mcp_servers={}'];
    }
    const allowed = new Set(enabledMcpIds);
    const active = this.records.filter(r => r.enabled !== false && (allowed.has(r.id) || allowed.has(r.name)));
    if (!active.length) return ['mcp_servers={}'];
    const flags = ['mcp_servers={}'];
    for (const server of active) {
      const key = /^[a-zA-Z0-9_-]+$/.test(server.name) ? server.name : tomlEscape(server.name);
      const prefix = `mcp_servers.${key}`;
      if (server.transport === 'http') {
        flags.push(`${prefix}.url=${tomlEscape(server.url)}`);
        const headers = this.decryptSecretMap(server.headerBox);
        if (Object.keys(headers).length) {
          const pairs = Object.entries(headers).map(([k, v]) => `${tomlEscape(k)}=${tomlEscape(v)}`).join(', ');
          flags.push(`${prefix}.http_headers={${pairs}}`);
        }
      } else {
        flags.push(`${prefix}.command=${tomlEscape(server.command)}`);
        if (Array.isArray(server.args) && server.args.length) {
          flags.push(`${prefix}.args=[${server.args.map(tomlEscape).join(', ')}]`);
        }
        const env = this.decryptSecretMap(server.envBox);
        if (Object.keys(env).length) {
          const pairs = Object.entries(env).map(([k, v]) => `${tomlEscape(k)}=${tomlEscape(v)}`).join(', ');
          flags.push(`${prefix}.env={${pairs}}`);
        }
      }
    }
    return flags;
  }
}
