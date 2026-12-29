import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function startIsolatedServer() {
  const tmp = await mkdtemp(join(tmpdir(), "trade-kit-members-"));
  const bin = process.env.QUOTE_PG_BIN || [
    "/opt/homebrew/opt/postgresql@17/bin", "/usr/local/opt/postgresql@17/bin", "C:/Program Files/PostgreSQL/17/bin",
  ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
  const cluster = join(tmp, "cluster");
  const control = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  const socket = createServer();
  await new Promise<void>((ok) => socket.listen(0, "127.0.0.1", ok));
  const addr = socket.address();
  assert.ok(addr && typeof addr !== "string");
  const port = addr.port;
  await new Promise<void>((ok) => socket.close(() => ok()));
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "member_test", "--locale=C", "--encoding=UTF8", "-A", "trust"], {
    stdio: "ignore",
  });
  control("-l", join(tmp, "postgres.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
  process.env.QUOTE_WORKSPACE_ID = "local";
  process.env.DATABASE_URL = `postgresql://member_test@127.0.0.1:${port}/postgres`;
  const { store } = await import("./store.ts");
  await store.migrate();
  const { authMiddleware } = await import("./auth.ts");
  const auth = authMiddleware();
  const server = createServer((req, res) => auth(req, res, () => res.writeHead(404).end()));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base,
    store,
    close: async () => {
      await new Promise<void>((ok) => server.close(() => ok()));
      await store.close();
      try {
        control("-m", "fast", "-w", "stop");
      } catch {}
      await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
