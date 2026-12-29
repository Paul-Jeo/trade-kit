import {spawn} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {cliPath, findNpmCli, velaToolsBinDir, velaToolsDir} from './bot-cli.mjs';

export const NODE_DOWNLOAD_GUIDE_URL = 'https://nodejs.org/en/download';
const INSTALL_TIMEOUT_MS = 300_000;
const MAX_STDERR_TAIL = 2048;

// Strict backend-only allowlist. Never accept package names or shell commands from the renderer.
export const CLI_INSTALL_SPECS = Object.freeze({
  codex: Object.freeze({
    kind: 'npm',
    packageName: '@openai/codex',
    displayName: 'Codex CLI',
  }),
  claude: Object.freeze({
    kind: 'npm',
    packageName: '@anthropic-ai/claude-code',
    displayName: 'Claude Code CLI',
  }),
  workbuddy: Object.freeze({
    kind: 'npm',
    packageName: '@tencent-ai/codebuddy-code',
    displayName: 'CodeBuddy CLI',
  }),
  antigravity: Object.freeze({
    kind: 'guide',
    displayName: 'Antigravity CLI (agy)',
    guideUrl: 'https://antigravity.google/download',
    message: 'Antigravity CLI (agy) 需通过官方安装包安装，请前往官网下载并在安装后点击「刷新」。',
  }),
  kimi: Object.freeze({
    kind: 'guide',
    displayName: 'Kimi CLI',
    guideUrl: 'https://www.kimi.com/coding/docs/en/kimi-cli.html',
    message: 'Kimi CLI 需按官方指南安装，安装完成后点击「刷新」即可识别，或直接添加 Kimi API Key。',
  }),
});

export function getCliInstallSpec(provider) {
  if (typeof provider !== 'string' || !Object.hasOwn(CLI_INSTALL_SPECS, provider)) {
    return null;
  }
  return CLI_INSTALL_SPECS[provider];
}

function sanitizeLine(raw) {
  return String(raw ?? '')
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 240);
}

function buildInstallEnv(env, home, platform) {
  const next = {...env};
  if (platform === 'win32') {
    for (const key of Object.keys(next)) {
      if (key.toLowerCase() === 'path') delete next[key];
    }
  }
  next.PATH = cliPath(env, home, platform);
  next.npm_config_update_notifier = 'false';
  return next;
}

export async function installProviderCli({
  provider,
  home = homedir(),
  env = process.env,
  platform = process.platform,
  signal,
  onProgress,
  findNpm = findNpmCli,
  spawnFn = spawn,
  timeoutMs = INSTALL_TIMEOUT_MS,
} = {}) {
  const spec = getCliInstallSpec(provider);
  if (!spec) {
    return {
      ok: false,
      code: 'unsupported_provider',
      provider: typeof provider === 'string' ? provider : '',
      message: '该 AI 提供商不支持一键安装 CLI。',
    };
  }

  const emit = (phase, message, line = '') => {
    onProgress?.({
      provider,
      phase,
      message,
      line: sanitizeLine(line),
      updatedAt: new Date().toISOString(),
    });
  };

  if (spec.kind === 'guide') {
    emit('guide', spec.message);
    return {
      ok: false,
      code: 'guide_only',
      provider,
      message: spec.message,
      guideUrl: spec.guideUrl,
    };
  }

  const npm = findNpm(home, env, platform);
  if (!npm) {
    const message = '未检测到本机 Node.js / npm，请先安装 Node.js (LTS) 后再使用一键安装。';
    emit('npm_missing', message);
    return {
      ok: false,
      code: 'npm_missing',
      provider,
      message,
      guideUrl: NODE_DOWNLOAD_GUIDE_URL,
    };
  }

  const toolsDir = velaToolsDir(home);
  const binDir = velaToolsBinDir(home);
  try {
    mkdirSync(toolsDir, {recursive: true});
  } catch {
    const message = '无法创建本机工具目录 ~/.vela/tools，请检查目录权限。';
    emit('error', message);
    return {
      ok: false,
      code: 'install_failed',
      provider,
      exitCode: -1,
      message,
    };
  }

  const installArgs = [...npm.args, 'install', '--prefix', toolsDir, '--no-audit', '--no-fund', spec.packageName];
  emit('installing', `正在安装 ${spec.displayName} 到 ~/.vela/tools…`);

  return new Promise(resolve => {
    let settled = false;
    let stderrTail = '';
    let child;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    try {
      child = spawnFn(npm.file, installArgs, {
        cwd: toolsDir,
        env: buildInstallEnv(env, home, platform),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const message = `未能启动 npm 安装进程：${error instanceof Error ? error.message : '请检查本机环境'}`;
      emit('error', message);
      return finish({ok: false, code: 'install_failed', provider, exitCode: -1, message});
    }

    const onAbort = () => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      emit('cancelled', '已取消安装。');
      finish({ok: false, code: 'cancelled', provider, exitCode: -1, message: '已取消安装。'});
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, {once: true});

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      const message = `安装 ${spec.displayName} 超时，请检查网络连接后重试。`;
      emit('error', message);
      finish({ok: false, code: 'install_failed', provider, exitCode: -1, message, stderrTail});
    }, timeoutMs);

    const handleStream = (chunk, isStderr) => {
      const text = chunk.toString('utf8');
      if (isStderr) stderrTail = (stderrTail + text).slice(-MAX_STDERR_TAIL);
      const lines = text.split(/\r?\n/).map(sanitizeLine).filter(Boolean);
      const latest = lines.at(-1);
      if (latest) emit('installing', `正在安装 ${spec.displayName}…`, latest);
    };

    child.stdout?.on('data', chunk => handleStream(chunk, false));
    child.stderr?.on('data', chunk => handleStream(chunk, true));
    child.once('error', error => {
      const message = `安装 ${spec.displayName} 失败：${error instanceof Error ? error.message : '无法执行 npm'}`;
      emit('error', message);
      finish({ok: false, code: 'install_failed', provider, exitCode: -1, message, stderrTail});
    });
    child.once('close', code => {
      if (code === 0) {
        emit('verifying', `${spec.displayName} 安装完成，正在刷新检测状态…`);
        finish({
          ok: true,
          code: 'installed',
          provider,
          packageName: spec.packageName,
          toolsDir,
          binDir,
          exitCode: 0,
          message: `${spec.displayName} 已安装到 ~/.vela/tools`,
        });
      } else {
        const tailLine = stderrTail.split(/\r?\n/).map(sanitizeLine).filter(Boolean).at(-1) || '';
        const message = tailLine
          ? `安装 ${spec.displayName} 失败（退出码 ${code ?? -1}）：${tailLine}`
          : `安装 ${spec.displayName} 失败（退出码 ${code ?? -1}），请检查网络或 npm 镜像源后重试。`;
        emit('error', message, tailLine);
        finish({
          ok: false,
          code: 'install_failed',
          provider,
          exitCode: typeof code === 'number' ? code : -1,
          message,
          stderrTail: sanitizeLine(stderrTail),
        });
      }
    });
  });
}
