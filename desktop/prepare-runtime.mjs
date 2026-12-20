import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {copyTree, removeTree} from './stage-runtime.mjs';

const desktop = import.meta.dirname;
const root = dirname(desktop);

export const POSTGRES_VERSION = '17.12.0';
export const POSTGRES_ARCHIVES = {
  'win-x64': {
    artifact: 'embedded-postgres-binaries-windows-amd64',
    innerTxz: 'postgres-windows-x86_64.txz',
    sha256: 'bebadbe868ed53adb1c12033a381e41005915205ea9fedaa2349f5467fa7016b',
  },
  'mac-arm64': {
    artifact: 'embedded-postgres-binaries-darwin-arm64v8',
    innerTxz: 'postgres-darwin-arm_64.txz',
    sha256: '31fcf0b329fa909e050c1bc615bdb0fd6180add1043c2612f5acd5a086449c0b',
  },
  'mac-x64': {
    artifact: 'embedded-postgres-binaries-darwin-amd64',
    innerTxz: 'postgres-darwin-x86_64.txz',
    sha256: 'aa639f96ffc1358a6191364835d93a8739289cee01d95ff1eab54ffe365625a8',
  },
};

export const PYTHON_TARGETS = {
  'win-x64': {uvTarget: 'cpython-3.12-windows-x86_64-none'},
  'win-arm64': {uvTarget: 'cpython-3.12-windows-aarch64-none'},
  'mac-arm64': {uvTarget: 'cpython-3.12-macos-aarch64-none'},
  'mac-x64': {uvTarget: 'cpython-3.12-macos-x86_64-none'},
};

export function postgresJarUrl(target) {
  const meta = POSTGRES_ARCHIVES[target];
  if (!meta) throw new Error('暂未配置预编译 PostgreSQL 17 包: ' + target);
  return `https://repo1.maven.org/maven2/io/zonky/test/postgres/${meta.artifact}/${POSTGRES_VERSION}/${meta.artifact}-${POSTGRES_VERSION}.jar`;
}

export function verifySha256(bytes, expected, label) {
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected.toLowerCase()) {
    throw new Error(`${label} SHA-256 校验失败: expected ${expected}, actual ${actual}`);
  }
  return actual;
}

function systemTar() {
  if (process.platform === 'win32') {
    const winTar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (existsSync(winTar)) return winTar;
  }
  return 'tar';
}

export async function prepareRuntime(os, arch, outRoot = process.env.VELA_RUNTIME_ROOT || join(desktop, 'runtime'), {
  fetchImpl = fetch,
  execImpl = execFileSync,
} = {}) {
  const target = `${os}-${arch}`;
  if (!PYTHON_TARGETS[target] || !POSTGRES_ARCHIVES[target]) {
    throw new Error('不支持自动拉取运行时平台: ' + target);
  }
  const win = os === 'win';
  const dest = resolve(outRoot, target);
  removeTree(dest);
  mkdirSync(dest, {recursive: true});

  const scratch = mkdtempSync(join(tmpdir(), `vela-prep-${target}-`));
  const tar = systemTar();
  try {
    // 1. Relocatable PostgreSQL 17 (SHA-256 verified)
    const pgMeta = POSTGRES_ARCHIVES[target];
    const url = postgresJarUrl(target);
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`下载 PostgreSQL 17 失败 (${res.status}): ${url}`);
    const jarBytes = Buffer.from(await res.arrayBuffer());
    verifySha256(jarBytes, pgMeta.sha256, pgMeta.artifact);
    const jarPath = join(scratch, 'pg.jar');
    writeFileSync(jarPath, jarBytes);
    execImpl(tar, ['-xf', jarPath, '-C', scratch, pgMeta.innerTxz], {stdio: 'inherit', windowsHide: true});
    const pgDest = join(dest, 'postgres');
    mkdirSync(pgDest, {recursive: true});
    execImpl(tar, ['-xJf', join(scratch, pgMeta.innerTxz), '-C', pgDest], {stdio: 'inherit', windowsHide: true});

    // 2. Relocatable CPython 3.12 (python-build-standalone via uv) + PDF requirements
    const pyMeta = PYTHON_TARGETS[target];
    const uvInstallDir = join(scratch, 'uv-python');
    mkdirSync(uvInstallDir, {recursive: true});
    execImpl('uv', ['python', 'install', pyMeta.uvTarget, '--install-dir', uvInstallDir, '--no-bin'], {
      stdio: 'inherit', windowsHide: true,
    });
    const installedDir = readdirSync(uvInstallDir)
      .map(name => join(uvInstallDir, name))
      .find(dir => !lstatSync(dir).isSymbolicLink() && existsSync(join(dir, win ? 'python.exe' : 'bin/python3')));
    if (!installedDir) throw new Error('未找到 uv 安装的便携 Python 3.12 目录');
    const pyDest = join(dest, 'python');
    copyTree(realpathSync(installedDir), pyDest,
      file => !/[\\/]EXTERNALLY-MANAGED$|\.(?:ttf|ttc|otf|otc|woff2?)$/i.test(file));
    const pyExe = join(pyDest, win ? 'python.exe' : 'bin/python3');
    const pipArgs = ['pip', 'install', '--system', '--break-system-packages', '--python', pyExe,
      '-r', join(root, 'server/pdf/requirements.txt')];
    execImpl('uv', pipArgs, {stdio: 'inherit', windowsHide: true});

    // 3. Target-architecture @img/sharp native modules matching package-lock.json
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
    const nativeNames = win
      ? [`sharp-win32-${arch}`]
      : [`sharp-darwin-${arch}`, `sharp-libvips-darwin-${arch}`];
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const packDir = join(scratch, 'npm-pack');
    mkdirSync(packDir, {recursive: true});
    for (const name of nativeNames) {
      const lockKey = `node_modules/@img/${name}`;
      const version = lock.packages[lockKey]?.version;
      if (!version) throw new Error(`package-lock.json 缺少 ${lockKey} 版本记录`);
      const localPkg = join(root, lockKey);
      const targetPkgDir = join(dest, 'node_modules', '@img', name);
      if (existsSync(join(localPkg, 'package.json')) &&
          JSON.parse(readFileSync(join(localPkg, 'package.json'), 'utf8')).version === version) {
        copyTree(localPkg, targetPkgDir);
        continue;
      }
      const packed = execImpl(npmCmd, ['pack', `@img/${name}@${version}`, '--pack-destination', packDir, '--silent'], {
        encoding: 'utf8', windowsHide: true, shell: process.platform === 'win32',
      }).trim().split(/\r?\n/).at(-1);
      const unpackDir = join(scratch, 'unpack-' + name);
      mkdirSync(unpackDir, {recursive: true});
      execImpl(tar, ['-xzf', join(packDir, packed), '-C', unpackDir], {stdio: 'inherit', windowsHide: true});
      copyTree(join(unpackDir, 'package'), targetPkgDir);
    }

    console.log(`Vela runtime prepared · ${target} → ${dest}`);
    return dest;
  } finally {
    removeTree(scratch);
  }
}

if (import.meta.main) {
  const [os = process.platform === 'darwin' ? 'mac' : 'win', arch = process.arch] = process.argv.slice(2, 4);
  const outRoot = process.argv[4];
  await prepareRuntime(os, arch, outRoot);
}
