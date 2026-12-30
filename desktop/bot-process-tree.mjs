import {execFile, execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, isAbsolute, join} from 'node:path';
import {promisify} from 'node:util';
import {chatCliInput, isMissingSession} from './bot-cli.mjs';
import {botDirectory, botPath} from './boundaries.mjs';

// Real Win32 Job Object supervisor (AnyCPU: native 64-bit on both x64 and ARM64).
// The supervisor joins a kill-on-close Job Object BEFORE spawning the CLI, so even
// detached/unref grandchildren cannot break away and are reaped by the NT kernel the
// instant the CLI exits or the desktop parent terminates.
const supervisor = String.raw`
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
class BotJob {
  const string K = "kernel32.dll";
  [DllImport(K)] static extern IntPtr CreateJobObject(IntPtr security, IntPtr name);
  [DllImport(K)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits data, int size);
  [DllImport(K)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport(K)] static extern IntPtr GetCurrentProcess();
  [DllImport(K)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport(K)] static extern uint WaitForMultipleObjects(int count, IntPtr[] handles, bool all, uint timeout);
  [DllImport(K)] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport(K)] static extern IntPtr GetStdHandle(int id);
  [DllImport(K)] static extern IntPtr GetCommandLineW();
  [DllImport(K, CharSet=CharSet.Unicode)] static extern bool CreateProcess(
    string app, StringBuilder args, IntPtr processSecurity, IntPtr threadSecurity, bool inherit,
    uint flags, IntPtr env, string cwd, ref Startup info, out ProcessInfo process);

  [StructLayout(LayoutKind.Sequential)]
  struct BasicLimits {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IoCounters {
    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ExtendedLimits {
    public BasicLimits Basic;
    public IoCounters Io;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Startup {
    public int size;
    public IntPtr reserved, desktop, title;
    public int x,y,width,height,columns,rows,fill,flags;
    public short show, reservedSize;
    public IntPtr reservedData, stdin, stdout, stderr;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }

  static int Main(string[] args) {
    try {
      int pid = int.Parse(Environment.GetEnvironmentVariable("TK_JOB_PARENT"));
      Environment.SetEnvironmentVariable("TK_JOB_PARENT", null);
      IntPtr parent = OpenProcess(0x100000, false, pid);
      IntPtr job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
      ExtendedLimits limits = new ExtendedLimits();
      limits.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
      if (parent == IntPtr.Zero || job == IntPtr.Zero ||
          !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))) ||
          !AssignProcessToJobObject(job, GetCurrentProcess())) return 125;
      string expected = Environment.GetEnvironmentVariable("TK_JOB_DIGEST");
      Environment.SetEnvironmentVariable("TK_JOB_DIGEST", null);
      string line = Marshal.PtrToStringUni(GetCommandLineW());
      int end = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
      if (end <= 0 || line[end] != ' ') return 125;
      Startup s = new Startup {size=Marshal.SizeOf(typeof(Startup)), flags=256,
        stdin=GetStdHandle(-10), stdout=GetStdHandle(-11), stderr=GetStdHandle(-12)};
      ProcessInfo child;
      using (FileStream image = File.Open(args[0], FileMode.Open, FileAccess.Read, FileShare.Read)) {
        if (expected != null) {
          using (SHA256 hash = SHA256.Create())
            if (BitConverter.ToString(hash.ComputeHash(image)).Replace("-", "").ToLowerInvariant() != expected) return 125;
        }
        if (!CreateProcess(args[0], new StringBuilder(line.Substring(end+1)), IntPtr.Zero, IntPtr.Zero,
            true, 0x08000000, IntPtr.Zero, null, ref s, out child)) return 125;
      }
      int code;
      if (WaitForMultipleObjects(2, new IntPtr[]{parent,child.process}, false, 0xffffffff) != 1 ||
          !GetExitCodeProcess(child.process, out code)) return 125;
      return code;
    } catch { return 125; }
  }
}
`;

let compiled;
const compile = promisify(execFile);
const fileDigest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const active = new Set();
const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');

function killWindowsFallback(child) {
  if (!child?.pid) return;
  try {
    execFileSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'});
  } catch {
    child.kill('SIGKILL');
  }
}

function stopFallbackChildren() {
  for (const child of active) killWindowsFallback(child);
}

function watchWindowsFallback(child) {
  if (!child.pid) return child;
  if (!active.size) process.once('exit', stopFallbackChildren);
  active.add(child);
  const watcher = spawn(process.execPath, ['-e', `
    const [file, pid] = process.argv.slice(1);
    let done = false;
    process.stdin.on('data', () => { done = true; });
    process.stdin.on('end', () => {
      if (!done) require('node:child_process').spawnSync(file, ['/PID', pid, '/T', '/F'],
        {windowsHide: true, stdio: 'ignore'});
    });
  `, taskkill, String(child.pid)], {
    env: {SystemRoot: process.env.SystemRoot, ELECTRON_RUN_AS_NODE: '1'},
    stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, shell: false,
  });
  watcher.once('error', () => killWindowsFallback(child));
  watcher.stdin.on('error', () => killWindowsFallback(child));
  watcher.unref();
  watcher.stdin.unref();
  child.once('exit', () => {
    active.delete(child);
    if (!active.size) process.removeListener('exit', stopFallbackChildren);
    killWindowsFallback(child);
    watcher.stdin.end('done');
  });
  return child;
}

async function windowsSupervisor(root, signal) {
  if (compiled?.root === root && existsSync(compiled.exe) && fileDigest(botPath(compiled.dir, 'job.exe')) === compiled.hash) {
    return compiled.exe;
  }
  const system = process.env.SystemRoot || 'C:\\Windows';
  const compiler = [
    join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    join(system, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ].find(existsSync);
  if (!compiler) throw new Error('csc.exe unavailable');
  const dir = mkdtempSync(join(botDirectory(root, 'bot-tools'), 'build-'));
  const source = botPath(dir, 'job.cs');
  const exe = botPath(dir, 'job.exe');
  function cleanup() {
    if (!existsSync(dir)) return;
    for (const name of ['job.cs', 'job.exe']) {
      const path = botPath(dir, name);
      if (existsSync(path)) unlinkSync(path);
    }
    rmdirSync(dir);
  }
  try {
    writeFileSync(source, supervisor, {flag: 'wx'});
    await compile(compiler, ['/nologo', '/noconfig', '/platform:anycpu', '/out:' + exe, source], {
      cwd: dir, shell: false, windowsHide: true, timeout: 10000, signal, maxBuffer: 32768,
      env: {SystemRoot: system, TEMP: dir, TMP: dir},
    });
    compiled = {root, dir, exe, hash: fileDigest(exe)};
    process.once('exit', () => {
      try { cleanup(); } catch { /* Supervisor may still be exiting with parent. */ }
    });
    return exe;
  } catch (error) {
    cleanup();
    throw error;
  }
}

async function matchesDigest(file, expected, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, {signal})) hash.update(chunk);
  return hash.digest('hex') === expected;
}

function verifiedLaunch(launch, signal) {
  return (file, args, options, expectedDigest) => {
    if (!expectedDigest) return launch(file, args, options);
    return matchesDigest(file, expectedDigest, signal).then(matches => {
      signal?.throwIfAborted();
      return matches ? launch(file, args, options) : null;
    });
  };
}

// A detached Node subprocess otherwise creates a second process group before
// its parent can exit. Keep Node's asynchronous spawns in this launch's group.
// This is lifecycle management, not a sandbox for untrusted native code.
const keepNodeGroup = `
  import {ChildProcess} from 'node:child_process';
  const spawn = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function(options) {
    return spawn.call(this, options?.detached ? {...options, detached: false} : options);
  };
`;
const nodeGroupImport = '--import=data:text/javascript;base64,' + Buffer.from(keepNodeGroup).toString('base64');

function launchPosix(file, args, options) {
  const node = basename(file) === 'node' || basename(file) === 'nodejs' ||
    (file === process.execPath && options.env?.ELECTRON_RUN_AS_NODE === '1');
  return spawn(file, node ? [nodeGroupImport, ...args] : args,
    {...options, detached: true, shell: false, windowsHide: true});
}

export async function processTree(root, {platform = process.platform, signal} = {}) {
  if (platform === 'win32' && process.platform === 'win32') {
    try {
      const exe = await windowsSupervisor(root, signal);
      return {
        mode: 'windows_job_object',
        launch(file, args, options, expectedDigest) {
          const env = {...options.env, TK_JOB_PARENT: String(process.pid)};
          if (expectedDigest) env.TK_JOB_DIGEST = expectedDigest;
          return spawn(exe, [file, ...args], {...options, env, shell: false, windowsHide: true});
        },
        kill: child => child.kill('SIGKILL'),
      };
    } catch {
      signal?.throwIfAborted();
      return {
        mode: 'windows_job_object',
        launch: verifiedLaunch((file, args, options) => watchWindowsFallback(spawn(file, args, {...options, shell: false, windowsHide: true})), signal),
        kill: killWindowsFallback,
      };
    }
  }
  if (['linux', 'darwin', 'freebsd'].includes(platform)) {
    return {
      mode: 'posix_process_group',
      launch: verifiedLaunch(launchPosix, signal),
      kill(child) {
        if (!child.pid) return;
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      },
    };
  }
  return {mode: 'unavailable'};
}

export function executeContained(tree, {file, args, cwd, env, signal, input = '', onData, digest,
  maxStderrBytes = 32 * 1024, maxStdoutBytes = 512 * 1024, onStderr}) {
  if (!tree.launch || !isAbsolute(file) || signal.aborted) throw new Error('本机运行不可用');
  const resuming = args.includes('resume') || args.includes('--resume');
  input = chatCliInput(signal, args, input);
  const launched = tree.launch(file, args, {cwd, env, stdio: 'pipe'}, digest);
  if (launched instanceof Promise) return launched.then(child => child ? supervise(child) : 125);
  return supervise(launched);

  function supervise(child) {
    return new Promise((resolve, reject) => {
      let failed = false, stdout = 0, stderr = 0;
      const interactive = maxStderrBytes > 32 * 1024 || maxStdoutBytes > 512 * 1024;
      let tail = Buffer.alloc(0);
      let stale = false;
      // Some CLIs keep the pipe open after rejecting resume. Preserve the diagnostic for the provider's replay guard.
      const endStaleResume = detail => {
        if (!resuming || stale || !isMissingSession(detail)) return;
        stale = true;
        try { tree.kill(child); } catch { stop(); }
      };
      const stop = () => {
        if (failed) return;
        failed = true;
        try {
          tree.kill(child);
        } catch (error) {
          // On macOS killpg can return EPERM while a just-exited CLI is
          // being reaped. Retry the group on exit and fail this run closed.
          try { child.kill('SIGKILL'); } catch { reject(error); }
        }
      };
      signal.addEventListener('abort', stop, {once: true});
      child.once('error', stop);
      child.stdin.on('error', stop);
      child.stdout.on('error', stop);
      child.stderr.on('error', stop);
      child.stdout.on('data', chunk => {
        const remaining = maxStdoutBytes - stdout;
        stdout += chunk.length;
        if (!interactive && stdout > maxStdoutBytes) return stop();
        if (!failed && remaining > 0) {
          try {
            onData?.(chunk.subarray(0, remaining));
            if (resuming) {
              for (const line of chunk.toString().split('\n')) {
                if (/^\s*\{\s*"type"\s*:\s*"(?:error|turn.failed)"/.test(line)) endStaleResume(line);
              }
            }
          } catch { stop(); }
        }
      });
      child.stderr.on('data', chunk => {
        stderr += chunk.length;
        if (stderr > maxStderrBytes && !interactive) return stop();
        if (onStderr && !stale) {
          tail = Buffer.concat([tail, chunk.subarray(-4096)]).subarray(-4096);
          if (resuming) endStaleResume(tail.toString());
        }
      });
      child.once('exit', () => {
        if (tree.mode === 'posix_process_group') {
          try { tree.kill(child); } catch { failed = true; }
        }
      });
      child.once('close', code => {
        signal.removeEventListener('abort', stop);
        try { onStderr?.(tail); } catch { failed = true; }
        if (failed || !child.stdout.readableEnded || !child.stderr.readableEnded || (code === null && !stale)) {
          reject(new Error('本机进程已中止'));
        } else resolve(stale ? 1 : code);
      });
      if (signal.aborted) stop();
      else child.stdin.end(input);
    });
  }
}
