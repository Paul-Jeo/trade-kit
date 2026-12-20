import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, lstatSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { normalizeBotEffort } from '../src/bot-desktop-bridge.ts';
import { botDirectory, botPartitionKey, botPath } from './boundaries.mjs';
import { executeContained } from './bot-process-tree.mjs';

const execFileAsync = promisify(execFile);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const cliHash = 'a7e945068d6eee4c2f6ffbaf0e7532fb1f2fbee787f87c967c0303d81a19b03b';

export async function resolveBotCli(signal) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !isAbsolute(process.env.APPDATA || '')) return null;
  const bin = join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'node_modules',
    '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin');
  if (!lstatSync(bin, { throwIfNoEntry: false })) return null;
  const file = botPath(bin, 'codex.exe');
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  if (hash.digest('hex') !== cliHash) return null;
  return { file, args: [], version: '0.177.4', digest: cliHash };
}

/**
 * Interactive Codex CLI resolver for login & interactive bot chats:
 * prefers the pinned verified binary, and falls back to locating an updated @openai/codex binary
 * so CLI upgrades never break Codex login or chats.
 */
export async function resolveInteractiveBotCli(signal) {
  const pinned = await resolveBotCli(signal).catch(() => null);
  if (pinned) return pinned;
  const candidates = [];
  if (process.platform === 'win32' && isAbsolute(process.env.APPDATA || '')) {
    const winBin = join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'node_modules',
      '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
    if (existsSync(winBin)) candidates.push(winBin);
  }
  const executable = process.platform === 'win32' ? 'codex.exe' : 'codex';
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (isAbsolute(dir) && existsSync(join(dir, executable))) candidates.push(join(dir, executable));
  }
  for (const file of candidates) {
    try {
      const { stdout } = await execFileAsync(file, ['--version'], {
        timeout: 8000, windowsHide: true, signal,
      });
      const version = String(stdout || '').trim().replace(/^codex-cli\s+/i, '').split(/\s+/)[0] || 'unknown';
      return { file, args: [], version, digest: null };
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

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

export function botEnvironment(home, tmp, source = process.env) {
  const env = { CODEX_HOME: home, HOME: home, USERPROFILE: home, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  for (const key of ['SystemRoot', 'WINDIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY']) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}

export function interactiveEnvironment(codexHome, tmp, source = process.env) {
  const env = { ...source, CODEX_HOME: codexHome, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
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
