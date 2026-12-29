import {defineApi, jsonReply, readJson} from './api-plugin.ts';
import {
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { promisify } from "node:util";
import { isIP } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PoolClient } from "pg";
import type {Connect} from "vite";
import { accountNameError, isValidPhone, normalizePhone, passwordError, PHONE_HINT } from "../src/account-rules.ts";
import { store, workspaceId } from "./store.ts";
import { ApiError } from "./api-error.ts";
import { checkOrigin, checkWrite, isLoopback, perMinute, requestUrl } from "./http/guards.ts";

export { checkOrigin, checkWrite, perMinute };

const scrypt = promisify(scryptCallback);
const tokenHash = (s: string) => createHash("sha256").update(s).digest("hex");
export type User = { id: string; name: string; phone?: string | null; role: "admin" | "member" };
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
export const standaloneMode = () =>
  process.env.VELA_STANDALONE === "1" || process.env.QUOTE_STANDALONE === "1";
export const openAccess = () =>
  !standaloneMode() && [undefined, "", "1"].includes(process.env.QUOTE_OPEN_ACCESS);
export const openUser: User = { id: "open-access", name: "Vela", role: "admin" };
export const noLoginNeeded = "当前不需要登录，打开网址就能直接使用。";
function memberUser(row: { id: string; name: string; role: "admin" | "member"; phone?: string | null }): User {
  return row.phone ? { id: row.id, name: row.name, phone: row.phone, role: row.role }
    : { id: row.id, name: row.name, role: row.role };
}
export async function session(req: IncomingMessage) {
  if (openAccess()) return openUser;
  await store.migrate();
  const token = readToken(req);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const result = await store.pool.query(
    "SELECT m.id,m.name,m.role,m.phone FROM sessions s JOIN members m ON m.id=s.member_id WHERE s.token_hash=$1 AND s.expires_at>now() AND m.workspace_id=$2 AND NOT m.disabled",
    [tokenHash(token), workspaceId],
  );
  return result.rows[0] ? memberUser(result.rows[0]) : null;
}
async function createSession(user: User, db: PoolClient | typeof store.pool = store.pool) {
  const token = randomBytes(32).toString("hex");
  await db.query(
    "INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')",
    [tokenHash(token), user.id],
  );
  return token;
}
async function standaloneSession(req: IncomingMessage, res: ServerResponse) {
  const token = randomBytes(32).toString("hex");
  const user = await store.transaction(async c => {
    await c.query("SELECT pg_advisory_xact_lock(74319322)");
    const { rows } = await c.query<User>(
      `SELECT id,name,role FROM members WHERE workspace_id=$1 AND role='admin' AND NOT disabled
       ORDER BY created_at,id LIMIT 1 FOR SHARE`, [workspaceId]);
    let admin = rows[0];
    if (!admin) {
      const id = randomUUID();
      const password = await encodePassword(randomBytes(32).toString("hex"));
      const created = await c.query<User>(
        `INSERT INTO members(id,workspace_id,name,role,password_hash)
         VALUES($1,$2,CASE WHEN EXISTS(SELECT 1 FROM members WHERE workspace_id=$2 AND name='本机用户')
           THEN '本机用户-' || $1::uuid::text ELSE '本机用户' END,'admin',$3) RETURNING id,name,role`,
        [id, workspaceId, password]);
      admin = created.rows[0];
    }
    await c.query("INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')", [tokenHash(token), admin.id]);
    return admin;
  });
  res.setHeader("Set-Cookie", cookie(token, 7 * 86400));
  const other = req.headers.cookie?.split(";").filter(v => !v.trim().startsWith(cookieName + "=")) ?? [];
  req.headers.cookie = [cookieName + "=" + token, ...other].join(";");
  return user;
}

const businessData = `
  EXISTS(SELECT 1 FROM wa_accounts a WHERE a.workspace_id=m.workspace_id AND a.member_id=m.id)
  OR EXISTS(SELECT 1 FROM chat_ai_suggestions s WHERE s.workspace_id=m.workspace_id AND s.member_id=m.id)
  OR EXISTS(SELECT 1 FROM crm_extraction_jobs j WHERE j.workspace_id=m.workspace_id AND (j.owner_member_id=m.id OR j.actor_id=m.id::text))
  OR EXISTS(SELECT 1 FROM bot_runs r WHERE r.workspace_id=m.workspace_id AND r.owner_member_id=m.id)
  OR EXISTS(SELECT 1 FROM bot_decisions d WHERE d.workspace_id=m.workspace_id AND d.owner_member_id=m.id)
  OR EXISTS(SELECT 1 FROM bot_task_runs t WHERE t.workspace_id=m.workspace_id AND t.owner_member_id=m.id)
  OR EXISTS(SELECT 1 FROM bot_profiles b WHERE b.workspace_id=m.workspace_id AND b.owner_member_id=m.id)
  OR EXISTS(SELECT 1 FROM bot_chats h WHERE h.workspace_id=m.workspace_id AND h.owner_member_id=m.id)
  OR EXISTS(SELECT 1 FROM bot_chat_messages x WHERE x.workspace_id=m.workspace_id AND x.owner_member_id=m.id)
  OR EXISTS(SELECT 1 FROM bot_automations a WHERE a.workspace_id=m.workspace_id AND a.owner_member_id=m.id)`;

async function body(req: IncomingMessage) {
  checkWrite(req);
  const value = await readJson(req, 8192, "请求超过8KiB");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "JSON 格式错误");
  return value;
}
// A new member can read the team's shared workspace. Keep existing deployments private.
const registrationEnabled = () => process.env.QUOTE_ALLOW_REGISTRATION === "1" && !standaloneMode() && !openAccess();

function credentials(name: unknown, password: unknown, login = false) {
  if (typeof name !== "string" || typeof password !== "string") throw new ApiError(400, "请填写账号和密码");
  const error = accountNameError(name, login) || passwordError(password);
  if (error) throw new ApiError(400, error);
  return { name: name.trim(), password };
}

async function createAccount(res: ServerResponse, b: Record<string, unknown>, mode: "setup" | "register" | "managed") {
  const allowed = mode === "managed" ? ["name", "phone", "password", "role"] : ["name", "phone", "password"];
  if (Object.keys(b).some(k => !allowed.includes(k))) throw new ApiError(400, "账号信息无效");
  const role = mode === "managed" ? b.role : mode === "setup" ? "admin" : "member";
  if (role !== "admin" && role !== "member") throw new ApiError(400, "角色无效");
  const { name, password } = credentials(b.name, b.password);
  // Pre-distribution clients omit phone on loopback setup and administrator-created accounts.
  const legacy = mode !== "register" && !registrationEnabled() && b.phone === undefined;
  if (!legacy && (typeof b.phone !== "string" || !isValidPhone(b.phone)))
    throw new ApiError(400, `请填写有效的手机号，${PHONE_HINT}`);
  const phone = typeof b.phone === "string" ? normalizePhone(b.phone) : null;
  const user: User = memberUser({ id: randomUUID(), name, phone, role });
  const encoded = await encodePassword(password);
  const conflict = () => new ApiError(409, "手机号或成员名称已被使用，请登录或换一个再试。");
  try {
    const token = await store.transaction(async c => {
      await c.query("SELECT pg_advisory_xact_lock(74319322)");
      if (mode === "setup") {
        const existing = await c.query("SELECT 1 FROM members WHERE workspace_id=$1 LIMIT 1", [workspaceId]);
        if (existing.rowCount) throw new ApiError(409, "管理员已配置，请登录");
      } else if (mode === "register") {
        const admin = await c.query(
          "SELECT 1 FROM members WHERE workspace_id=$1 AND role='admin' AND NOT disabled LIMIT 1", [workspaceId],
        );
        if (!admin.rowCount) throw new ApiError(409, "请先在安装工作台的电脑上设置管理员。");
      }
      // Keep either identifier usable, including legacy names that happen to be phone numbers.
      const collision = await c.query(
        `SELECT 1 FROM members WHERE workspace_id=$1 AND NOT disabled
         AND (phone=$2 OR regexp_replace(name, '[[:space:]-]+', '', 'g')=$3) LIMIT 1`,
        [workspaceId, normalizePhone(name), phone],
      );
      if (collision.rowCount) throw conflict();
      await c.query(
        "INSERT INTO members(id,workspace_id,name,phone,role,password_hash) VALUES($1,$2,$3,$4,$5,$6)",
        [user.id, workspaceId, name, phone, role, encoded],
      );
      return mode === "managed" ? null : createSession(user, c);
    });
    if (token) res.setHeader("Set-Cookie", cookie(token, 7 * 86400));
    return { user };
  } catch (error) {
    if ((error as {code?: string}).code === "23505") throw conflict();
    throw error;
  }
}
const limit = perMinute(15, "请求过多，请一分钟后重试");

export function loginRateKey(req: IncomingMessage) {
  const remote = req.socket.remoteAddress || "local";
  const ip = req.headers["x-real-ip"];
  if (process.env.QUOTE_TRUST_PROXY === "1" && isLoopback(req) &&
      typeof ip === "string" && ip.length <= 64 && !ip.includes("%") && isIP(ip)) return ip;
  return remote;
}

export function authMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const reply = jsonReply(res);
    try {
      const url = requestUrl(req);
      if (!url.pathname.startsWith("/api/")) return next();
      // Let chat reject open access even when the database is unavailable.
      if (openAccess() && /^\/api\/chat(?:\/|$)/.test(url.pathname)) return next();
      await store.migrate();
      if (req.method === "GET" && /^\/api\/share\/[a-f0-9]{48}$/.test(url.pathname)) {
        return next();
      }
      if (standaloneMode()) {
        if (!isLoopback(req) || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? "") ||
            req.headers.forwarded || req.headers["x-forwarded-for"] || req.headers["x-real-ip"])
          throw new ApiError(403, "单机模式只允许本机访问");
        checkOrigin(req, "单机模式只允许本机访问");
        if (url.pathname === "/api/register") throw new ApiError(409, "单机模式无需注册。");
      }
      const user = await session(req) ?? (standaloneMode() ? await standaloneSession(req, res) : null);
      if (user) users.set(req, user);
      if (openAccess()) {
        if (url.pathname === "/api/session" && req.method === "GET")
          return reply(200, { configured: true, user, openAccess: true, workspaceId });
        // Account endpoints create neither accounts nor sessions.
        if (
          ["/api/setup", "/api/login", "/api/register", "/api/logout"].includes(url.pathname) ||
          url.pathname === "/api/members" ||
          url.pathname.startsWith("/api/members/")
        ) {
          if (req.method !== "GET") checkWrite(req);
          throw new ApiError(409, noLoginNeeded);
        }
        return next();
      }
      if (url.pathname === "/api/session" && req.method === "GET") {
        if (standaloneMode()) return reply(200, { configured: true, user, openAccess: false, standalone: true, workspaceId });
        const options = registrationEnabled() ? { allowRegistration: true } : {};
        if (user) return reply(200, { configured: true, user, workspaceId, ...options });
        const r = await store.pool.query(
          "SELECT EXISTS(SELECT 1 FROM members WHERE workspace_id=$1 AND NOT disabled) AS configured",
          [workspaceId],
        );
        return reply(200, { configured: r.rows[0].configured, user, ...options });
      }
      if (
        ["/api/setup", "/api/login", "/api/register"].includes(url.pathname) &&
        req.method === "POST"
      ) {
        limit(loginRateKey(req));
        const b = await body(req);
        if (url.pathname === "/api/setup") {
          let setupHost = "";
          try {
            setupHost = new URL("http://" + req.headers.host).hostname;
          } catch {}
          if (!["localhost", "127.0.0.1", "[::1]"].includes(setupHost))
            throw new ApiError(403, "首次配置需要本机 Host");
          if (!isLoopback(req))
            throw new ApiError(403, "首次配置只允许本机访问");
        }
        if (url.pathname !== "/api/login") {
          if (url.pathname === "/api/register" && !registrationEnabled())
            throw new ApiError(403, "此工作台暂未开放注册，请联系管理员。");
          return reply(200, await createAccount(res, b, url.pathname === "/api/setup" ? "setup" : "register"));
        }
        const keys = Object.keys(b).filter(key => key !== "password");
        if (keys.length !== 1 || !["identifier", "name", "phone"].includes(keys[0]))
          throw new ApiError(400, "请填写手机号或成员名称");
        const input = credentials(b[keys[0]], b.password, true);
        const r = await store.pool.query(
          `SELECT id,name,phone,role,password_hash,disabled FROM members
           WHERE workspace_id=$1 AND (name=$2 OR phone=$3)
           ORDER BY (name=$2) DESC LIMIT 1`,
          [workspaceId, input.name, normalizePhone(input.name)],
        );
        const row = r.rows[0];
        if (!row || row.disabled) {
          await encodePassword(input.password);
          throw new ApiError(401, "手机号、成员名称或密码不正确，请重试。");
        }
        if (!(await verifyPassword(input.password, row.password_hash)))
          throw new ApiError(401, "手机号、成员名称或密码不正确，请重试。");
        const u: User = memberUser({ id: row.id, name: row.name, phone: row.phone, role: row.role });
        res.setHeader("Set-Cookie", cookie(await createSession(u), 7 * 86400));
        return reply(200, { user: u });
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
            `SELECT m.id,m.name,m.phone,m.role,m.created_at AS "createdAt",
              (${businessData}) AS "hasBusinessData"
             FROM members m
             WHERE m.workspace_id=$1 AND NOT m.disabled
             ORDER BY m.created_at`,
            [workspaceId],
          );
          return reply(200, { members: r.rows });
        }
        if (req.method === "POST") {
          return reply(200, await createAccount(res, await body(req), "managed"));
        }
        throw new ApiError(405, "不支持的请求");
      }
      const memberMatch = url.pathname.match(/^\/api\/members\/([^/]+)$/);
      if (memberMatch) {
        if (req.method !== "DELETE") throw new ApiError(405, "不支持的请求");
        checkWrite(req);
        if (user.role !== "admin")
          throw new ApiError(403, "只有管理员可以维护成员");
        const targetId = memberMatch[1];
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId))
          throw new ApiError(404, "找不到该成员");
        if (targetId.toLowerCase() === user.id.toLowerCase())
          throw new ApiError(400, "不能删除当前正在使用的账号");
        const outcome = await store.transaction(async (c) => {
          await c.query("SELECT pg_advisory_xact_lock(74319323)");
          const actorRow = await c.query<{ role: "admin" | "member"; disabled: boolean }>(
            "SELECT role,disabled FROM members WHERE workspace_id=$1 AND id=$2 FOR SHARE",
            [workspaceId, user.id],
          );
          if (!actorRow.rows[0] || actorRow.rows[0].disabled || actorRow.rows[0].role !== "admin") {
            throw new ApiError(403, "当前账号已无管理员权限");
          }
          const targetRow = await c.query<{ id: string; name: string; phone?: string | null; role: "admin" | "member"; disabled: boolean }>(
            "SELECT id,name,role,disabled FROM members WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
            [workspaceId, targetId],
          );
          const target = targetRow.rows[0];
          if (!target || target.disabled) throw new ApiError(404, "找不到该成员");
          if (target.role === "admin") {
            const admins = await c.query(
              "SELECT id FROM members WHERE workspace_id=$1 AND role='admin' AND NOT disabled ORDER BY id FOR UPDATE",
              [workspaceId],
            );
            if ((admins.rowCount ?? 0) <= 1) throw new ApiError(409, "至少需要保留一位管理员");
          }
          await c.query("DELETE FROM sessions WHERE member_id=$1", [target.id]);
          const biz = await c.query<{ has: boolean }>(
            `SELECT (${businessData}) AS has FROM members m WHERE m.workspace_id=$1 AND m.id=$2`,
            [workspaceId, target.id],
          );
          if (!biz.rows[0]?.has) {
            await c.query("DELETE FROM bot_policies WHERE workspace_id=$1 AND owner_member_id=$2", [workspaceId, target.id]);
            await c.query("DELETE FROM members WHERE workspace_id=$1 AND id=$2", [workspaceId, target.id]);
            return { ok: true, mode: "deleted" as const, transferredAccounts: 0 };
          }
          const transferred = await c.query(
            "UPDATE wa_accounts SET status='disabled', member_id=$3, takeover_mode='off', takeover_bot_id=NULL, takeover_policy='{}', takeover_version=takeover_version+1, acl_epoch=acl_epoch+1, updated_at=now() WHERE workspace_id=$1 AND member_id=$2",
            [workspaceId, target.id, user.id],
          );
          await c.query(
            "UPDATE bot_policies SET enabled=false, next_due_at=NULL, allowed_devices='[]'::jsonb, updated_at=now() WHERE workspace_id=$1 AND owner_member_id=$2",
            [workspaceId, target.id],
          );
          await c.query(
            "UPDATE bot_profiles SET paused=true, scope_version=scope_version+1, profile_version=profile_version+1, updated_at=now() WHERE workspace_id=$1 AND owner_member_id=$2",
            [workspaceId, target.id],
          );
          await c.query(
            "UPDATE bot_automations SET enabled=false, updated_at=now() WHERE workspace_id=$1 AND owner_member_id=$2",
            [workspaceId, target.id],
          );
          const key = [workspaceId, target.id];
          await c.query("UPDATE bot_task_state SET armed_version=NULL,next_due_at=NULL WHERE workspace_id=$1 AND owner_member_id=$2", key);
          await c.query(`UPDATE bot_task_runs SET state='cancelled',lease_hash=NULL,lease_until=NULL,finished_at=now()
            WHERE workspace_id=$1 AND owner_member_id=$2 AND state IN ('waiting_device','retry_wait','leased')`, key);
          await c.query(`UPDATE bot_decisions SET state='cancelled',version=version+1,decided_at=now()
            WHERE workspace_id=$1 AND owner_member_id=$2 AND state='pending'`, key);
          const disabledName = `${target.name}#disabled-${target.id.slice(0, 6)}`;
          const scrambled = await encodePassword(randomBytes(32).toString("hex"));
          await c.query(
            "UPDATE members SET disabled=true, name=$3, phone=NULL, password_hash=$4 WHERE workspace_id=$1 AND id=$2",
            [workspaceId, target.id, disabledName, scrambled],
          );
          return { ok: true, mode: "deactivated" as const, transferredAccounts: transferred.rowCount ?? 0 };
        });
        return reply(200, outcome);
      }
      next();
    } catch (e) {
      reply(e instanceof ApiError ? e.status : 503, {
        error: e instanceof ApiError ? e.message : "数据库不可用，请检查服务",
      });
    }
  };
}

export const authApi = defineApi('auth-api', authMiddleware);
