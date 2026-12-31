import {randomUUID} from "node:crypto";
import {
  CARD_APPROVAL_NOT_CONNECTED_NOTICE,
  OPENWS_MISSING_CHATID_NOTICE,
  UNBOUND_USER_NOTICE,
  composeMarkdownWithTitle,
  parseBindCommand,
  redactInternalImGroupText,
  type InternalImMemberBinding,
  type InternalImProvider,
  type InternalImRuntimeStatus,
} from "../../src/internal-im-domain.ts";
import {IdempotencyGuard} from "./idempotency.ts";
import type {InternalImOutboundMessage, InternalImSendResult} from "./webhooks.ts";

export interface InternalChannelAdapter {
  readonly id: string;
  readonly provider: InternalImProvider;
  start(): void;
  stop(): void;
  getStatus(): InternalImRuntimeStatus;
  send(message: InternalImOutboundMessage, options?: {chatId?: string}): Promise<InternalImSendResult>;
}

export interface WeComOpenWsQueryInput {
  binding: InternalImMemberBinding;
  text: string;
  isGroup: boolean;
  chatId: string;
}

export interface WeComOpenWsCardActionInput {
  binding: InternalImMemberBinding;
  eventKey: string;
  actionKey: string;
  taskId: string;
  rawBody: Record<string, unknown>;
}

export interface WeComOpenWsCardActionResult {
  title: string;
  statusText: string;
  desc?: string;
}

export interface WeComOpenWsClientOptions {
  id: string;
  botId: string;
  secret: string;
  targetChatId?: string;
  endpointUrl?: string;
  pingIntervalMs?: number;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  sendAckTimeoutMs?: number;
  idempotencyGuard?: IdempotencyGuard;
  forbiddenRefsProvider?: () => Promise<string[]>;
  onVerifyBindCode?: (code: string, externalUserId: string) => Promise<{ok: boolean; message: string}>;
  onLookupBinding?: (externalUserId: string) => Promise<InternalImMemberBinding | null>;
  onGroupQuery?: (input: WeComOpenWsQueryInput) => Promise<string>;
  onCardAction?: (input: WeComOpenWsCardActionInput) => Promise<WeComOpenWsCardActionResult>;
  onStatusChange?: (status: InternalImRuntimeStatus) => void;
}

interface OpenWsFrame {
  cmd?: string;
  headers?: {req_id?: string};
  body?: Record<string, unknown>;
  errcode?: number;
  errmsg?: string;
}

interface PendingSendAck {
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: InternalImSendResult) => void;
}

const DEFAULT_WECOM_OPENWS_ENDPOINT = "wss://openws.work.weixin.qq.com";

export class WeComOpenWsClient implements InternalChannelAdapter {
  readonly id: string;
  readonly provider: InternalImProvider = "wecom";

  private readonly botId: string;
  private readonly secret: string;
  private readonly targetChatId: string;
  private readonly endpointUrl: string;
  private readonly pingIntervalMs: number;
  private readonly baseReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly sendAckTimeoutMs: number;
  private readonly idempotency: IdempotencyGuard;
  private readonly options: WeComOpenWsClientOptions;

  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private stopped = true;
  private status: InternalImRuntimeStatus = "disconnected";
  private subscribeReqId = "";
  private lastError = "";
  private readonly pendingSends = new Map<string, PendingSendAck>();

  constructor(options: WeComOpenWsClientOptions) {
    this.id = options.id;
    this.botId = options.botId;
    this.secret = options.secret;
    this.targetChatId = options.targetChatId?.trim() ?? "";
    this.endpointUrl = options.endpointUrl || DEFAULT_WECOM_OPENWS_ENDPOINT;
    this.pingIntervalMs = Math.max(50, options.pingIntervalMs ?? 30_000);
    this.baseReconnectMs = Math.max(50, options.baseReconnectMs ?? 1_000);
    this.maxReconnectMs = Math.max(this.baseReconnectMs, options.maxReconnectMs ?? 30_000);
    this.sendAckTimeoutMs = Math.max(100, options.sendAckTimeoutMs ?? 5_000);
    this.idempotency = options.idempotencyGuard ?? new IdempotencyGuard();
    this.options = options;
  }

  private setStatus(next: InternalImRuntimeStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.options.onStatusChange?.(next);
  }

  getStatus(): InternalImRuntimeStatus {
    return this.status;
  }

  getLastError(): string {
    return this.lastError;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.lastError = "";
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.failAllPendingSends("长连接已停止，未能确认投递回执");
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        socket.close(1000, "client stop");
      } catch {
        /* ignore close race */
      }
    }
    this.setStatus("disconnected");
  }

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private failAllPendingSends(detail: string): void {
    for (const [reqId, pending] of this.pendingSends.entries()) {
      clearTimeout(pending.timer);
      this.pendingSends.delete(reqId);
      pending.resolve({ok: false, status: 503, detail});
    }
  }

  private sendFrame(frame: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private connect(): void {
    if (this.stopped) return;
    this.clearTimers();
    this.setStatus("connecting");

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.endpointUrl);
    } catch {
      this.setStatus("disconnected");
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.addEventListener("open", () => {
      if (this.stopped || this.ws !== socket) return;
      this.reconnectAttempt = 0;
      this.subscribeReqId = randomUUID();
      this.sendFrame({
        cmd: "aibot_subscribe",
        headers: {req_id: this.subscribeReqId},
        body: {
          bot_id: this.botId,
          secret: this.secret,
        },
      });
      this.pingTimer = setInterval(() => {
        if (this.stopped || this.ws !== socket) return;
        this.sendFrame({
          cmd: "ping",
          headers: {req_id: randomUUID()},
        });
      }, this.pingIntervalMs);
      this.pingTimer.unref?.();
    });

    socket.addEventListener("message", event => {
      if (this.stopped || this.ws !== socket) return;
      const raw = typeof event.data === "string" ? event.data : "";
      if (!raw) return;
      let frame: OpenWsFrame;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
        frame = parsed as OpenWsFrame;
      } catch {
        return;
      }
      this.handleInboundFrame(frame);
    });

    socket.addEventListener("close", () => {
      if (this.ws === socket) this.ws = null;
      this.clearTimers();
      this.failAllPendingSends("长连接已断开，未能确认投递回执");
      this.setStatus("disconnected");
      if (!this.stopped) this.scheduleReconnect();
    });

    socket.addEventListener("error", () => {
      if (this.ws === socket && this.status !== "connected") {
        this.setStatus("disconnected");
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(this.maxReconnectMs, this.baseReconnectMs * 2 ** this.reconnectAttempt);
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 10);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private handleInboundFrame(frame: OpenWsFrame): void {
    const incomingReqId = frame.headers?.req_id;

    // 1. Resolve pending outbound aibot_send_msg ACK frames by matching req_id
    if (incomingReqId && this.pendingSends.has(incomingReqId)) {
      const pending = this.pendingSends.get(incomingReqId)!;
      clearTimeout(pending.timer);
      this.pendingSends.delete(incomingReqId);
      const errcode = typeof frame.errcode === "number" ? frame.errcode : 0;
      if (errcode === 0) {
        pending.resolve({ok: true, status: 200, detail: "已通过长连接推送并收到回执"});
      } else {
        pending.resolve({
          ok: false,
          status: 502,
          detail: `企微长连接投递失败 (${errcode})：${frame.errmsg || "未知错误"}`,
        });
      }
      return;
    }

    // 2. Enforce (errcode ?? 0) === 0 strictly on aibot_subscribe_ack and matching subscribe req_id
    const isSubscribeAck =
      frame.cmd === "aibot_subscribe_ack" ||
      (Boolean(incomingReqId) && incomingReqId === this.subscribeReqId);
    if (isSubscribeAck) {
      const errcode = typeof frame.errcode === "number" ? frame.errcode : 0;
      if (errcode === 0) {
        this.lastError = "";
        this.setStatus("connected");
      } else {
        this.lastError = `订阅鉴权失败 (${errcode})：${frame.errmsg || "请检查 BotID 与 Secret"}`;
        this.stopped = true;
        this.clearTimers();
        this.failAllPendingSends(this.lastError);
        this.setStatus("disconnected");
        const socket = this.ws;
        this.ws = null;
        if (socket) {
          try {
            socket.close(1008, "subscribe auth failed");
          } catch {
            /* ignore close race */
          }
        }
      }
      return;
    }

    if (frame.cmd === "pong") {
      return;
    }
    if (frame.cmd !== "aibot_msg_callback" && frame.cmd !== "aibot_event_callback") {
      return;
    }

    const reqId = incomingReqId || randomUUID();
    // Fast <300ms ACK before async processing to prevent duplicate platform retries.
    this.sendFrame({
      cmd: "aibot_ack",
      headers: {req_id: reqId},
      errcode: 0,
      errmsg: "ok",
    });

    const body = frame.body ?? {};
    const dedupeKey = String(
      body.event_id ??
      body.msgid ??
      incomingReqId ??
      `${frame.cmd}:${JSON.stringify(body).slice(0, 128)}`,
    );
    if (!this.idempotency.tryAcquire(dedupeKey)) {
      return;
    }

    if (frame.cmd === "aibot_msg_callback") {
      void this.processMessageCallback(reqId, body);
    } else {
      void this.processEventCallback(reqId, body);
    }
  }

  private extractExternalUserId(body: Record<string, unknown>): string {
    const from = body.from as Record<string, unknown> | undefined;
    const sender = body.sender as Record<string, unknown> | undefined;
    const raw = from?.userid ?? sender?.userid ?? body.userid ?? body.external_user_id ?? "";
    return typeof raw === "string" ? raw.trim() : "";
  }

  private respondStream(reqId: string, content: string): void {
    this.sendFrame({
      cmd: "aibot_respond_msg",
      headers: {req_id: reqId},
      body: {
        msgtype: "stream",
        stream: {
          id: randomUUID(),
          finish: true,
          content,
        },
      },
    });
  }

  private respondUpdateCard(reqId: string, result: WeComOpenWsCardActionResult): void {
    this.sendFrame({
      cmd: "aibot_respond_update_msg",
      headers: {req_id: reqId},
      body: {
        response_type: "update_template_card",
        template_card: {
          card_type: "text_notice",
          main_title: {
            title: result.title,
            desc: result.desc ?? "Vela 内部协同",
          },
          sub_title_text: result.statusText,
        },
      },
    });
  }

  private async processMessageCallback(reqId: string, body: Record<string, unknown>): Promise<void> {
    const externalUserId = this.extractExternalUserId(body);
    const chatType = String(body.chattype ?? body.chat_type ?? "single").toLowerCase();
    const isGroup = chatType === "group";
    const chatId = String(body.chatid ?? body.chat_id ?? "");
    const textObj = body.text as Record<string, unknown> | undefined;
    const text = typeof textObj?.content === "string"
      ? textObj.content.trim()
      : typeof body.content === "string"
        ? body.content.trim()
        : "";

    if (!externalUserId) {
      this.respondStream(reqId, UNBOUND_USER_NOTICE);
      return;
    }

    const bindCode = !isGroup ? parseBindCommand(text) : null;
    if (bindCode && this.options.onVerifyBindCode) {
      try {
        const result = await this.options.onVerifyBindCode(bindCode, externalUserId);
        this.respondStream(reqId, result.message);
      } catch {
        this.respondStream(reqId, "身份核验失败，请稍后重新生成绑定码再试。");
      }
      return;
    }

    const binding = this.options.onLookupBinding
      ? await this.options.onLookupBinding(externalUserId).catch(() => null)
      : null;
    if (!binding) {
      this.respondStream(reqId, UNBOUND_USER_NOTICE);
      return;
    }

    const forbiddenRefs = this.options.forbiddenRefsProvider
      ? await this.options.forbiddenRefsProvider().catch(() => [])
      : [];
    const isPrivateAdminSession = !isGroup && binding.role === "admin";

    try {
      const rawReply = this.options.onGroupQuery
        ? await this.options.onGroupQuery({binding, text, isGroup, chatId})
        : `已收到 ${binding.displayName} 的消息，请在 Vela 工作台继续处理。`;
      const safeReply = redactInternalImGroupText(rawReply, {
        isPrivateAdminSession,
        forbiddenRefs,
      });
      this.respondStream(reqId, safeReply || "已处理。");
    } catch {
      this.respondStream(reqId, "暂时无法读取工作区信息，请稍后再试。");
    }
  }

  private async processEventCallback(reqId: string, body: Record<string, unknown>): Promise<void> {
    const externalUserId = this.extractExternalUserId(body);
    const binding = externalUserId && this.options.onLookupBinding
      ? await this.options.onLookupBinding(externalUserId).catch(() => null)
      : null;

    if (!binding) {
      this.respondUpdateCard(reqId, {
        title: "需要完成成员身份核验",
        desc: "未绑定账号无法审批",
        statusText: UNBOUND_USER_NOTICE,
      });
      return;
    }

    const eventObj = body.event as Record<string, unknown> | undefined;
    const eventKey = String(eventObj?.event_key ?? body.event_key ?? "");
    const actionKey = String(eventObj?.selected_key ?? body.action_key ?? body.button_key ?? "");
    const taskId = String(body.task_id ?? eventObj?.task_id ?? "");

    try {
      const result: WeComOpenWsCardActionResult = this.options.onCardAction
        ? await this.options.onCardAction({binding, eventKey, actionKey, taskId, rawBody: body})
        : {
            title: "卡片直批尚未接入待办落库",
            desc: `处理人：${binding.displayName}`,
            statusText: CARD_APPROVAL_NOT_CONNECTED_NOTICE,
          };
      const forbiddenRefs = this.options.forbiddenRefsProvider
        ? await this.options.forbiddenRefsProvider().catch(() => [])
        : [];
      this.respondUpdateCard(reqId, {
        title: redactInternalImGroupText(result.title, {isPrivateAdminSession: false, forbiddenRefs}),
        desc: result.desc ? redactInternalImGroupText(result.desc, {isPrivateAdminSession: false, forbiddenRefs}) : undefined,
        statusText: redactInternalImGroupText(result.statusText, {isPrivateAdminSession: false, forbiddenRefs}),
      });
    } catch {
      this.respondUpdateCard(reqId, {
        title: "操作未完成",
        desc: "请稍后重试",
        statusText: "无法更新卡片状态，请回到 Vela 工作台确认。",
      });
    }
  }

  async send(
    message: InternalImOutboundMessage,
    options?: {chatId?: string},
  ): Promise<InternalImSendResult> {
    if (this.status !== "connected") {
      return {
        ok: false,
        status: 503,
        detail: this.lastError || "企业微信智能机器人长连接尚未在线",
      };
    }
    const chatId = (options?.chatId ?? this.targetChatId).trim();
    if (!chatId) {
      return {
        ok: false,
        status: 400,
        detail: OPENWS_MISSING_CHATID_NOTICE,
      };
    }
    const safeTitle = redactInternalImGroupText(message.title, {
      isPrivateAdminSession: message.isPrivateAdminSession === true,
      forbiddenRefs: message.forbiddenRefs,
    });
    const safeBody = redactInternalImGroupText(message.body, {
      isPrivateAdminSession: message.isPrivateAdminSession === true,
      forbiddenRefs: message.forbiddenRefs,
    });
    const content = composeMarkdownWithTitle(safeTitle, safeBody, [], "\n");
    const reqId = randomUUID();

    return new Promise<InternalImSendResult>(resolve => {
      const timer = setTimeout(() => {
        this.pendingSends.delete(reqId);
        resolve({ok: false, status: 504, detail: "等待企微长连接回执超时"});
      }, this.sendAckTimeoutMs);
      timer.unref?.();
      this.pendingSends.set(reqId, {timer, resolve});

      const sent = this.sendFrame({
        cmd: "aibot_send_msg",
        headers: {req_id: reqId},
        body: {
          chatid: chatId,
          msgtype: "markdown",
          markdown: {content},
        },
      });
      if (!sent) {
        clearTimeout(timer);
        this.pendingSends.delete(reqId);
        resolve({ok: false, status: 503, detail: "长连接通道不可写"});
      }
    });
  }
}
