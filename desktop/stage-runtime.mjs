import {copyFileSync, existsSync, globSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmdirSync, symlinkSync, unlinkSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';

const desktop = import.meta.dirname;
const platform = process.platform === 'darwin' ? 'mac' : 'win';
const font = /\.(?:ttf|ttc|otf|otc|woff2?)$/i;

// Node 24/25 fs.cpSync & fs.rmSync hit a Windows libuv bug on non-ASCII paths; traverse via JS fs primitives.
export function removeTree(target) {
  let stat;
  try { stat = lstatSync(target); } catch { return; }
  if (stat.isDirectory() && !stat.isSymbolicLink()) {
    for (const entry of readdirSync(target)) removeTree(join(target, entry));
    rmdirSync(target);
  } else {
    unlinkSync(target);
  }
}

export function copyTree(src, dest, filter) {
  if (filter && !filter(src)) return;
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) {
    mkdirSync(dirname(dest), {recursive: true});
    symlinkSync(readlinkSync(src), dest);
  } else if (stat.isDirectory()) {
    mkdirSync(dest, {recursive: true});
    for (const entry of readdirSync(src)) copyTree(join(src, entry), join(dest, entry), filter);
  } else if (stat.isFile()) {
    mkdirSync(dirname(dest), {recursive: true});
    copyFileSync(src, dest);
  }
}

export function stageRuntime(os, arch, sourceRoot = process.env.VELA_RUNTIME_ROOT || join(desktop, 'runtime'),
  destination = join(desktop, 'staged')) {
  if (!['win', 'mac'].includes(os) || !['x64', 'arm64'].includes(arch)) throw new Error('不支持的运行时平台');
  const target = os + '-' + arch;
  const source = resolve(sourceRoot, target);
  const output = resolve(destination, target);
  const win = os === 'win';
  const required = ['postgres', 'initdb', 'pg_ctl']
    .map(name => join('postgres', 'bin', name + (win ? '.exe' : '')));
  required.push(win ? 'python/python.exe' : 'python/bin/python3');
  for (const file of required) {
    if (!existsSync(join(source, file))) throw new Error('请将便携 PostgreSQL 17 和含 PDF 依赖的 Python 放入 VELA_RUNTIME_ROOT/' +
      target + '，缺少 ' + join(source, file));
  }
  if (!globSync('postgres/share/**/postgres.bki', {cwd: source}).length) {
    throw new Error('请将便携 PostgreSQL 17 和含 PDF 依赖的 Python 放入 VELA_RUNTIME_ROOT/' +
      target + '，缺少 ' + join(source, 'postgres/share/postgres.bki'));
  }
  if (source === output) throw new Error('运行时源目录与输出目录不能相同');
  const native = win ? ['sharp-win32-' + arch] : ['sharp-darwin-' + arch, 'sharp-libvips-darwin-' + arch];
  const lock = JSON.parse(readFileSync(join(desktop, '../package-lock.json'), 'utf8'));
  const modules = native.map(name => {
    const path = 'node_modules/@img/' + name;
    const dir = [join(source, path), join(desktop, '..', path)].find(d => existsSync(join(d, 'package.json')));
    if (!dir || JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version !== lock.packages[path]?.version) {
      throw new Error('请按根锁文件准备 ' + join(source, path));
    }
    return {dir, name};
  });
  removeTree(output);
  mkdirSync(output, {recursive: true});
  const filter = file => !font.test(file) && !/[\\/](?:__pycache__|pgdata|\.env|\.git|\.DS_Store)$/i.test(file);
  for (const dir of ['postgres', 'python']) {
    copyTree(join(source, dir), join(output, 'runtime', dir), filter);
  }
  for (const {dir, name} of modules) copyTree(dir, join(output, 'native', name), filter);
  console.log('Vela · ' + target + ' → ' + output);
  return output;
}

if (import.meta.main) {
  const [os, singleArch] = process.argv.slice(2);
  for (const arch of (singleArch ? [singleArch] : os ? ['x64', 'arm64'] : [process.arch])) {
    stageRuntime(os || platform, arch);
  }
}
