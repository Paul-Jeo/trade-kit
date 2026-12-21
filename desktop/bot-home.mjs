import {createHash, randomUUID} from 'node:crypto';
import {closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, parse, relative, sep} from 'node:path';
import {botDirectory, botPath} from './boundaries.mjs';

export const digest = body => createHash('sha256').update(body).digest('hex');
const documents = {soul: 'SOUL.md', memory: 'MEMORY.md'};
const unsafe = () => new Error('工作区路径无效，请选择普通本地目录');

export function checkedDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || /[\0\r\n]|^[\\/]{2}/.test(path)) throw unsafe();
  let parent = parse(path).root;
  for (const name of path.slice(parent.length).split(sep).filter(Boolean)) {
    if (name === '.' || name === '..' || /[\\/:]|[. ]$/.test(name)) throw unsafe();
    const next = join(parent, name);
    if (!lstatSync(next).isDirectory() || relative(next, realpathSync.native(next))) throw unsafe();
    parent = next;
  }
  return parent;
}

export function readDocument(path, limit = 65536) {
  const info = lstatSync(path, {throwIfNoEntry: false});
  if (!info) return null;
  if (!info.isFile() || info.size > limit || info.nlink !== 1) throw new Error('文件不安全或内容过长');
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (info.dev !== stat.dev || info.ino !== stat.ino || stat.size > limit) throw unsafe();
    const data = readFileSync(fd);
    if (data.length > limit || data.includes(0)) throw new Error('文件无效或内容过长');
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(data);
  } finally { closeSync(fd); }
}

function atomic(dir, name, body, previous) {
  const tmp = botPath(dir, randomUUID() + '.tmp');
  writeFileSync(tmp, body, {flag: 'wx', mode: 0o600});
  try {
    const path = botPath(dir, name);
    if (previous !== undefined && readDocument(path) !== previous) throw new Error('本地文档已变更，请重新同步');
    renameSync(tmp, path);
  } finally {
    if (lstatSync(tmp, {throwIfNoEntry: false})) unlinkSync(tmp);
  }
}

export class BotHomes {
  constructor(dir, openPath, dialog) {
    this.dir = dir;
    this.openPath = openPath;
    this.dialog = dialog;
  }

  async pickBotWorkspace() {
    try {
      const selected = await this.dialog({properties: ['openDirectory']});
      if (selected.canceled) return {ok: true, path: null};
      const path = checkedDirectory(selected.filePaths[0]);
      if (path === parse(path).root) throw unsafe();
      const choices = botDirectory(this.dir, 'workspaces');
      atomic(choices, digest(path), path);
      return {ok: true, path};
    } catch { return {ok: false, error: '无法选择工作区，请选择普通本地目录'}; }
  }

  workspace(path) {
    if (!path) return null;
    const selected = checkedDirectory(path);
    if (readDocument(botPath(botDirectory(this.dir, 'workspaces'), digest(selected))) !== selected) throw unsafe();
    return selected;
  }

  getBotHome(input) { return this.sync(input, false); }
  syncBotHome(input) { return this.sync(input, true); }

  sync(input, write) {
    checkedDirectory(this.dir);
    const {botId, workspacePath, docRevision} = input;
    if (typeof botId !== 'string' || !/^[a-z0-9_-]{1,128}$/.test(botId) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(botId)) throw unsafe();
    if (write && (!Number.isSafeInteger(docRevision) || docRevision < 1 || Object.keys(documents).some(kind =>
      typeof input[kind] !== 'string' || input[kind].includes('\0') || Buffer.byteLength(input[kind]) > 65536))) {
      throw new Error('文档或版本无效');
    }
    const customWorkDir = this.workspace(workspacePath);
    const homeDir = botDirectory(botDirectory(this.dir, 'homes'), botId);
    for (const name of ['memory', 'skills', 'work', 'state']) botDirectory(homeDir, name);
    const stateDir = botPath(homeDir, 'state');
    const record = readDocument(botPath(stateDir, 'documents.json'));
    const state = record ? JSON.parse(record) : {revision: 0};
    const localDrift = {};
    const update = write && docRevision >= state.revision;
    for (const [kind, name] of Object.entries(documents)) {
      const local = readDocument(botPath(homeDir, name));
      const changed = local === null ? Boolean(state[kind]) : digest(local) !== state[kind];
      const body = update ? input[kind] : '';
      if (update && state.revision === docRevision && !changed && body !== local) throw new Error('文档版本冲突，请刷新后重试');
      localDrift[kind] = changed && !(update && local === body);
      if (localDrift[kind] || (!update && local !== null)) continue;
      if (local !== body) atomic(homeDir, name, body, local);
      state[kind] = digest(body);
    }
    if (update) state.revision = docRevision;
    if (JSON.stringify(state) !== record) atomic(stateDir, 'documents.json', JSON.stringify(state), record);
    return {botId, homeDir, workDir: customWorkDir ?? join(homeDir, 'work'), customWorkDir,
      soulPath: join(homeDir, documents.soul), memoryPath: join(homeDir, documents.memory),
      docRevision: state.revision, localDrift};
  }

  async openBotWorkspace(input) {
    try {
      const path = this.getBotHome(input).workDir;
      if (await this.openPath(path) === '') return {ok: true, path};
    } catch { /* Report a path-independent error to the renderer. */ }
    return {ok: false, error: '无法打开工作区，请重新选择目录'};
  }

  importBotHomeDocument({botId, kind}) {
    try {
      if (!Object.hasOwn(documents, kind)) throw unsafe();
      const body = readDocument(botPath(this.getBotHome({botId}).homeDir, documents[kind]));
      if (body !== null) return {ok: true, body};
    } catch { /* Do not forward native file errors. */ }
    return {ok: false, error: '无法读取本地文档，请检查文件大小和路径'};
  }
}
