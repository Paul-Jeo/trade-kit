export const CHAT_PLATFORMS = {
  whatsapp: "WhatsApp",
  zalo: "Zalo",
  meta: "Meta Business",
} as const;
export type ChatPlatform = keyof typeof CHAT_PLATFORMS;
export const DEFAULT_CHAT_PLATFORM: ChatPlatform = "whatsapp";

const ZALO_KEY_RE = /^zalo:[A-Za-z0-9_-]{1,64}$/;
const META_KEY_RE = /^meta:[A-Za-z0-9_-]{1,64}$/;

export function isChatPlatform(raw: unknown): raw is ChatPlatform {
  return typeof raw === "string" && Object.hasOwn(CHAT_PLATFORMS, raw);
}

export function normalizeChatPlatform(raw: unknown): ChatPlatform {
  const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return isChatPlatform(clean) ? clean : DEFAULT_CHAT_PLATFORM;
}

export function isZaloKey(key: string | null | undefined): boolean {
  return typeof key === "string" && ZALO_KEY_RE.test(key.trim());
}

export function isMetaKey(key: string | null | undefined): boolean {
  return typeof key === "string" && META_KEY_RE.test(key.trim());
}

export function parseMetaPeerKey(key: string | null | undefined): { pageId: string; threadFbid: string } | null {
  if (!isMetaKey(key)) return null;
  const body = key!.trim().slice("meta:".length);
  const sep = body.indexOf("_");
  if (sep <= 0 || sep >= body.length - 1) return null;
  const pageId = body.slice(0, sep);
  const threadFbid = body.slice(sep + 1);
  if (!pageId || !threadFbid || threadFbid.includes("_")) return null;
  return { pageId, threadFbid };
}

export function chatPlatformOfKey(key: string | null | undefined): ChatPlatform {
  if (isMetaKey(key)) return "meta";
  if (isZaloKey(key)) return "zalo";
  return DEFAULT_CHAT_PLATFORM;
}

export type WaAccountStatus = "pending" | "active" | "disabled";

export type WaAccount = {
  id: string;
  memberId: string;
  memberName: string;
  waJid: string;
  displayPhone: string;
  label: string;
  status: WaAccountStatus;
  reminderEnabledAt?: string | null;
  reminderDelaySeconds?: number;
  lastCursor: number;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChatCustomer = { id: string; name: string; phone: string; contact: string };
export type ChatDirection = "in" | "out";
export type ChatThread = {
  id: string;
  waAccountId: string;
  memberId: string;
  memberName: string;
  peerJid: string;
  peerPhone: string;
  peerName: string;
  isGroup: boolean;
  customerId: string | null;
  customer: ChatCustomer | null;
  customerCandidates: ChatCustomer[];
  detectedLang: string;
  lastMessageAt: string | null;
  lastDirection: ChatDirection | "";
  lastPreview: string;
  needsReply: boolean;
  messageCount: number;
};

export type ChatMediaItem = {
  id: string;
  messageId: string;
  sha256: string | null;
  detectedMime: string;
  clientMime: string;
  filename: string;
  sizeBytes: number;
  status: "pending" | "uploaded" | "failed" | "too_large";
};

export type ChatMessageRevision = {
  id: string;
  messageId: string;
  prevBodyText: string;
  newBodyText: string;
  editedAt: string;
};

export type ChatMessage = {
  id: string;
  waAccountId: string;
  threadId: string;
  externalMsgId: string | null;
  canonicalKey: string | null;
  direction: ChatDirection;
  msgType: string;
  bodyText: string;
  translatedText: string;
  translatedLang: string;
  ack: number | null;
  sentAt: string;
  firstSentAt: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  media: ChatMediaItem[];
  revisionsCount: number;
};

export type ChatSyncSource = "realtime" | "history" | "reconcile";
export type ChatActivity = "opened" | "typing" | "focused" | "manual_send";
export type ChatReminder = {
  id: string;
  waAccountId: string;
  threadId: string;
  platform: ChatPlatform;
  peerJid: string;
  peerName: string;
  triggerMessageId: string;
  status: "pending" | "due" | "draft_ready";
  firstInboundAt: string;
  observedAt: string;
  dueAt: string;
  activityEpoch: number;
  draftText: string;
  draftLang: string;
  draftSource: string;
  draftVersion?: number;
  draftZhReference?: string;
  draftZhSource?: "template_reference" | "";
};

export type ChatSyncMedia = {
  filename?: string;
  clientMime?: string;
  sizeBytes?: number;
  status?: "pending" | "too_large";
};

export type ChatSyncMessage = {
  peerJid: string;
  dir: ChatDirection;
  msgType?: string;
  bodyText?: string;
  ack?: number | null;
  sentAt: string;
  fromHistory?: boolean;
  syncSource?: ChatSyncSource;
  editedAt?: string | null;
  deletedAt?: string | null;
  rawMeta?: Record<string, unknown>;
  media?: ChatSyncMedia[];
} & (
  | { externalMsgId: string; canonicalKey?: null }
  // Without a device ID the key is sentAt + ":" + a stable sequence or nonce.
  | { externalMsgId?: null; canonicalKey: string }
);

export type ChatSyncThread = Pick<ChatThread, "peerJid"> &
  Partial<Pick<ChatThread, "peerPhone" | "peerName" | "isGroup" | "detectedLang">>;

export type ChatSyncPayload = (
  | { waAccountId: string; waJid?: never }
  | { waJid: string; waAccountId?: never }
) & {
  cursor?: number;
  fromHistory?: boolean;
  syncSource?: ChatSyncSource;
  threads?: ChatSyncThread[];
  messages?: ChatSyncMessage[];
};

export type ChatSyncResult = {
  syncedThreads: number;
  insertedMessages: number;
  mergedGreetings: number;
  updatedMessages: number;
  mediaIds: string[];
};
export type ChatMediaCheckResult = { exists: boolean };

export function normalizePhone(raw: string): string {
  return raw.replace(/\D/g, "").replace(/^00/, "");
}

export function isAutomatedGreetingMergeable(msg: Pick<ChatSyncMessage, "dir" | "msgType" | "bodyText">): boolean {
  const text = msg.bodyText?.trim();
  return msg.dir === "out" && msg.msgType === "automated_greeting_message" && !!text && text !== "[自动欢迎语]";
}

export function sanitizeDownloadFilename(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f-\x9f/\\"]/g, "").trim().replace(/^\.+$/, "") || "attachment";
}

export const CHAT_TARGET_LANGUAGES = {
  zh: "中文", en: "英语", vi: "越南语", es: "西班牙语", de: "德语", fr: "法语", ar: "阿拉伯语",
  pt: "葡萄牙语", ru: "俄语", ja: "日语", ko: "韩语", th: "泰语", id: "印度尼西亚语",
} as const;
export type ChatTargetLanguage = keyof typeof CHAT_TARGET_LANGUAGES;

export const CHAT_TRANSLATE_TONES = { standard: "标准", formal: "商务正式", friendly: "友好简洁" } as const;
export type ChatTranslateTone = keyof typeof CHAT_TRANSLATE_TONES;

export type ChatTranslatePriority = "live" | "history";

export type ChatTranslateInboundRequest = {
  mode: "message";
  messageId: string;
  targetLang?: string;
  force?: boolean;
  trigger?: "auto" | "manual";
  priority?: ChatTranslatePriority;
};

export type ChatTranslateOutboundRequest = {
  mode: "draft";
  text: string;
  targetLang: string;
  threadId?: string;
  includeBackTranslation?: boolean;
  tone?: ChatTranslateTone;
};

export type ChatTranslateResponse = {
  translatedText: string;
  targetLang: string;
  sourceLang: string;
  backTranslation?: string;
  cached: boolean;
  provider: "qwen" | "openai" | "gemini" | "cache";
  latencyMs?: number;
};

export type ChatOrderSummary = {
  id: string;
  number: string;
  docType?: string;
  stage: string;
  currency: string;
  total: string;
  itemCount: number;
  updated: string;
  path: string;
};

export type ChatCustomerDetail = ChatCustomer & {
  email: string;
  address: string;
  registration: string;
  currency: string;
  language: string;
  note: string;
  recentOrders: ChatOrderSummary[];
};

export type ChatCustomerContextResponse = {
  threadId: string;
  linkedCustomer: ChatCustomerDetail | null;
  candidates: ChatCustomer[];
  recentSuggestions: ChatSuggestionRecord[];
};

export type ChatSuggestionLine = { foreignText: string; chineseMeaning: string };
export type ChatSuggestionRevisionTarget = {
  suggestionId: string;
  optionIndex: number;
  /** Zero-based. Only single-line options may omit it. */
  lineIndex?: number;
};
export type ChatSuggestionRevision = ChatSuggestionRevisionTarget & ChatSuggestionLine & { strategy: string };
export type ChatSuggestionOption = {
  strategy: string;
  foreignText: string;
  chineseMeaning: string;
  lines?: ChatSuggestionLine[];
};
export type ChatSuggestionCitation = {
  tier: "rule" | "quote" | "fact" | "asset" | "playbook";
  label: string;
  detail: string;
};
export type ChatRecommendedAsset = {
  id: string;
  filename: string;
  title: string;
  sendPolicy: "allow";
  cautionNote?: string;
};
export type ChatSuggestionBlocked = {
  reason: string;
  colleagueName: string;
  lastSentAt: string;
};
export type ChatSuggestionMetrics = {
  latencyMs?: number;
  promptTokens?: number;
  cachedTokens?: number;
  prefixMode?: "inline" | "indexed";
  deepMode?: boolean;
  toolFallbackUsed?: boolean;
  model?: string;
};
export type ChatSuggestionMetadata = {
  revisionOf?: ChatSuggestionRevision;
  companyId?: string;
  kbRevision?: number;
  cardId?: string;
  cardTitle?: string;
  diagnosis?: string;
  citations?: ChatSuggestionCitation[];
  unverifiedItems?: string[];
  recommendedAssets?: ChatRecommendedAsset[];
  blocked?: ChatSuggestionBlocked;
  postCheckWarnings?: string[];
  metrics?: ChatSuggestionMetrics;
};
export type ChatSuggestionRecord = {
  id: string;
  threadId: string;
  triggerMessageId: string | null;
  userIntent: string;
  targetLang: string;
  suggestions: ChatSuggestionOption[];
  adoptedIndex: number | null;
  provider: string;
  createdAt: string;
  metadata?: ChatSuggestionMetadata;
};

export type ChatSuggestRequest = {
  threadId: string;
  revisionTarget?: ChatSuggestionRevisionTarget;
  userIntent?: string;
  targetLang?: string;
  companyId?: string;
  deepMode?: boolean;
  forceTakeover?: boolean;
};
export type ChatSuggestPreparedContext = {
  threadId: string;
  revisionTarget?: ChatSuggestionRevisionTarget;
  waAccountId: string;
  customerId: string | null;
  targetLang: string;
  userIntent: string;
  companyId?: string;
  kbRevision?: number;
  deepMode: boolean;
  forceTakeover: boolean;
  triggerMessage: { id: string; version: string; sentAt: string } | null;
  systemPrompt: string;
  userPayload: Record<string, unknown>;
  schema: Record<string, unknown>;
  prefixMode: "inline" | "indexed";
  rulesTruncated: boolean;
  shortened: boolean;
  defaultCardId?: string;
  defaultCardTitle?: string;
};
export type ChatSuggestPrepareResponse =
  | { blocked: true; suggestion: ChatSuggestionRecord }
  | { blocked: false; prepared: ChatSuggestPreparedContext };
export type ChatSuggestCommitRequest = {
  threadId: string;
  revisionTarget?: ChatSuggestionRevisionTarget;
  waAccountId: string;
  customerId: string | null;
  targetLang: string;
  userIntent: string;
  companyId?: string;
  kbRevision?: number;
  deepMode?: boolean;
  forceTakeover?: boolean;
  triggerMessage: { id: string; version: string; sentAt: string } | null;
  provider: string;
  model?: string;
  latencyMs?: number;
  usage?: { promptTokens?: number; cachedTokens?: number };
  prefixMode?: "inline" | "indexed";
  rulesTruncated?: boolean;
  shortened?: boolean;
  defaultCardId?: string;
  defaultCardTitle?: string;
  rawReply: unknown;
};
export type ChatAdoptSuggestionRequest = { adoptedIndex: number };
export type ChatQuickCreateCustomerRequest = {
  name: string;
  contact?: string;
  phone?: string;
  email?: string;
  language?: string;
  currency?: string;
  note?: string;
};
