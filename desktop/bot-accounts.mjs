import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {createReadStream, lstatSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {normalizeBotEffort} from '../src/bot-desktop-bridge.ts';
import {botDirectory, botPartitionKey, botPath} from './boundaries.mjs';
import {executeContained} from './bot-process-tree.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const cliHash = 'a7e945068d6eee4c2f6ffbaf0e7532fb1f2fbee787f87c967c0303d81a19b03b';

export async function resolveBotCli(signal) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !isAbsolute(process.env.APPDATA || '')) return null;
  const bin = join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'node_modules',
    '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin');
  if (!lstatSync(bin, {throwIfNoEntry: false})) return null;
  const file = botPath(bin, 'codex.exe');
  if (!lstatSync(file, {throwIfNoEntry: false})?.isFile()) return null;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, {signal})) hash.update(chunk);
  if (hash.digest('hex') !== cliHash) return null;
  return {file, args: [], version: '0.177.4', digest: cliHash};
}

export function botEnvironment(home, tmp, source = process.env) {
  const env = {CODEX_HOME: home, HOME: home, USERPROFILE: home, TEMP: tmp, TMP: tmp, TMPDIR: tmp};
  for (const key of ['SystemRoot', 'WINDIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY']) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}

export function checkBotLogin(tree, options, cli) {
  return executeContained(tree, {...options, file: cli.file,
    args: [...cli.args, 'login', 'status', '-c', 'cli_auth_credentials_store="file"']});
}

export class BotAccount {
  constructor(root, identity, storage) {
    this.dir = botDirectory(botDirectory(root, 'bots'), botPartitionKey(identity));
    this.storage = storage;
    this.secure = storage?.isEncryptionAvailable() === true && storage.getSelectedStorageBackend?.() !== 'basic_text';
    this.file = botPath(this.dir, 'device.json');
    this.effort = 'medium';
    this.schedulerPaused = false;
    this.locked = false;
    this.invalid = false;
    const stat = lstatSync(this.file, {throwIfNoEntry: false});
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
                      const {serverDeviceId, serverDeviceTokenEncrypted} = saved;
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
      writeFileSync(temp, JSON.stringify({digest, encrypted, effort, schedulerPaused: this.schedulerPaused || undefined,
        serverDeviceId: this.serverDeviceId,
        serverDeviceTokenEncrypted: this.serverDeviceTokenEncrypted}), {flag: 'wx', mode: 0o600});
      renameSync(temp, botPath(this.dir, 'device.json'));
      this.effort = effort;
      this.digest = digest;
      this.encrypted = encrypted;
    } finally {
      if (lstatSync(temp, {throwIfNoEntry: false})) unlinkSync(temp);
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
    return {'X-Bot-Device-Id': this.serverDeviceId,
      'X-Bot-Device-Token': this.storage.decryptString(Buffer.from(this.serverDeviceTokenEncrypted, 'base64'))};
  }

  revokeDevice() {
    const file = botPath(this.dir, 'device.json');
    const stat = lstatSync(file, {throwIfNoEntry: false});
    if (stat?.isFile()) unlinkSync(file);
    this.digest = this.encrypted = undefined;
    this.serverDeviceId = this.serverDeviceTokenEncrypted = undefined;
    this.locked = false;
    this.invalid = false;
    this.schedulerPaused = false;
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
}
