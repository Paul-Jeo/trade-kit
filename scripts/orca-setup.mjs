import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, lstatSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const stat = path => lstatSync(path, {throwIfNoEntry: false});
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');

function primaryRoot(cwd, env) {
  const configured = env.ORCA_ROOT_PATH || env.CONDUCTOR_ROOT_PATH;
  if (configured) return resolve(cwd, configured);
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd, encoding: 'utf8'});
  return git.status === 0 && git.stdout.trim() ? dirname(git.stdout.trim()) : undefined;
}

function matchingDependencies(source, target, desktop) {
  const lock = 'package-lock.json';
  const manifest = desktop && !existsSync(join(source, lock)) && !existsSync(join(target, lock))
    ? 'package.json' : lock;
  const a = join(source, manifest);
  const b = join(target, manifest);
  return existsSync(a) && existsSync(b) && digest(a) === digest(b);
}

function cleanTemp(cwd, dir) {
  const path = join(cwd, dir);
  if (!stat(dirname(path))?.isDirectory() || !stat(path)?.isDirectory()) return;
  const tracked = spawnSync('git', ['ls-files', '-z', '--', dir], {cwd});
  if (tracked.status === 0 && !tracked.stdout.length) rmSync(path, {recursive: true});
}

export function runOrcaSetup({cwd = process.cwd(), env = process.env, archive = false, execute = execFileSync} = {}) {
  const worktree = resolve(cwd);
  const root = primaryRoot(worktree, env);
  if (!root || !existsSync(root) || !relative(realpathSync(root), realpathSync(worktree))) return;

  for (const pkg of ['.', 'desktop']) {
    const target = join(worktree, pkg);
    if (!stat(target)?.isDirectory()) continue;
    const modules = join(target, 'node_modules');
    const existing = stat(modules);
    if (archive) {
      if (existing?.isSymbolicLink()) unlinkSync(modules);
      continue;
    }
    if (existing) continue;
    const source = join(root, pkg);
    const shared = join(source, 'node_modules');
    if (stat(shared)?.isDirectory() && matchingDependencies(source, target, pkg === 'desktop')) {
      symlinkSync(shared, modules, process.platform === 'win32' ? 'junction' : 'dir');
    } else if (pkg === '.') {
      execute('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], {
        cwd: worktree, stdio: 'inherit', shell: process.platform === 'win32',
      });
    } else {
      console.log('Desktop dependencies unavailable or changed. Run npm install --prefix desktop if needed.');
    }
  }
  if (archive) {
    cleanTemp(worktree, '.local/tmp');
    cleanTemp(worktree, 'tmp');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runOrcaSetup({archive: process.argv.includes('--archive')});
}
