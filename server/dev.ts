import { spawn } from "node:child_process";
const args = process.argv.slice(2);
const preview = args[0] === "--preview";
const production = args[0] === "--production";
if (preview || production) args.shift();
// Vite reloads API modules, but standalone workers must reload their imports too.
// Keep production processes stable; development workers restart on source changes.
const workerArgs = (file: string) => [
  ...(!preview && !production ? ["--watch", "--watch-preserve-output"] : []),
  "--experimental-strip-types", file,
];
const worker = spawn(
  process.execPath,
  workerArgs("server/worker.ts"),
  { stdio: "inherit" },
);
const translationWorker = spawn(process.execPath, workerArgs("server/translation-worker.ts"), { stdio: "inherit" });
const vite = spawn(
  process.execPath,
  production
    ? ["--experimental-strip-types", "server/api.ts"]
    : [
        "node_modules/vite/bin/vite.js",
        ...(preview ? ["preview"] : []),
        "--host",
        "127.0.0.1",
        ...args,
      ],
  { stdio: "inherit" },
);
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  worker.kill("SIGTERM");
  translationWorker.kill("SIGTERM");
  vite.kill("SIGTERM");
};
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, stop);
worker.on("exit", (code) => {
  if (!stopping)
    process.stderr.write(`PDF Worker exited (${code}); stopping dev server.\n`);
  stop();
});
vite.on("exit", stop);
translationWorker.on("exit", stop);
