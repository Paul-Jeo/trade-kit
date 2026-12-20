import {execFile, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {promisify} from 'node:util';
import {botDirectory, botPath} from './boundaries.mjs';

// The supervisor joins the job BEFORE creating the CLI. No child can run outside it,
// and the supervisor alone owns its non-inheritable kill-on-close handle.
const supervisor = String.raw`
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
class BotJob {
  const string K = "kernel32.dll";
  [DllImport(K)] static extern IntPtr CreateJobObject(IntPtr security, IntPtr name);
  [DllImport(K)] static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] data, int size);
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
  struct Startup {
    public int size;
    public IntPtr reserved, desktop, title;
    public int x,y,width,height,columns,rows,fill,flags;
    public short show, reservedSize;
    public IntPtr reservedData, stdin, stdout, stderr;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }

  static void CheckPath(string path) {
    for (; path != null; path = Path.GetDirectoryName(path))
      if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new IOException();
  }

  static int Main(string[] args) {
    try {
      int pid = int.Parse(Environment.GetEnvironmentVariable("TK_JOB_PARENT"));
      Environment.SetEnvironmentVariable("TK_JOB_PARENT", null);
      IntPtr parent = OpenProcess(0x100000, false, pid);
      IntPtr job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
      byte[] limits = new byte[144]; // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION
      limits[17] = 0x20; // LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
      if (parent == IntPtr.Zero || job == IntPtr.Zero ||
          !SetInformationJobObject(job, 9, limits, limits.Length) ||
          !AssignProcessToJobObject(job, GetCurrentProcess())) return 125;
      CheckPath(args[0]);
      CheckPath(Environment.CurrentDirectory);
      CheckPath(Environment.GetEnvironmentVariable("CODEX_HOME"));
      CheckPath(Environment.GetEnvironmentVariable("TEMP"));
      string expected = Environment.GetEnvironmentVariable("TK_JOB_DIGEST");
      Environment.SetEnvironmentVariable("TK_JOB_DIGEST", null);
      // Forward libuv's quoted argument vector verbatim, dropping only our own image name.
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
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

async function windowsSupervisor(root, signal) {
  if (compiled?.root === root && digest(botPath(compiled.dir, 'job.exe')) === compiled.hash) return compiled.exe;
  const system = process.env.SystemRoot;
  const compiler = join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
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
    await compile(compiler, ['/nologo', '/noconfig', '/platform:x64', '/out:' + exe, source], {
      cwd: dir, shell: false, windowsHide: true, timeout: 10000, signal, maxBuffer: 32768,
      env: {SystemRoot: system, TEMP: dir, TMP: dir},
    });
    compiled = {root, dir, exe, hash: digest(exe)};
    process.once('exit', () => {
      try { cleanup(); } catch { /* The supervisor can still be exiting with its parent. */ }
    });
    return exe;
  } catch (error) {
    cleanup();
    throw error;
  }
}

export async function processTree(root, {platform = process.platform, signal} = {}) {
  if (platform === 'win32' && process.platform === 'win32' && process.arch === 'x64') {
    try {
      const exe = await windowsSupervisor(root, signal);
      return {
        mode: 'windows_job_object',
        launch(file, args, options, expectedDigest) {
          const env = {...options.env, TK_JOB_PARENT: String(process.pid)};
          if (expectedDigest) env.TK_JOB_DIGEST = expectedDigest;
          return spawn(exe, [file, ...args], {...options, env,
            shell: false, windowsHide: true});
        },
        kill: child => child.kill('SIGKILL'),
      };
    } catch {
      return {mode: 'unavailable'};
    }
  }
  if (['linux', 'darwin', 'freebsd'].includes(platform)) {
    return {
      mode: 'posix_process_group',
      launch: (file, args, options) => spawn(file, args, {...options, detached: true, shell: false, windowsHide: true}),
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
  return new Promise((resolve, reject) => {
    const child = tree.launch(file, args, {cwd, env, stdio: 'pipe'}, digest);
    let failed = false, stdout = 0, stderr = 0;
    const interactive = maxStderrBytes > 32 * 1024 || maxStdoutBytes > 512 * 1024;
    let tail = Buffer.alloc(0);
    const stop = () => {
      if (failed) return;
      failed = true;
      tree.kill(child);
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
        try { onData?.(chunk.subarray(0, remaining)); } catch { stop(); }
      }
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.length;
      if (stderr > maxStderrBytes && !interactive) return stop();
      if (onStderr) tail = Buffer.concat([tail, chunk.subarray(-4096)]).subarray(-4096);
    });
    child.once('exit', () => {
      if (tree.mode === 'posix_process_group' && !failed) tree.kill(child);
    });
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      try { onStderr?.(tail); } catch { failed = true; }
      if (failed || !child.stdout.readableEnded || !child.stderr.readableEnded || code === null) {
        reject(new Error('本机进程已中止'));
      } else resolve(code);
    });
    child.stdin.end(input);
  });
}
