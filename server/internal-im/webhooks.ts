import {createHmac} from "node:crypto";
import {
  composeMarkdownWithTitle,
  redactInternalImGroupText,
  validateInternalWebhookUrl,
  type InternalImProvider,
} from "../../src/internal-im-domain.ts";

export interface InternalImOutboundMessage {
  title: string;
  body: string;
  kind?: "markdown" | "card";
  isPrivateAdminSession?: boolean;
  forbiddenRefs?: readonly string[];
  details?: Array<{key: string; value: string}>;
  actionUrl?: string;
}

export interface InternalImSendResult {
  ok: boolean;
  status: number;
  coalesced?: boolean;
  detail: string;
}

export interface WebhookChannelTarget {
  id: string;
  provider: InternalImProvider;
  webhookUrl?: string;
  signingSecret?: string;
}

export function computeFeishuSignature(timestampSec: number, secret: string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return createHmac("sha256", stringToSign).update("").digest("base64");
}

export function computeDingTalkSignature(timestampMs: number, secret: string): string {
  const stringToSign = `${timestampMs}\n${secret}`;
  const raw = createHmac("sha256", secret).update(stringToSign).digest("base64");
  return encodeURIComponent(raw);
}

export function buildDingTalkSignedUrl(
  webhookUrl: string,
  secret?: string,
  timestampMs = Date.now(),
): string {
  const cleanSecret = secret?.trim();
  if (!cleanSecret) return webhookUrl;
  const sign = computeDingTalkSignature(timestampMs, cleanSecret);
  const separator = webhookUrl.includes("?") ? "&" : "?";
  return `${webhookUrl}${separator}timestamp=${timestampMs}&sign=${sign}`;
}

function redactOutbound(message: InternalImOutboundMessage): {
  title: string;
  body: string;
  details: Array<{key: string; value: string}>;
} {
  const opts = {
    isPrivateAdminSession: message.isPrivateAdminSession === true,
    forbiddenRefs: message.forbiddenRefs,
  };
  return {
    title: redactInternalImGroupText(message.title, opts),
    body: redactInternalImGroupText(message.body, opts),
    details: (message.details ?? []).map(item => ({
      key: redactInternalImGroupText(item.key, opts),
      value: redactInternalImGroupText(item.value, opts),
    })),
  };
}

export function buildWeComWebhookPayload(message: InternalImOutboundMessage): Record<string, unknown> {
  const clean = redactOutbound(message);
  if (message.kind === "card") {
    return {
      msgtype: "template_card",
      template_card: {
        card_type: "text_notice",
        main_title: {
          title: clean.title,
          desc: "Vela 内部协同",
        },
        sub_title_text: clean.body,
        horizontal_content_list: clean.details.slice(0, 6).map(item => ({
          keyname: item.key,
          value: item.value,
        })),
      },
    };
  }
  const detailLines = clean.details.map(item => `> ${item.key}：${item.value}`);
  const content = composeMarkdownWithTitle(clean.title, clean.body, detailLines, "\n");
  return {
    msgtype: "markdown",
    markdown: {content},
  };
}

export function buildFeishuWebhookPayload(
  message: InternalImOutboundMessage,
  secret?: string,
  timestampSec = Math.floor(Date.now() / 1000),
): Record<string, unknown> {
  const clean = redactOutbound(message);
  const headingPrefix = `### ${clean.title}`;
  const strippedBody = clean.body.startsWith(`${headingPrefix}\n`)
    ? clean.body.slice(headingPrefix.length + 1).trim()
    : clean.body;
  const detailLines = clean.details.map(item => `**${item.key}**：${item.value}`);
  const mdBody = [strippedBody, ...detailLines].filter(Boolean).join("\n");
  const payload: Record<string, unknown> = {
    msg_type: "interactive",
    card: {
      config: {wide_screen_mode: true},
      header: {
        title: {tag: "plain_text", content: clean.title},
        template: "blue",
      },
      elements: [
        {
          tag: "markdown",
          content: mdBody,
        },
      ],
    },
  };
  const cleanSecret = secret?.trim();
  if (cleanSecret) {
    payload.timestamp = String(timestampSec);
    payload.sign = computeFeishuSignature(timestampSec, cleanSecret);
  }
  return payload;
}

export function buildDingTalkWebhookPayload(message: InternalImOutboundMessage): Record<string, unknown> {
  const clean = redactOutbound(message);
  const detailLines = clean.details.map(item => `- **${item.key}**：${item.value}`);
  const text = composeMarkdownWithTitle(clean.title, clean.body, detailLines, "\n\n");
  if (message.kind === "card" && message.actionUrl) {
    return {
      msgtype: "actionCard",
      actionCard: {
        title: clean.title,
        text,
        singleTitle: "在 Vela 中查看",
        singleURL: message.actionUrl,
      },
    };
  }
  return {
    msgtype: "markdown",
    markdown: {
      title: clean.title,
      text,
    },
  };
}

export class WeComSlidingRateLimiter {
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();
  private readonly pending = new Map<string, InternalImOutboundMessage[]>();
  private readonly flushTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(options?: {maxPerWindow?: number; windowMs?: number}) {
    this.maxPerWindow = Math.max(1, Math.floor(options?.maxPerWindow ?? 20));
    this.windowMs = Math.max(1000, Math.floor(options?.windowMs ?? 60_000));
  }

  private prune(key: string, now: number): number[] {
    const existing = this.buckets.get(key) ?? [];
    const cutoff = now - this.windowMs;
    const active = existing.filter(ts => ts > cutoff);
    if (active.length) this.buckets.set(key, active);
    else this.buckets.delete(key);
    return active;
  }

  remainingSlots(key: string, now = Date.now()): number {
    return Math.max(0, this.maxPerWindow - this.prune(key, now).length);
  }

  tryAcquireOrQueue(
    key: string,
    message: InternalImOutboundMessage,
    now = Date.now(),
  ): {allowed: true} | {allowed: false; queuedCount: number; retryAfterMs: number} {
    const active = this.prune(key, now);
    if (active.length < this.maxPerWindow) {
      active.push(now);
      this.buckets.set(key, active);
      return {allowed: true};
    }
    const queue = this.pending.get(key) ?? [];
    queue.push(message);
    this.pending.set(key, queue);
    const oldest = active[0] ?? now;
    const retryAfterMs = Math.max(250, oldest + this.windowMs - now);
    return {allowed: false, queuedCount: queue.length, retryAfterMs};
  }

  drainCoalesced(key: string, now = Date.now()): InternalImOutboundMessage | null {
    const queue = this.pending.get(key);
    if (!queue?.length) return null;
    const active = this.prune(key, now);
    if (active.length >= this.maxPerWindow) return null;
    this.pending.delete(key);
    active.push(now);
    this.buckets.set(key, active);
    if (queue.length === 1) return queue[0];
    const body = queue
      .map((item, idx) => `${idx + 1}. **${item.title}**\n${item.body}`)
      .join("\n\n");
    return {
      title: `Vela 协同合并提醒（${queue.length} 条）`,
      body,
      kind: "markdown",
      isPrivateAdminSession: queue.every(item => item.isPrivateAdminSession === true),
      forbiddenRefs: queue.flatMap(item => item.forbiddenRefs ?? []),
    };
  }

  scheduleFlush(key: string, delayMs: number, onFlush: (coalesced: InternalImOutboundMessage) => Promise<void>): void {
    if (this.flushTimers.has(key)) return;
    const timer = setTimeout(() => {
      this.flushTimers.delete(key);
      const coalesced = this.drainCoalesced(key);
      if (coalesced) {
        void onFlush(coalesced).catch(() => {
          /* Best-effort coalesced flush; errors are isolated per webhook */
        });
      }
    }, delayMs);
    timer.unref();
    this.flushTimers.set(key, timer);
  }

  pendingCount(key: string): number {
    return this.pending.get(key)?.length ?? 0;
  }

  clear(): void {
    for (const timer of this.flushTimers.values()) clearTimeout(timer);
    this.flushTimers.clear();
    this.buckets.clear();
    this.pending.clear();
  }
}

export const defaultWeComLimiter = new WeComSlidingRateLimiter();

export function allowLocalInternalImTests(): boolean {
  return process.env.VELA_INTERNAL_IM_ALLOW_LOCAL_TEST === "1";
}

async function postWebhookJson(
  url: string,
  provider: InternalImProvider,
  payload: Record<string, unknown>,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<InternalImSendResult> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {"Content-Type": "application/json; charset=utf-8"},
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "网络请求失败";
    return {ok: false, status: 0, detail: `推送失败：${msg}`};
  }

  const text = await response.text().catch(() => "");
  let parsed: Record<string, unknown> | null = null;
  try {
    const raw = text ? JSON.parse(text) : null;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const reason = (parsed?.errmsg ?? parsed?.msg ?? text.slice(0, 120) ?? `HTTP ${response.status}`) as string;
    return {ok: false, status: response.status, detail: `平台返回异常 (${response.status})：${String(reason)}`};
  }

  if (provider === "wecom" || provider === "dingtalk") {
    const errcode = typeof parsed?.errcode === "number" ? parsed.errcode : 0;
    if (errcode !== 0) {
      return {
        ok: false,
        status: response.status,
        detail: `平台返回错误码 ${errcode}：${String(parsed?.errmsg ?? "未知错误")}`,
      };
    }
  } else if (provider === "feishu") {
    const code = typeof parsed?.code === "number"
      ? parsed.code
      : typeof parsed?.StatusCode === "number"
        ? parsed.StatusCode
        : 0;
    if (code !== 0) {
      return {
        ok: false,
        status: response.status,
        detail: `飞书返回错误码 ${code}：${String(parsed?.msg ?? parsed?.StatusMessage ?? "未知错误")}`,
      };
    }
  }

  return {ok: true, status: response.status, detail: "已推送"};
}

export async function sendInternalImWebhook(
  channel: WebhookChannelTarget,
  message: InternalImOutboundMessage,
  options?: {
    allowLocalTest?: boolean;
    now?: number;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    wecomLimiter?: WeComSlidingRateLimiter;
  },
): Promise<InternalImSendResult> {
  const allowLocalTest = options?.allowLocalTest ?? allowLocalInternalImTests();
  const validated = validateInternalWebhookUrl(channel.provider, channel.webhookUrl ?? "", {allowLocalTest});
  if (!validated.ok) {
    return {ok: false, status: 400, detail: validated.error};
  }

  const now = options?.now ?? Date.now();
  const timeoutMs = options?.timeoutMs ?? 8000;
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;

  if (channel.provider === "wecom") {
    const limiter = options?.wecomLimiter ?? defaultWeComLimiter;
    const gate = limiter.tryAcquireOrQueue(validated.url, message, now);
    if (!gate.allowed) {
      limiter.scheduleFlush(validated.url, gate.retryAfterMs, async coalesced => {
        await postWebhookJson(validated.url, "wecom", buildWeComWebhookPayload(coalesced), timeoutMs, fetchImpl);
      });
      return {
        ok: true,
        status: 202,
        coalesced: true,
        detail: `已触发企微 20条/分钟 限流保护，当前 ${gate.queuedCount} 条消息将自动合并推送`,
      };
    }
    return postWebhookJson(validated.url, "wecom", buildWeComWebhookPayload(message), timeoutMs, fetchImpl);
  }

  if (channel.provider === "feishu") {
    const payload = buildFeishuWebhookPayload(message, channel.signingSecret, Math.floor(now / 1000));
    return postWebhookJson(validated.url, "feishu", payload, timeoutMs, fetchImpl);
  }

  const signedUrl = buildDingTalkSignedUrl(validated.url, channel.signingSecret, now);
  return postWebhookJson(signedUrl, "dingtalk", buildDingTalkWebhookPayload(message), timeoutMs, fetchImpl);
}
