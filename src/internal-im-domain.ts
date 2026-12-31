export type InternalImProvider = 'wecom' | 'feishu' | 'dingtalk';
export type InternalImMode = 'webhook' | 'wecom_openws';
export type InternalImTrigger =
  | 'morning_digest'
  | 'urgent_reply'
  | 'shipment_qc'
  | 'approval_card';

export type InternalImRuntimeStatus =
  | 'connected'
  | 'connecting'
  | 'disconnected'
  | 'webhook_ready'
  | 'disabled';

export interface InternalImDeliveryRecord {
  status: 'ok' | 'error';
  at: string;
  message: string;
}

export interface InternalImChannel {
  id: string;
  name: string;
  provider: InternalImProvider;
  mode: InternalImMode;
  enabled: boolean;
  triggers: InternalImTrigger[];
  webhookUrl?: string;
  hasWebhookUrl: boolean;
  signingSecret?: string;
  hasSecret: boolean;
  botId?: string;
  targetChatId?: string;
  updatedAt: string;
  lastDelivery?: InternalImDeliveryRecord;
}

export interface InternalImChannelInput {
  id?: string;
  name: string;
  provider: InternalImProvider;
  mode: InternalImMode;
  enabled: boolean;
  triggers: InternalImTrigger[];
  webhookUrl?: string;
  signingSecret?: string;
  botId?: string;
  targetChatId?: string;
}

export interface InternalImMemberBinding {
  externalUserId: string;
  provider: InternalImProvider;
  userId: string;
  displayName: string;
  role: 'admin' | 'member';
  boundAt: string;
}

export interface InternalImBindCode {
  code: string;
  userId: string;
  displayName: string;
  role: 'admin' | 'member';
  expiresAt: string;
}

export interface InternalImSettingsResponse {
  companyId: string;
  channels: InternalImChannel[];
  bindings: InternalImMemberBinding[];
  activeBindCode: InternalImBindCode | null;
  runtimeByChannelId: Record<string, InternalImRuntimeStatus>;
  canManage: boolean;
}

export interface InternalImDigestItem {
  title: string;
  summary: string;
  sendPolicy?: 'allow' | 'forbidden';
  costPrice?: string;
  formulaText?: string;
  marginText?: string;
}

export interface InternalImDigestMetrics {
  pendingReplyCount: number;
  overdueFollowupCount: number;
  upcomingItineraryCount: number;
  pendingApprovalCount: number;
  items?: InternalImDigestItem[];
}

export const INTERNAL_IM_SECRET_MASK = '••••••••';
export const INTERNAL_IM_BIND_CODE_TTL_MS = 10 * 60 * 1000;
export const INTERNAL_IM_MAX_CHANNELS = 20;

export const INTERNAL_IM_PROVIDERS: readonly InternalImProvider[] = ['wecom', 'feishu', 'dingtalk'];
export const INTERNAL_IM_MODES: readonly InternalImMode[] = ['webhook', 'wecom_openws'];
export const INTERNAL_IM_TRIGGERS: readonly InternalImTrigger[] = [
  'morning_digest',
  'urgent_reply',
  'shipment_qc',
  'approval_card',
];

export const INTERNAL_IM_PROVIDER_LABELS: Record<InternalImProvider, string> = {
  wecom: '企业微信',
  feishu: '飞书',
  dingtalk: '钉钉',
};

export const INTERNAL_IM_MODE_LABELS: Record<InternalImMode, string> = {
  webhook: '群 Webhook',
  wecom_openws: '智能机器人免公网长连接',
};

export const INTERNAL_IM_TRIGGER_LABELS: Record<InternalImTrigger, string> = {
  morning_digest: '每日协同晨报',
  urgent_reply: '高优急回提醒',
  shipment_qc: '催厂与出货核验',
  approval_card: '待办卡片提醒（远程直批下期开放）',
};

export const INTERNAL_IM_STATUS_LABELS: Record<InternalImRuntimeStatus, string> = {
  connected: '长连接在线',
  connecting: '正在连接',
  disconnected: '未连接',
  webhook_ready: 'Webhook 就绪',
  disabled: '已停用',
};

export const UNBOUND_USER_NOTICE =
  '请先在 Vela「设置 → 内部协同」生成 6 位绑定码并私聊发送「绑定 123456」完成成员身份核验';

export const CARD_APPROVAL_NOT_CONNECTED_NOTICE =
  '当前版本暂未接入远程审批落库，请前往 Vela 工作台处理';

export const OPENWS_MISSING_CHATID_NOTICE =
  '请先在通道配置填写目标内部群 ChatID，或通过群内 @机器人 被动查询';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/;
const BIND_COMMAND_RE = /^(?:@[^\s]+\s+)*绑定\s*[:：]?\s*(\d{6})$/;

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower || lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')) {
    return true;
  }
  if (lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
    return true;
  }
  if (lower.startsWith('::ffff:')) {
    return isPrivateOrLoopbackHost(lower.slice('::ffff:'.length));
  }
  const ipv4 = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function validateInternalWebhookUrl(
  provider: InternalImProvider,
  rawUrl: string,
  options?: {allowLocalTest?: boolean},
): {ok: true; url: string} | {ok: false; error: string} {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || trimmed.length > 2048 || CONTROL_CHARS_RE.test(trimmed)) {
    return {ok: false, error: '请填写有效的 Webhook 地址'};
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {ok: false, error: 'Webhook 地址格式无效'};
  }
  if (parsed.username || parsed.password) {
    return {ok: false, error: 'Webhook 地址不允许携带账号凭据'};
  }

  if (options?.allowLocalTest && parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && parsed.port) {
    return {ok: true, url: parsed.toString()};
  }

  if (parsed.protocol !== 'https:') {
    return {ok: false, error: 'Webhook 地址必须使用 HTTPS 协议'};
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(host)) {
    return {ok: false, error: '禁止指向本机或内网地址'};
  }

  if (provider === 'wecom') {
    if (host !== 'qyapi.weixin.qq.com' || parsed.pathname !== '/cgi-bin/webhook/send') {
      return {ok: false, error: '企业微信地址需为 https://qyapi.weixin.qq.com/cgi-bin/webhook/send'};
    }
    if (!parsed.searchParams.get('key')?.trim()) {
      return {ok: false, error: '企业微信 Webhook 缺少 key 参数'};
    }
    return {ok: true, url: parsed.toString()};
  }

  if (provider === 'feishu') {
    if (host !== 'open.feishu.cn' && host !== 'open.larksuite.com') {
      return {ok: false, error: '飞书地址需为 open.feishu.cn 或 open.larksuite.com 官方域名'};
    }
    const prefix = '/open-apis/bot/v2/hook/';
    if (!parsed.pathname.startsWith(prefix) || parsed.pathname.slice(prefix.length).trim().length < 4) {
      return {ok: false, error: '飞书 Webhook 路径无效'};
    }
    return {ok: true, url: parsed.toString()};
  }

  if (provider === 'dingtalk') {
    if (host !== 'oapi.dingtalk.com' || parsed.pathname !== '/robot/send') {
      return {ok: false, error: '钉钉地址需为 https://oapi.dingtalk.com/robot/send'};
    }
    if (!parsed.searchParams.get('access_token')?.trim()) {
      return {ok: false, error: '钉钉 Webhook 缺少 access_token 参数'};
    }
    return {ok: true, url: parsed.toString()};
  }

  return {ok: false, error: '不支持的内部协同平台'};
}

export function isMaskedSecret(value: string | undefined): boolean {
  return value === INTERNAL_IM_SECRET_MASK;
}

export function maskInternalImChannel(
  stored: Omit<InternalImChannel, 'hasSecret' | 'hasWebhookUrl'> & {signingSecret?: string},
  lastDelivery?: InternalImDeliveryRecord,
  options?: {includeCredentials?: boolean},
): InternalImChannel {
  const includeCredentials = options?.includeCredentials === true;
  const hasSecret = Boolean(stored.signingSecret && stored.signingSecret.trim());
  const hasWebhookUrl = Boolean(stored.webhookUrl && stored.webhookUrl.trim());
  return {
    id: stored.id,
    name: stored.name,
    provider: stored.provider,
    mode: stored.mode,
    enabled: stored.enabled,
    triggers: [...stored.triggers],
    ...(includeCredentials && stored.webhookUrl ? {webhookUrl: stored.webhookUrl} : {}),
    hasWebhookUrl,
    ...(includeCredentials && stored.botId ? {botId: stored.botId} : {}),
    ...(includeCredentials && stored.targetChatId ? {targetChatId: stored.targetChatId} : {}),
    ...(includeCredentials ? {signingSecret: hasSecret ? INTERNAL_IM_SECRET_MASK : ''} : {}),
    hasSecret,
    updatedAt: stored.updatedAt,
    ...(lastDelivery ? {lastDelivery} : {}),
  };
}

export interface NormalizedChannelInput {
  id: string;
  name: string;
  provider: InternalImProvider;
  mode: InternalImMode;
  enabled: boolean;
  triggers: InternalImTrigger[];
  webhookUrl?: string;
  signingSecret?: string;
  botId?: string;
  targetChatId?: string;
}

export function validateInternalImChannelInput(
  raw: unknown,
  options?: {allowLocalTest?: boolean; hasExistingSecret?: boolean},
): {ok: true; value: NormalizedChannelInput} | {ok: false; error: string} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {ok: false, error: '通道配置格式无效'};
  }
  const input = raw as Record<string, unknown>;
  const id = typeof input.id === 'string' && input.id.trim()
    ? input.id.trim()
    : '';
  if (id && (id.length > 80 || CONTROL_CHARS_RE.test(id))) {
    return {ok: false, error: '通道编号无效'};
  }
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80 || CONTROL_CHARS_RE.test(name)) {
    return {ok: false, error: '请填写 1-80 字的通道名称'};
  }
  const provider = INTERNAL_IM_PROVIDERS.find(p => p === input.provider);
  if (!provider) {
    return {ok: false, error: '不支持的内部协同平台'};
  }
  const mode = INTERNAL_IM_MODES.find(m => m === input.mode);
  if (!mode) {
    return {ok: false, error: '不支持的接入模式'};
  }
  if (mode === 'wecom_openws' && provider !== 'wecom') {
    return {ok: false, error: '仅企业微信支持智能机器人免公网长连接'};
  }
  if (typeof input.enabled !== 'boolean') {
    return {ok: false, error: '启用状态无效'};
  }
  if (!Array.isArray(input.triggers)) {
    return {ok: false, error: '请选择至少一个触发场景'};
  }
  const triggerSet = new Set<InternalImTrigger>();
  for (const item of input.triggers) {
    const valid = INTERNAL_IM_TRIGGERS.find(t => t === item);
    if (!valid) return {ok: false, error: '触发场景包含无效选项'};
    triggerSet.add(valid);
  }
  if (!triggerSet.size) {
    return {ok: false, error: '请至少选择一个推送或审批场景'};
  }

  let webhookUrl: string | undefined;
  let botId: string | undefined;
  let targetChatId: string | undefined;
  const rawSecret = typeof input.signingSecret === 'string' ? input.signingSecret.trim() : '';
  if (rawSecret.length > 512 || CONTROL_CHARS_RE.test(rawSecret)) {
    return {ok: false, error: '密钥格式无效'};
  }

  if (mode === 'webhook') {
    const urlResult = validateInternalWebhookUrl(provider, typeof input.webhookUrl === 'string' ? input.webhookUrl : '', options);
    if (!urlResult.ok) return urlResult;
    webhookUrl = urlResult.url;
  } else {
    botId = typeof input.botId === 'string' ? input.botId.trim() : '';
    if (!botId || botId.length > 128 || CONTROL_CHARS_RE.test(botId)) {
      return {ok: false, error: '请填写有效的企业微信机器人 BotID'};
    }
    const rawChatId = typeof input.targetChatId === 'string' ? input.targetChatId.trim() : '';
    if (rawChatId.length > 128 || CONTROL_CHARS_RE.test(rawChatId)) {
      return {ok: false, error: '目标内部群 ChatID 格式无效'};
    }
    if (rawChatId) targetChatId = rawChatId;
    const effectiveSecret = rawSecret || (options?.hasExistingSecret ? INTERNAL_IM_SECRET_MASK : '');
    if (!effectiveSecret) {
      return {ok: false, error: '企业微信长连接必须填写 Secret'};
    }
  }

  return {
    ok: true,
    value: {
      id,
      name,
      provider,
      mode,
      enabled: input.enabled,
      triggers: INTERNAL_IM_TRIGGERS.filter(t => triggerSet.has(t)),
      ...(webhookUrl ? {webhookUrl} : {}),
      ...(botId ? {botId} : {}),
      ...(targetChatId ? {targetChatId} : {}),
      ...(rawSecret ? {signingSecret: rawSecret} : {}),
    },
  };
}

export function parseBindCommand(text: string): string | null {
  if (typeof text !== 'string') return null;
  const normalized = text.trim();
  const match = normalized.match(BIND_COMMAND_RE);
  return match ? match[1] : null;
}

const SENSITIVE_FIELD_PATTERNS: readonly RegExp[] = [
  // costPrice / cost_price / 成本价 / 底价 / 出厂成本 / 采购成本
  /(?:\bcostPrice\b|\bcost_price\b|成本价|底价|出厂成本|采购成本|单位成本)\s*[:：=]?\s*(?:[A-Z]{3}\s*)?[¥$€]?\s*\d[\d,]*(?:\.\d+)?(?:\s*%?)/gi,
  // formulaText / formula_text / 核价公式 / 算价公式 / 加价公式
  /(?:\bformulaText\b|\bformula_text\b|核价公式|算价公式|加价公式)\s*[:：=]\s*[^\n;；]+/gi,
  // Gross / net margin / markup percentages & formulas
  /(?:\bgross\s*margin\b|\bnet\s*margin\b|\bmargin\b|\bmarkup(?:Rate)?\b|毛利率|净利率|利润率|毛利额|净利|加价率)\s*[:：=]?\s*(?:\([^)\n]+\)|[^\n,，;；]*?\d+(?:\.\d+)?\s*%?)/gi,
  // Bank account numbers / IBAN / SWIFT
  /(?:银行账号|收款账号|收款账户|对公账号|\bbank\s*account\b|\baccount\s*no\.?\b|\biban\b)\s*[:：=#]?\s*[A-Z0-9][A-Z0-9\s-]{6,34}[A-Z0-9]/gi,
  // sendPolicy === 'forbidden' markers
  /(?:sendPolicy\s*[:=]\s*['"]?forbidden['"]?|\[forbidden\][^\n]*|严禁外发[^\n;；]*)/gi,
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactInternalImGroupText(
  text: string,
  options?: {isPrivateAdminSession?: boolean; forbiddenRefs?: readonly string[]},
): string {
  const input = typeof text === 'string' ? text.trim() : '';
  if (!input) return '';
  if (options?.isPrivateAdminSession === true) return input;

  let output = input;
  for (const pattern of SENSITIVE_FIELD_PATTERNS) {
    output = output.replace(pattern, '[已脱敏]');
  }

  if (options?.forbiddenRefs?.length) {
    for (const rawRef of options.forbiddenRefs) {
      const ref = rawRef.trim();
      if (ref.length < 2) continue;
      output = output.replace(new RegExp(escapeRegExp(ref), 'gi'), '[受限资料已隐藏]');
    }
  }

  // Collapse repeated adjacent redaction tags and clean extra whitespace
  output = output.replace(/(?:\[已脱敏\]\s*){2,}/g, '[已脱敏] ');
  return output.trim();
}

export function composeMarkdownWithTitle(
  title: string,
  body: string,
  extraLines: readonly string[] = [],
  separator = '\n',
): string {
  const cleanTitle = title.trim();
  const cleanBody = body.trim();
  const heading = cleanTitle ? `### ${cleanTitle}` : '';
  const hasLeadingHeading = Boolean(
    heading && (cleanBody === heading || cleanBody.startsWith(`${heading}\n`) || cleanBody.startsWith(`${heading}\r\n`)),
  );
  const parts = [
    ...(heading && !hasLeadingHeading ? [heading] : []),
    ...(cleanBody ? [cleanBody] : []),
    ...extraLines.filter(Boolean),
  ];
  return parts.join(separator);
}

export function buildRedactedDigestSummary(
  metrics: InternalImDigestMetrics,
  options?: {
    isPrivateAdminSession?: boolean;
    companyName?: string;
    generatedAt?: string;
    forbiddenRefs?: readonly string[];
  },
): {title: string; markdown: string; lines: string[]} {
  const isPrivateAdmin = options?.isPrivateAdminSession === true;
  const companyLabel = options?.companyName?.trim() ? ` · ${options.companyName.trim()}` : '';
  const dateLabel = options?.generatedAt
    ? options.generatedAt.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const title = `Vela 协同晨报${companyLabel}（${dateLabel}）`;

  const lines: string[] = [
    `待回客户会话：${Math.max(0, Math.floor(metrics.pendingReplyCount))} 条`,
    `到期或超期跟进：${Math.max(0, Math.floor(metrics.overdueFollowupCount))} 位`,
    `近期客户行程事项：${Math.max(0, Math.floor(metrics.upcomingItineraryCount))} 项`,
    `待确认审批建议：${Math.max(0, Math.floor(metrics.pendingApprovalCount))} 项`,
  ];

  const items = Array.isArray(metrics.items) ? metrics.items : [];
  for (const item of items) {
    if (!isPrivateAdmin && item.sendPolicy === 'forbidden') continue;
    const cleanTitle = redactInternalImGroupText(item.title, {
      isPrivateAdminSession: isPrivateAdmin,
      forbiddenRefs: options?.forbiddenRefs,
    });
    const cleanSummary = redactInternalImGroupText(item.summary, {
      isPrivateAdminSession: isPrivateAdmin,
      forbiddenRefs: options?.forbiddenRefs,
    });
    if (!cleanTitle && !cleanSummary) continue;
    lines.push(`- ${cleanTitle}${cleanSummary ? `：${cleanSummary}` : ''}`);
  }

  const markdown = [
    `### ${title}`,
    ...lines.map(line => (line.startsWith('- ') ? line : `- ${line}`)),
  ].join('\n');

  return {title, markdown, lines};
}
