import {
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { promisify } from "node:util";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Connect, Plugin } from "vite";
import { store, workspaceId } from "./store.ts";
import { ApiError } from "./validation.ts";
const scrypt = promisify(scryptCallback);
const tokenHash = (s: string) => createHash("sha256").update(s).digest("hex");
export type User = { id: string; name: string; role: "admin" | "member" };
const users = new WeakMap<IncomingMessage, User>();
export const requestUser = (req: IncomingMessage) => users.get(req);
export async function encodePassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt}:${key.toString("hex")}`;
}
async function verifyPassword(password: string, encoded: string) {
  const [salt, key] = encoded.split(":");
  const actual = (await scrypt(password, salt, 64)) as Buffer;
  const expected = Buffer.from(key, "hex");
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}
const cookieName = "trade_kit_session";
const cookie = (value: string, age: number) =>
  `${cookieName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${process.env.QUOTE_SECURE_COOKIE === "1" ? "; Secure" : ""}`;
function readToken(req: IncomingMessage) {
  return (
    req.headers.cookie
      ?.split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1) || ""
  );
}
// Open access is the default: every request acts as one built-in administrator and no
// account is checked. QUOTE_OPEN_ACCESS=0 (any value except "1") restores accounts.
export const openAccess = () =>
  [undefined, "", "1"].includes(process.env.QUOTE_OPEN_ACCESS);
export const openUser: User = { id: "open-access", name: "Trade Kit", role: "admin" };
export const noLoginNeeded = "当前不需要登录，打开网址就能直接使用。";
export async function session(req: IncomingMessage) {
  if (openAccess()) return openUser;
  await store.migrate();
  const token = readToken(req);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const result = await store.pool.query(
    "SELECT m.id,m.name,m.role FROM sessions s JOIN members m ON m.id=s.member_id WHERE s.token_hash=$1 AND s.expires_at>now() AND m.workspace_id=$2",
    [tokenHash(token), workspaceId],
  );
  return (result.rows[0] as User) || null;
}
async function issue(res: ServerResponse, user: User) {
  const token = randomBytes(32).toString("hex");
  await store.pool.query(
    "INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')",
    [tokenHash(token), user.id],
  );
  res.setHeader("Set-Cookie", cookie(token, 7 * 86400));
  return user;
}
export function checkWrite(req: IncomingMessage) {
  if (req.headers.origin) {
    try {
      if (new URL(req.headers.origin).host !== req.headers.host)
        throw new Error();
    } catch {
      throw new ApiError(403, "请求来源无效");
    }
  }
  if (!req.headers["content-type"]?.startsWith("application/json"))
    throw new ApiError(415, "请使用 JSON 数据");
}
async function body(req: IncomingMessage) {
  checkWrite(req);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 8192) throw new ApiError(413, "请求超过8KiB");
    chunks.push(Buffer.from(chunk));
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error();
    return value;
  } catch {
    throw new ApiError(400, "JSON 格式错误");
  }
}
function credentials(b: any) {
  if (
    typeof b.name !== "string" ||
    !b.name.trim() ||
    b.name.length > 80 ||
    typeof b.password !== "string" ||
    b.password.length < 10 ||
    b.password.length > 200
  )
    throw new ApiError(400, "名称应为1到80字，密码应为10到200字");
  return { name: b.name.trim(), password: b.password };
}
const attempts = new Map<string, { count: number; until: number }>();
function limit(req: IncomingMessage) {
  const key = req.socket.remoteAddress || "local";
  const now = Date.now();
  for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
  const v = attempts.get(key) || { count: 0, until: now + 60000 };
  if (++v.count > 15) throw new ApiError(429, "请求过多，请一分钟后重试");
  attempts.set(key, v);
}
export function authMiddleware(): Connect.NextHandleFunction {
  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (!url.pathname.startsWith("/api/")) return next();
    const reply = (status: number, value: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(value));
    };
    try {
      await store.migrate();
      if (req.method === "GET" && /^\/api\/share\/[a-f0-9]{48}$/.test(url.pathname)) {
        return next();
      }
      const user = await session(req);
      if (user) users.set(req, user);
      if (openAccess()) {
        if (url.pathname === "/api/session" && req.method === "GET")
          return reply(200, { configured: true, user, openAccess: true });
        // Account endpoints create neither accounts nor sessions.
        if (["/api/setup", "/api/login", "/api/logout", "/api/members"].includes(url.pathname)) {
          if (req.method !== "GET") checkWrite(req);
          throw new ApiError(409, noLoginNeeded);
        }
        return next();
      }
      if (url.pathname === "/api/session" && req.method === "GET") {
        const r = await store.pool.query(
          "SELECT EXISTS(SELECT 1 FROM members WHERE workspace_id=$1) AS configured",
          [workspaceId],
        );
        return reply(200, { configured: r.rows[0].configured, user });
      }
      if (
        ["/api/setup", "/api/login"].includes(url.pathname) &&
        req.method === "POST"
      ) {
        limit(req);
        const b = await body(req);
        if (Object.keys(b).some((k) => !["name", "password"].includes(k)))
          throw new ApiError(400, "账号字段无效");
        const input = credentials(b);
        if (url.pathname === "/api/setup") {
          let setupHost = "";
          try {
            setupHost = new URL("http://" + req.headers.host).hostname;
          } catch {}
          if (!["localhost", "127.0.0.1", "[::1]"].includes(setupHost))
            throw new ApiError(403, "首次配置需要本机 Host");
          if (
            !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
              req.socket.remoteAddress || "",
            )
          )
            throw new ApiError(403, "首次配置只允许本机访问");
          const created = await store.transaction(async (c) => {
            await c.query("SELECT pg_advisory_xact_lock(74319322)");
            const r = await c.query(
              "SELECT 1 FROM members WHERE workspace_id=$1 LIMIT 1",
              [workspaceId],
            );
            if (r.rowCount) throw new ApiError(409, "管理员已配置，请登录");
            const u: User = {
              id: randomUUID(),
              name: input.name,
              role: "admin",
            };
            await c.query(
              "INSERT INTO members(id,workspace_id,name,role,password_hash) VALUES($1,$2,$3,$4,$5)",
              [
                u.id,
                workspaceId,
                u.name,
                u.role,
                await encodePassword(input.password),
              ],
            );
            return u;
          });
          return reply(200, { user: await issue(res, created) });
        }
        const r = await store.pool.query(
          "SELECT id,name,role,password_hash FROM members WHERE workspace_id=$1 AND name=$2",
          [workspaceId, input.name],
        );
        const row = r.rows[0];
        if (!row) {
          await encodePassword(input.password);
          throw new ApiError(401, "名称或密码错误");
        }
        if (!(await verifyPassword(input.password, row.password_hash)))
          throw new ApiError(401, "名称或密码错误");
        const u: User = { id: row.id, name: row.name, role: row.role };
        return reply(200, { user: await issue(res, u) });
      }
      if (!user) throw new ApiError(401, "请先登录");
      if (url.pathname === "/api/logout" && req.method === "POST") {
        await body(req);
        await store.pool.query("DELETE FROM sessions WHERE token_hash=$1", [
          tokenHash(readToken(req)),
        ]);
        res.setHeader("Set-Cookie", cookie("", 0));
        return reply(200, { ok: true });
      }
      if (url.pathname === "/api/members") {
        if (user.role !== "admin")
          throw new ApiError(403, "只有管理员可以维护成员");
        if (req.method === "GET") {
          const r = await store.pool.query(
            'SELECT id,name,role,created_at AS "createdAt" FROM members WHERE workspace_id=$1 ORDER BY created_at',
            [workspaceId],
          );
          return reply(200, { members: r.rows });
        }
        if (req.method === "POST") {
          const b = await body(req);
          if (
            Object.keys(b).some(
              (k) => !["name", "password", "role"].includes(k),
            )
          )
            throw new ApiError(400, "成员字段无效");
          const input = credentials(b);
          if (!["admin", "member"].includes(b.role))
            throw new ApiError(400, "角色无效");
          const u: User = { id: randomUUID(), name: input.name, role: b.role };
          try {
            await store.pool.query(
              "INSERT INTO members(id,workspace_id,name,role,password_hash) VALUES($1,$2,$3,$4,$5)",
              [
                u.id,
                workspaceId,
                u.name,
                u.role,
                await encodePassword(input.password),
              ],
            );
          } catch (e) {
            if ((e as { code?: string }).code === "23505")
              throw new ApiError(409, "成员名称已存在");
            throw e;
          }
          return reply(200, { user: u });
        }
        throw new ApiError(405, "不支持的请求");
      }
      next();
    } catch (e) {
      reply(e instanceof ApiError ? e.status : 503, {
        error: e instanceof ApiError ? e.message : "数据库不可用，请检查服务",
      });
    }
  };
  return middleware;
}
export function authApi(): Plugin {
  return {
    name: "auth-api",
    configureServer(s) {
      s.middlewares.use(authMiddleware());
    },
    configurePreviewServer(s) {
      s.middlewares.use(authMiddleware());
    },
  };
}
