import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, lstatSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { normalizeBotEffort } from '../src/bot-desktop-bridge.ts';
import { cliCandidates, cliPath } from './bot-cli.mjs';
import { botDirectory, botPartitionKey, botPath } from './boundaries.mjs';
import { executeContained } from './bot-process-tree.mjs';

const execFileAsync = promisify(execFile);
const sha256 = value => createHash('sha256').update(value).digest('hex');

export async function resolveBotCli(signal, env = process.env) {
  const home = env.USERPROFILE || env.HOME || homedir();
  for (const { file, args } of cliCandidates('codex', home, env)) {
    signal?.throwIfAborted();
    try {
      const { stdout } = await execFileAsync(file, [...args, '--version'], {
        timeout: 8000, windowsHide: true, shell: false, signal, maxBuffer: 16384,
        env: { PATH: cliPath(env), SystemRoot: env.SystemRoot, WINDIR: env.WINDIR },
      });
      const version = stdout.trim().match(/^(?:codex(?:-cli)?\s+)?(\d+\.\d+(?:\.\d+)?[^\s]*)/i)?.[1];
      if (!version) continue;
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
      return { file, args, version, digest: hash.digest('hex') };
    } catch {
      signal?.throwIfAborted();
    }
  }
  return null;
}

export const resolveInteractiveBotCli = resolveBotCli;

export function resolveSystemCodexHome(env = process.env) {
  const home = homedir();
  const explicit = env.CODEX_HOME?.trim();
  return explicit && isAbsolute(explicit) ? explicit : join(home, '.codex');
}

function parseJwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function planLabel(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'plus') return 'Plus';
  if (lower === 'pro') return 'Pro';
  if (lower === 'team') return 'Team';
  if (lower === 'enterprise') return 'Enterprise';
  if (lower === 'free') return 'Free';
  return raw.trim();
}

/**
 * Reads display-only account metadata (email, plan, expiry) from a Codex auth.json locally.
 * Never returns or logs raw access/refresh/id tokens.
 */
export function readCodexAuthIdentity(codexHome) {
  const authPath = join(codexHome, 'auth.json');
  if (!existsSync(authPath)) return { loggedIn: false, email: null, plan: null, expiresAt: null };
  let parsed;
  try {
    const info = lstatSync(authPath);
    if (!info.isFile() || info.size > 1048576 || info.nlink !== 1) return {loggedIn: false, email: null, plan: null, expiresAt: null};
    parsed = JSON.parse(readFileSync(authPath, 'utf8'));
  } catch {
    return { loggedIn: false, email: null, plan: null, expiresAt: null };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { loggedIn: false, email: null, plan: null, expiresAt: null };
  }
  const tokens = parsed.tokens && typeof parsed.tokens === 'object' ? parsed.tokens : null;
  const hasApiKey = typeof parsed.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY.trim().length > 0;
  const idToken = typeof tokens?.id_token === 'string' ? tokens.id_token
    : typeof tokens?.idToken === 'string' ? tokens.idToken : null;
  const accessToken = typeof tokens?.access_token === 'string' ? tokens.access_token
    : typeof tokens?.accessToken === 'string' ? tokens.accessToken : null;
  if (!idToken && !accessToken && !hasApiKey) {
    return { loggedIn: false, email: null, plan: null, expiresAt: null };
  }
  const payload = parseJwtPayload(idToken) ?? parseJwtPayload(accessToken);
  const authClaims = payload?.['https://api.openai.com/auth'];
  const profileClaims = payload?.['https://api.openai.com/profile'];
  const email = (typeof payload?.email === 'string' && payload.email.trim())
    || (typeof profileClaims?.email === 'string' && profileClaims.email.trim())
    || null;
  const plan = (typeof authClaims?.workspace_name === 'string' && authClaims.workspace_name.trim())
    || planLabel(authClaims?.chatgpt_plan_type)
    || (hasApiKey ? 'API Key' : null);
  const expSec = typeof payload?.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null;
  const expiresAt = expSec ? new Date(expSec * 1000).toISOString() : null;
  return { loggedIn: true, email, plan, expiresAt };
}

export function resolveEffectiveCodexHome(account, system = resolveSystemCodexHome()) {
  if (account.accountMode === 'system') return system;
  const isolated = account.home();
  return !readCodexAuthIdentity(isolated).loggedIn && readCodexAuthIdentity(system).loggedIn ? system : isolated;
}

export function botRunParent(root) {
  const runs = botDirectory(root, 'bot-runs');
  const markers = ['.git', '.mcp.json', '.agents/mcp_config.json', 'AGENTS.md', 'CLAUDE.md'];
  for (const parent of [runs, tmpdir()]) {
    let dir = parent;
    while (!markers.some(name => existsSync(join(dir, name)))) {
      if (dirname(dir) === dir) return parent;
      dir = dirname(dir);
    }
  }
  throw new Error('运行目录包含项目配置，请检查本机临时目录');
}

export function safeRemoveAccountDir(accountDir) {
  const reject = () => {
    console.warn('已停止清理独立账号，目录含未知链接或异常文件。');
    throw new Error('账号目录异常，请检查链接或文件类型');
  };
  if (!isAbsolute(accountDir) || !/^(codex|claude|antigravity|workbuddy)-[a-f0-9-]{36}$/.test(basename(accountDir))
    || !lstatSync(dirname(accountDir)).isDirectory()) reject();
  const root = lstatSync(accountDir, {throwIfNoEntry: false});
  if (!root) return;
  if (!root.isDirectory()) reject();
  const library = join(accountDir, 'Library');
  const keychains = join(library, 'Keychains');
  let legacyLink = false;
  function inspect(dir) {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() && path === keychains) legacyLink = true;
      else if (stat.isDirectory() && stat.dev === root.dev) inspect(path);
      else if (!stat.isFile() || stat.nlink !== 1) reject();
    }
  }
  inspect(accountDir);
  if (legacyLink) {
    if (!lstatSync(accountDir).isDirectory() || !lstatSync(library).isDirectory() || !lstatSync(keychains).isSymbolicLink()) reject();
    unlinkSync(keychains);
  }
  rmSync(accountDir, {recursive: true, maxRetries: 3});
}

export function botEnvironment(home, tmp, source = process.env, file) {
  const path = cliPath(source);
  const env = {
    PATH: file && isAbsolute(file) ? dirname(file) + delimiter + path : path,
    CODEX_HOME: home, HOME: home, USERPROFILE: home, TEMP: tmp, TMP: tmp, TMPDIR: tmp,
  };
  for (const key of ['SystemRoot', 'WINDIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'APPDATA', 'LOCALAPPDATA']) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}

export function interactiveEnvironment(codexHome, tmp, source = process.env) {
  const env = { ...source, PATH: cliPath(source), CODEX_HOME: codexHome, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  delete env.Path;
  return env;
}

export function checkBotLogin(tree, options, cli) {
  return executeContained(tree, {
    ...options,
    file: cli.file,
    args: [...cli.args, 'login', 'status', '-c', 'cli_auth_credentials_store="file"'],
  });
}

export class BotAccount {
  constructor(root, identity, storage) {
    this.dir = botDirectory(botDirectory(root, 'bots'), botPartitionKey(identity));
    this.storage = storage;
    this.secure = storage?.isEncryptionAvailable() === true && storage.getSelectedStorageBackend?.() !== 'basic_text';
    this.file = botPath(this.dir, 'device.json');
    this.effort = 'medium';
    this.accountMode = 'isolated';
    this.schedulerPaused = false;
    this.locked = false;
    this.invalid = false;
    const stat = lstatSync(this.file, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile()) {
        this.invalid = true;
      } else {
        let saved;
        try {
          saved = JSON.parse(readFileSync(this.file, 'utf8'));
        } catch {
          this.invalid = true;
        }
        if (!this.invalid) {
          if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
            this.invalid = true;
          } else {
            this.effort = normalizeBotEffort(saved.effort) ?? 'medium';
            this.accountMode = saved.accountMode === 'system' ? 'system' : 'isolated';
            this.schedulerPaused = saved.schedulerPaused === true;
            const validDigest = typeof saved.digest === 'string' && /^[0-9a-f]{64}$/.test(saved.digest);
            if (saved.encrypted !== undefined) {
              if (typeof saved.encrypted !== 'string' || !saved.encrypted || !validDigest) {
                this.invalid = true;
              } else if (!this.secure) {
                this.locked = true;
              } else {
                try {
                  const secret = storage.decryptString(Buffer.from(saved.encrypted, 'base64'));
                  if (sha256(secret) !== saved.digest) {
                    this.invalid = true;
                  } else {
                    this.encrypted = saved.encrypted;
                    this.digest = saved.digest;
                    if (saved.serverDeviceId !== undefined || saved.serverDeviceTokenEncrypted !== undefined) {
                      const { serverDeviceId, serverDeviceTokenEncrypted } = saved;
                      if (typeof serverDeviceId !== 'string' || typeof serverDeviceTokenEncrypted !== 'string') throw new Error();
                      const token = storage.decryptString(Buffer.from(serverDeviceTokenEncrypted, 'base64'));
                      if (!/^[0-9a-f]{64}$/.test(token) || !/^[0-9a-f-]{36}$/.test(serverDeviceId)) throw new Error();
                      this.serverDeviceId = serverDeviceId;
                      this.serverDeviceTokenEncrypted = serverDeviceTokenEncrypted;
                    }
                  }
                } catch {
                  this.invalid = true;
                }
              }
            } else if (saved.digest !== undefined) {
              if (!validDigest) {
                this.invalid = true;
              } else if (!this.secure) {
                this.digest = saved.digest;
              }
            }
          }
        }
      }
    }
  }

  save(effort, digest = this.digest, encrypted = this.encrypted) {
    if (this.locked) throw new Error('本机安全存储不可用');
    if (this.invalid) throw new Error('本机设备绑定已失效，请解除绑定后重试');
    const temp = botPath(this.dir, randomUUID() + '.tmp');
    try {
      writeFileSync(temp, JSON.stringify({
        digest, encrypted, effort,
        accountMode: this.accountMode !== 'isolated' ? this.accountMode : undefined,
        schedulerPaused: this.schedulerPaused || undefined,
        serverDeviceId: this.serverDeviceId,
        serverDeviceTokenEncrypted: this.serverDeviceTokenEncrypted,
      }), { flag: 'wx', mode: 0o600 });
      renameSync(temp, botPath(this.dir, 'device.json'));
      this.effort = effort;
      this.digest = digest;
      this.encrypted = encrypted;
    } finally {
      if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
    }
  }

  setAccountMode(mode) {
    this.accountMode = mode === 'system' ? 'system' : 'isolated';
    if (!this.locked && !this.invalid) {
      if (!this.digest) this.bind();
      this.save(this.effort);
    }
  }

  bind() {
    if (this.digest || this.locked || this.invalid) return;
    const secret = randomBytes(32).toString('hex');
    const encrypted = this.secure ? this.storage.encryptString(secret).toString('base64') : undefined;
    this.save(this.effort, sha256(secret), encrypted);
  }

  saveServerDevice(id, token) {
    if (!this.secure || !this.encrypted || !/^[0-9a-f-]{36}$/.test(id) || !/^[0-9a-f]{64}$/.test(token)) {
      throw new Error('设备授权不可用');
    }
    const encrypted = this.storage.encryptString(token).toString('base64');
    this.serverDeviceId = id;
    this.serverDeviceTokenEncrypted = encrypted;
    try { this.save(this.effort); }
    catch (error) {
      this.serverDeviceId = this.serverDeviceTokenEncrypted = undefined;
      throw error;
    }
  }

  serverProof() {
    if (!this.serverDeviceId || !this.serverDeviceTokenEncrypted || !this.secure || this.invalid) return null;
    return {
      'X-Bot-Device-Id': this.serverDeviceId,
      'X-Bot-Device-Token': this.storage.decryptString(Buffer.from(this.serverDeviceTokenEncrypted, 'base64')),
    };
  }

  revokeDevice() {
    const file = botPath(this.dir, 'device.json');
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile()) unlinkSync(file);
    this.digest = this.encrypted = undefined;
    this.serverDeviceId = this.serverDeviceTokenEncrypted = undefined;
    this.locked = false;
    this.invalid = false;
    this.schedulerPaused = false;
    this.accountMode = 'isolated';
    this.effort = 'medium';
  }

  home() {
    if (!this.encrypted) throw new Error('设备未绑定');
    const home = botDirectory(this.dir, 'home-' + this.digest);
    for (const name of readdirSync(home)) {
      const stat = lstatSync(botPath(home, name));
      if ((stat.isFile() && stat.nlink !== 1) || ['config.toml', 'hooks.json', 'skills', 'plugins', 'AGENTS.md']
        .some(blocked => name.toLowerCase() === blocked.toLowerCase())) throw new Error('请检查独立登录目录');
    }
    return home;
  }

  /** Ensures isolated Codex home exists for login / chat when secure storage is available. */
  ensureIsolatedHome() {
    if (!this.digest && !this.locked && !this.invalid) this.bind();
    return this.home();
  }
}

// Keep the legacy device record independent of the account catalogue. Commit changes atomically
// so a failed safeStorage operation or disk write never replaces the previous configuration.
export class ProviderStore {
  constructor(account) {
    this.account = account;
    this.file = botPath(account.dir, 'providers.json');
    this.data = { autoSwitchEnabled: false, providers: {} };
    if (!existsSync(this.file)) return;
    try {
      const stat = lstatSync(this.file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) throw new Error();
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!saved?.providers || typeof saved.providers !== 'object' || Array.isArray(saved.providers)) throw new Error();
      for (const config of Object.values(saved.providers)) {
        if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
        if (config.accounts !== undefined && !Array.isArray(config.accounts)) throw new Error();
        if (config.priority !== undefined && !Array.isArray(config.priority)) throw new Error();
        if (config.pausedAccounts !== undefined && !Array.isArray(config.pausedAccounts)) throw new Error();
        if (config.labels !== undefined && (!config.labels || typeof config.labels !== 'object' || Array.isArray(config.labels))) throw new Error();
        if (config.accountCooldowns !== undefined && (!config.accountCooldowns || typeof config.accountCooldowns !== 'object' || Array.isArray(config.accountCooldowns))) throw new Error();
      }
      this.data = saved;
    } catch {
      this.invalid = true;
    }
  }

  change(provider, edit) {
    if (this.invalid) throw new Error('账号配置文件损坏，请检查后重试');
    const next = structuredClone(this.data);
    const config = next.providers[provider] ??= {
      accounts: [], labels: {}, priority: [], pausedAccounts: [], accountCooldowns: {},
    };
    edit(config, next);
    const temp = botPath(this.account.dir, randomUUID() + '.tmp');
    try {
      writeFileSync(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
      renameSync(temp, botPath(this.account.dir, 'providers.json'));
      this.data = next;
    } catch {
      throw new Error('账号配置未能保存，请检查本机目录');
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  }

  encrypt(key) {
    if (!this.account.secure) throw new Error('安全存储不可用，无法保存 API Key');
    try {
      return this.account.storage.encryptString(key).toString('base64');
    } catch {
      throw new Error('API Key 加密失败');
    }
  }

  decrypt(record) {
    if (!this.account.secure || !record?.encrypted) throw new Error('安全存储不可用');
    try {
      return this.account.storage.decryptString(Buffer.from(record.encrypted, 'base64'));
    } catch {
      throw new Error('无法解密，请重新保存 API Key');
    }
  }
}
