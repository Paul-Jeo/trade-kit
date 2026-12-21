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
import type {Connect} from "vite";
import { store, workspaceId } from "./store.ts";
import { ApiError } from "./api-error.ts";
import { checkOrigin, checkWrite, isLoopback, perMinute, requestUrl } from "./http/guards.ts";

export { checkOrigin, checkWrite, perMinute };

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
export const standaloneMode = () =>
  process.env.VELA_STANDALONE === "1" || process.env.QUOTE_STANDALONE === "1";
export const openAccess = () =>
  !standaloneMode() && [undefined, "", "1"].includes(process.env.QUOTE_OPEN_ACCESS);
export const openUser: User = { id: "open-access", name: "Vela", role: "admin" };
export const noLoginNeeded = "当前不需要登录，打开网址就能直接使用。";
export async function session(req: IncomingMessage) {
  if (openAccess()) return openUser;
  await store.migrate();
  const token = readToken(req);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const result = await store.pool.query(
    "SELECT m.id,m.name,m.role FROM sessions s JOIN members m ON m.id=s.member_id WHERE s.token_hash=$1 AND s.expires_at>now() AND m.workspace_id=$2 AND NOT m.disabled",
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
      }
      const user = await session(req) ?? (standaloneMode() ? await standaloneSession(req, res) : null);
      if (user) users.set(req, user);
      if (openAccess()) {
        if (url.pathname === "/api/session" && req.method === "GET")
          return reply(200, { configured: true, user, openAccess: true, workspaceId });
        // Account endpoints create neither accounts nor sessions.
        if (
          ["/api/setup", "/api/login", "/api/logout"].includes(url.pathname) ||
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
        if (user) return reply(200, { configured: true, user, workspaceId });
        const r = await store.pool.query(
          "SELECT EXISTS(SELECT 1 FROM members WHERE workspace_id=$1 AND NOT disabled) AS configured",
          [workspaceId],
        );
        return reply(200, { configured: r.rows[0].configured, user });
      }
      if (
        ["/api/setup", "/api/login"].includes(url.pathname) &&
        req.method === "POST"
      ) {
        limit(loginRateKey(req));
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
          if (!isLoopback(req))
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
          "SELECT id,name,role,password_hash,disabled FROM members WHERE workspace_id=$1 AND name=$2",
          [workspaceId, input.name],
        );
        const row = r.rows[0];
        if (!row || row.disabled) {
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
            `SELECT m.id,m.name,m.role,m.created_at AS "createdAt",
              (${businessData}) AS "hasBusinessData"
             FROM members m
             WHERE m.workspace_id=$1 AND NOT m.disabled
             ORDER BY m.created_at`,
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
          const targetRow = await c.query<{ id: string; name: string; role: "admin" | "member"; disabled: boolean }>(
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
            "UPDATE members SET disabled=true, name=$3, password_hash=$4 WHERE workspace_id=$1 AND id=$2",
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
