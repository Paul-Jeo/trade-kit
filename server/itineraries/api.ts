import { ApiError } from "../api-error.ts";
import { defineApi, jsonReply, readJson } from "../api-plugin.ts";
import { checkWrite, requestUser } from "../auth.ts";
import {
  createItinerary,
  createMeetingMinute,
  deleteItinerary,
  deleteMeetingMinute,
  findItineraryConflicts,
  getItinerary,
  getMeetingMinute,
  listCustomerItinerariesAndMinutes,
  listItineraries,
  listMeetingMinutes,
  syncMeetingMinuteToCrm,
  toggleMeetingActionItem,
  updateItinerary,
  updateMeetingMinute,
} from "./store.ts";
import {
  parseActionItemToggle,
  parseConflictQuery,
  parseItineraryFilter,
  parseMinuteFilter,
  parseUuid,
} from "./validation.ts";

export const itinerariesApi = defineApi("itineraries-api", () => async (req, res, next) => {
  const { pathname, searchParams } = new URL(req.url || "/", "http://localhost");
  const isItineraryPath = /^\/api\/itineraries(?:\/|$)/.test(pathname);
  const isMinutePath = /^\/api\/meeting-minutes(?:\/|$)/.test(pathname);
  if (!isItineraryPath && !isMinutePath) return next();

  const reply = jsonReply(res);
  const user = requestUser(req);
  if (!user) return reply(401, { error: "请先登录" });

  try {
    if (isItineraryPath) {
      if (pathname === "/api/itineraries") {
        if (req.method === "GET") {
          return reply(200, await listItineraries(parseItineraryFilter(searchParams)));
        }
        if (req.method === "POST") {
          checkWrite(req);
          const body = await readJson(req, 128 * 1024, "行程内容超过大小限制");
          return reply(201, await createItinerary(user, body));
        }
        return reply(405, { error: "不支持的请求" });
      }

      if (pathname === "/api/itineraries/conflicts") {
        if (req.method === "GET") {
          return reply(200, await findItineraryConflicts(parseConflictQuery(searchParams)));
        }
        return reply(405, { error: "不支持的请求" });
      }

      const customerMatch = pathname.match(/^\/api\/itineraries\/customer\/([^/]+)$/);
      if (customerMatch) {
        if (req.method === "GET") {
          const customerId = decodeURIComponent(customerMatch[1]);
          return reply(200, await listCustomerItinerariesAndMinutes(customerId));
        }
        return reply(405, { error: "不支持的请求" });
      }

      const itemMatch = pathname.match(/^\/api\/itineraries\/([^/]+)$/);
      if (itemMatch) {
        const id = parseUuid(decodeURIComponent(itemMatch[1]), "行程编号");
        if (req.method === "GET") {
          return reply(200, await getItinerary(id));
        }
        if (req.method === "PATCH") {
          checkWrite(req);
          const body = await readJson(req, 128 * 1024, "行程内容超过大小限制");
          return reply(200, await updateItinerary(id, body));
        }
        if (req.method === "DELETE") {
          checkWrite(req);
          return reply(200, await deleteItinerary(id));
        }
        return reply(405, { error: "不支持的请求" });
      }
      return next();
    }

    if (pathname === "/api/meeting-minutes") {
      if (req.method === "GET") {
        return reply(200, await listMeetingMinutes(parseMinuteFilter(searchParams)));
      }
      if (req.method === "POST") {
        checkWrite(req);
        const body = await readJson(req, 256 * 1024, "会议纪要超过大小限制");
        return reply(201, await createMeetingMinute(user, body));
      }
      return reply(405, { error: "不支持的请求" });
    }

    const actionToggleMatch = pathname.match(/^\/api\/meeting-minutes\/([^/]+)\/action-items\/([^/]+)$/);
    if (actionToggleMatch) {
      if (req.method !== "PATCH") return reply(405, { error: "不支持的请求" });
      checkWrite(req);
      const minuteId = parseUuid(decodeURIComponent(actionToggleMatch[1]), "纪要编号");
      const itemId = decodeURIComponent(actionToggleMatch[2]);
      const body = await readJson(req, 4096, "请求过大", { empty: true });
      const { done } = parseActionItemToggle(body);
      return reply(200, await toggleMeetingActionItem(minuteId, itemId, done));
    }

    const syncMatch = pathname.match(/^\/api\/meeting-minutes\/([^/]+)\/sync-crm$/);
    if (syncMatch) {
      if (req.method !== "POST") return reply(405, { error: "不支持的请求" });
      checkWrite(req);
      const minuteId = parseUuid(decodeURIComponent(syncMatch[1]), "纪要编号");
      return reply(200, await syncMeetingMinuteToCrm(user, minuteId));
    }

    const minuteMatch = pathname.match(/^\/api\/meeting-minutes\/([^/]+)$/);
    if (minuteMatch) {
      const id = parseUuid(decodeURIComponent(minuteMatch[1]), "纪要编号");
      if (req.method === "GET") {
        return reply(200, await getMeetingMinute(id));
      }
      if (req.method === "PATCH") {
        checkWrite(req);
        const body = await readJson(req, 256 * 1024, "会议纪要超过大小限制");
        return reply(200, await updateMeetingMinute(id, body));
      }
      if (req.method === "DELETE") {
        checkWrite(req);
        return reply(200, await deleteMeetingMinute(id));
      }
      return reply(405, { error: "不支持的请求" });
    }
    return next();
  } catch (error) {
    if (error instanceof ApiError) return reply(error.status, { error: error.message });
    if (error instanceof URIError) return reply(400, { error: "请求路径无效" });
    return reply(503, { error: "行程与会议纪要服务暂时不可用，请稍后重试" });
  }
});
