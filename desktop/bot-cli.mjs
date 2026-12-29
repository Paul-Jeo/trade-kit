import {accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync, statSync} from 'node:fs';
import {dirname, isAbsolute, join, posix, relative, win32} from 'node:path';
import {homedir} from 'node:os';

const names = {
  codex: ['codex'], claude: ['claude'], workbuddy: ['codebuddy', 'cbc', 'workbuddy'],
  antigravity: ['agy', 'antigravity'], kimi: ['kimi'],
};
const packages = {
  codex: ['@openai/codex'], claude: ['@anthropic-ai/claude-code'],
  workbuddy: ['@tencent-ai/codebuddy-code', '@tencent-ai/workbuddy'],
  antigravity: ['@google/antigravity-cli', 'antigravity-cli'], kimi: ['@moonshot-ai/kimi-cli', 'kimi-cli'],
};

export function velaToolsDir(home = homedir()) {
  return join(home, '.vela', 'tools');
}

export function velaToolsBinDir(home = homedir()) {
  return join(velaToolsDir(home), 'node_modules', '.bin');
}

export function cliDirectories(home = homedir(), env = process.env, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const isAbs = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute;
  const rawPathDirs = (env.PATH ?? env.Path ?? '').split(sep).map(d => d.trim().replace(/^"|"$/g, ''));
  const dirs = [velaToolsBinDir(home), velaToolsDir(home), ...rawPathDirs];
  if (platform === 'win32') {
    const programs = join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Programs');
    dirs.push(join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'),
      join(home, '.local', 'bin'), join(home, 'scoop', 'shims'),
      join(env.VOLTA_HOME || join(home, '.volta'), 'bin'),
      join(env.ProgramFiles || 'C:\\Program Files', 'nodejs'));
    for (const name of ['Antigravity-CLI', 'Antigravity', 'CodeBuddy', 'WorkBuddy', 'Claude', 'Codex', 'Kimi', 'nodejs']) {
      dirs.push(join(programs, name), join(programs, name, 'bin'));
    }
    const system = env.SystemRoot || env.WINDIR || 'C:\\Windows';
    dirs.push(join(system, 'System32'), system);
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin'),
      join(home, '.local', 'lib', 'nodejs', 'node-lts', 'bin'),
      join(home, '.volta', 'bin'), join(home, '.npm-global', 'bin'));
    const localNode = join(home, '.local', 'lib', 'nodejs');
    if (existsSync(localNode)) {
      try {
        for (const v of readdirSync(localNode).filter(v => /^[\w.-]+$/.test(v))
          .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))) dirs.push(join(localNode, v, 'bin'));
      } catch { /* An unreadable local nodejs directory is optional. */ }
    }
    const versions = join(env.NVM_DIR || join(home, '.nvm'), 'versions', 'node');
    if (existsSync(versions)) {
      try {
        for (const v of readdirSync(versions).filter(v => /^v?\d+(\.\d+){1,2}$/.test(v))
          .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))) dirs.push(join(versions, v, 'bin'));
      } catch { /* An unreadable nvm installation is optional. */ }
    }
    dirs.push('/usr/bin', '/bin', '/usr/sbin', '/sbin');
  }
  return [...new Set(dirs.filter(d => isAbs(d) && !/[\0\r\n"]/.test(d)))];
}

export function cliPath(env = process.env, home = env.USERPROFILE || env.HOME || homedir(), platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  return cliDirectories(home, env, platform).join(sep);
}

function executable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch { return false; }
}

function npmEntry(dir, provider, name) {
  const shim = join(dir, name + '.cmd');
  const candidates = new Set(packages[provider]);
  if (existsSync(shim)) {
    const st = statSync(shim, {throwIfNoEntry: false});
    if (!st?.isFile() || st.size > 65536) return;
    const shimText = readFileSync(shim, 'utf8');
    const match = shimText.match(/node_modules[\\/]((?:@[\w.-]+[\\/])?[\w.-]+)[\\/]/i)
      ?? shimText.match(/[\\/]\.\.[\\/]((?:@[\w.-]+[\\/])?[\w.-]+)[\\/]/i);
    if (match && !match[1].split(/[\\/]/).some(part => part.startsWith('.'))) candidates.add(join(...match[1].split(/[\\/]/)));
  }
  const moduleBases = [join(dir, 'node_modules')];
  if (/[\\/]node_modules[\\/]\.bin$/i.test(dir)) moduleBases.push(join(dir, '..'));
  for (const base of moduleBases) {
    for (const pkg of candidates) {
      const root = join(base, pkg);
      try {
        const {bin} = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
        const entry = typeof bin === 'string' ? bin : bin?.[name] ?? bin?.[names[provider][0]];
        if (typeof entry !== 'string' || !/\.[cm]?js$/i.test(entry) || isAbsolute(entry)) continue;
        const path = realpathSync.native(join(root, entry));
        const rel = relative(realpathSync.native(root), path);
        if (!rel.startsWith('..') && !isAbsolute(rel) && statSync(path).isFile()) return path;
      } catch { /* Skip incomplete npm installs. */ }
    }
  }
}

export function findNpmCli(home = homedir(), env = process.env, platform = process.platform) {
  const dirs = cliDirectories(home, env, platform);
  const windows = platform === 'win32';
  if (!windows) {
    for (const dir of dirs) {
      const file = join(dir, 'npm');
      if (executable(file)) return {file, args: []};
    }
    return null;
  }
  const node = dirs.map(d => join(d, 'node.exe')).find(executable);
  for (const dir of dirs) {
    const exe = join(dir, 'npm.exe');
    if (executable(exe)) return {file: exe, args: []};
    if (node) {
      const shim = join(dir, 'npm.cmd');
      if (existsSync(shim)) {
        const st = statSync(shim, {throwIfNoEntry: false});
        if (st?.isFile() && st.size <= 65536) {
          const match = readFileSync(shim, 'utf8').match(/node_modules[\\/]npm[\\/]bin[\\/]npm-cli\.js/i);
          if (match) {
            const fromShim = join(dir, ...match[0].split(/[\\/]/));
            if (existsSync(fromShim) && statSync(fromShim, {throwIfNoEntry: false})?.isFile()) {
              return {file: node, args: [fromShim]};
            }
          }
        }
      }
      for (const candidate of [
        join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        join(dir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      ]) {
        if (existsSync(candidate) && statSync(candidate, {throwIfNoEntry: false})?.isFile()) {
          return {file: node, args: [candidate]};
        }
      }
    }
  }
  if (node) {
    const bundled = join(dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (existsSync(bundled) && statSync(bundled, {throwIfNoEntry: false})?.isFile()) {
      return {file: node, args: [bundled]};
    }
  }
  return null;
}

export function* cliCandidates(provider, home = homedir(), env = process.env, platform = process.platform, arch = process.arch) {
  const dirs = cliDirectories(home, env, platform);
  const windows = platform === 'win32';
  for (const dir of dirs) {
    if (windows && provider === 'codex') {
      const root = join(dir, 'node_modules', '@openai', 'codex');
      const hoisted = join(dir, 'node_modules', '@openai', 'codex-win32-' + arch);
      const target = (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc';
      for (const parent of [join(root, 'node_modules', '@openai', 'codex-win32-' + arch), hoisted, root]) {
        for (const subdir of ['bin', 'codex']) {
          const file = join(parent, 'vendor', target, subdir, 'codex.exe');
          if (executable(file)) yield {file, args: []};
        }
      }
    }
    for (const name of names[provider] ?? []) {
      const file = join(dir, windows ? name + '.exe' : name);
      if (executable(file)) yield {file, args: []};
      if (!windows || !(existsSync(join(dir, name + '.cmd')) ||
        (provider === 'codex' && existsSync(join(dir, 'node_modules', '@openai', 'codex'))))) continue;
      const entry = npmEntry(dir, provider, name);
      if (!entry) continue;
      const node = [dir, ...dirs].map(d => join(d, 'node.exe')).find(executable);
      if (node) yield {file: node, args: [entry]};
    }
  }
}

export function findProviderCli(...args) {
  return cliCandidates(...args).next().value ?? null;
}
