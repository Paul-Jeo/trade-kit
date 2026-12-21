/**
 * Shared contract for Vela's built-in `vela-core` middle-platform MCP & API Tool Loop.
 * Zero runtime dependencies: imported by server, desktop main/stdio shim, and frontend.
 */

export const VELA_CORE_SERVER_NAME = 'vela-core' as const;
export const VELA_CORE_MAX_ARGS_BYTES = 8_192;
export const VELA_CORE_MAX_PROPOSE_BYTES = 16_384;
export const VELA_CORE_MAX_RESULT_BYTES = 24_000;
export const VELA_CORE_MAX_ENVELOPE_BYTES = 32_000;
export const VELA_CORE_MAX_TURN_BYTES = 96_000;
export const VELA_CORE_MAX_TURN_CALLS = 12;
export const VELA_CORE_MAX_API_ROUNDS = 8;

export const VELA_CORE_READ_TOOLS = [
  'vela_chat_list_accounts',
  'vela_chat_list_threads',
  'vela_chat_get_messages',
  'vela_chat_list_due_reminders',
  'vela_crm_list_customers',
  'vela_crm_get_customer',
  'vela_crm_timeline',
  'vela_crm_analytics',
  'vela_orders_list',
  'vela_order_document',
  'vela_products_search',
  'vela_glossary_search',
  'vela_kb_search',
] as const;

export const VELA_CORE_PROPOSE_TOOLS = [
  'vela_crm_propose',
  'vela_reply_propose',
  'vela_orders_prefill_request',
  'vela_decision_propose',
] as const;

export const VELA_CORE_TOOL_NAMES = [
  ...VELA_CORE_READ_TOOLS,
  ...VELA_CORE_PROPOSE_TOOLS,
] as const;

export type VelaCoreReadToolName = (typeof VELA_CORE_READ_TOOLS)[number];
export type VelaCoreProposeToolName = (typeof VELA_CORE_PROPOSE_TOOLS)[number];
export type VelaCoreToolName = (typeof VELA_CORE_TOOL_NAMES)[number];

export interface VelaCoreToolDefinition {
  name: VelaCoreToolName;
  module: 'chat' | 'crm' | 'orders' | 'products' | 'kb' | 'decisions';
  access: 'read' | 'propose';
  label: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const UUID_PROP = { type: 'string', minLength: 36, maxLength: 36, pattern: '^[0-9a-fA-F-]{36}$' };
const ID_PROP = { type: 'string', minLength: 1, maxLength: 128 };
const QUERY_PROP = { type: 'string', minLength: 1, maxLength: 128 };
const CURSOR_PROP = { type: 'string', minLength: 1, maxLength: 512 };
const ISO_DATE_PROP = { type: 'string', minLength: 10, maxLength: 40 };
const LIMIT_PROP = { type: 'integer', minimum: 1, maximum: 20, default: 10 };
const EVIDENCE_REFS_PROP = {
  type: 'array',
  minItems: 1,
  maxItems: 5,
  items: { type: 'string', minLength: 2, maxLength: 40 },
};

export const VELA_CORE_TOOL_DEFINITIONS: readonly VelaCoreToolDefinition[] = [
  {
    name: 'vela_chat_list_accounts',
    module: 'chat',
    access: 'read',
    label: '查看聊天账号',
    description: '列出当前成员已授权给本 Bot 的 WhatsApp / Zalo / Meta 账号、平台与最近同步时间。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'vela_chat_list_threads',
    module: 'chat',
    access: 'read',
    label: '查询客户单聊',
    description: '分页查询已授权账号下的客户单聊列表（不含群聊与广播），支持按未回复状态、客户、关键词和时间过滤。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['accountId'],
      properties: {
        accountId: UUID_PROP,
        needsReply: { type: 'boolean' },
        customerId: ID_PROP,
        q: QUERY_PROP,
        from: ISO_DATE_PROP,
        to: ISO_DATE_PROP,
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_chat_get_messages',
    module: 'chat',
    access: 'read',
    label: '读取单聊消息',
    description: '读取指定单聊的近期消息正文与方向，返回带有不可信外部数据标记和证据句柄（ev_N）的受限快照。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['accountId', 'threadId'],
      properties: {
        accountId: UUID_PROP,
        threadId: UUID_PROP,
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_chat_list_due_reminders',
    module: 'chat',
    access: 'read',
    label: '查看超时未回提醒',
    description: '查询指定已授权账号下已到期或待处理的 10 分钟未回复提醒单聊。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        accountId: UUID_PROP,
        includePending: { type: 'boolean', default: false },
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_crm_list_customers',
    module: 'crm',
    access: 'read',
    label: '查询 CRM 客户列表',
    description: '按分层（A/B/C/unassigned）、商机阶段（S1–S5）、标签或待跟进状态分页列出有权访问的客户档案。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tier: { type: 'string', enum: ['A', 'B', 'C', 'unassigned'] },
        stage: { type: 'string', enum: ['S1', 'S2', 'S3', 'S4', 'S5'] },
        tagId: ID_PROP,
        due: { type: 'boolean' },
        q: QUERY_PROP,
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_crm_get_customer',
    module: 'crm',
    access: 'read',
    label: '查看客户详情',
    description: '获取单个客户的完整 CRM 画像、标签、当前商机、关联单聊与下次跟进计划。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['customerId'],
      properties: { customerId: ID_PROP },
    },
  },
  {
    name: 'vela_crm_timeline',
    module: 'crm',
    access: 'read',
    label: '查看客户跟进记录',
    description: '分页获取单个客户有权查看的跟进日志与关键事件时间线。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['customerId'],
      properties: {
        customerId: ID_PROP,
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_crm_analytics',
    module: 'crm',
    access: 'read',
    label: '统计客户与商机分布',
    description: '按客户分层（tier）或商机阶段（stage）汇总有权查看的客户统计、沉默客户与到期跟进数。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['groupBy'],
      properties: {
        groupBy: { type: 'string', enum: ['tier', 'stage'] },
        from: ISO_DATE_PROP,
        to: ISO_DATE_PROP,
      },
    },
  },
  {
    name: 'vela_orders_list',
    module: 'orders',
    access: 'read',
    label: '查询订单列表',
    description: '按公司、客户或时间范围分页查询订单与各阶段汇总（报价/成交/发货）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        companyId: ID_PROP,
        customerId: ID_PROP,
        from: ISO_DATE_PROP,
        to: ISO_DATE_PROP,
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_order_document',
    module: 'orders',
    access: 'read',
    label: '查看订单单据口径',
    description: '按单据类型（quotation/proforma/contract/commercial/packing）通过服务端统一 documentView 与 totals 获取订单明细与准确金额。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId', 'docType'],
      properties: {
        orderId: ID_PROP,
        docType: { type: 'string', enum: ['quotation', 'proforma', 'contract', 'commercial', 'packing'] },
      },
    },
  },
  {
    name: 'vela_products_search',
    module: 'products',
    access: 'read',
    label: '搜索产品库',
    description: '按关键词或型号搜索产品库中的品名、SKU、规格、参考价与币种（只读）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['q'],
      properties: {
        q: QUERY_PROP,
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_glossary_search',
    module: 'products',
    access: 'read',
    label: '搜索外贸术语库',
    description: '检索已维护的行业术语和多语种固定译法（只读）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['q'],
      properties: {
        q: QUERY_PROP,
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_kb_search',
    module: 'kb',
    access: 'read',
    label: '检索外贸知识库',
    description: '在指定公司已编译知识库中按类别（fact/rule/asset/price）检索合规业务事实、话术规则与允许发送的素材参考。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'q', 'kind'],
      properties: {
        companyId: ID_PROP,
        q: QUERY_PROP,
        kind: { type: 'string', enum: ['fact', 'rule', 'asset', 'price'] },
        limit: { type: 'integer', minimum: 1, maximum: 5, default: 5 },
      },
    },
  },
  {
    name: 'vela_crm_propose',
    module: 'crm',
    access: 'propose',
    label: '提交 CRM 更新提案',
    description: '将 1–10 条 CRM 变更建议（新增跟进、更新需求画像、关联已有标签、调整 S1–S5 商机阶段）提交到「需要你」等待人工一键批准后原子落库。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['reason', 'changes'],
      properties: {
        reason: { type: 'string', minLength: 1, maxLength: 400 },
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'customerId'],
            properties: {
              kind: { type: 'string', enum: ['followup', 'profile', 'tag', 'stage'] },
              customerId: ID_PROP,
              summary: { type: 'string', minLength: 1, maxLength: 400 },
              detail: { type: 'string', maxLength: 1200 },
              needs: { type: 'string', maxLength: 400 },
              cityPort: { type: 'string', maxLength: 400 },
              cycle: { type: 'string', maxLength: 400 },
              nextAction: { type: 'string', maxLength: 400 },
              nextFollowup: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
              tagId: ID_PROP,
              opportunityId: ID_PROP,
              stage: { type: 'string', enum: ['S1', 'S2', 'S3', 'S4', 'S5'] },
              evidence: EVIDENCE_REFS_PROP,
            },
          },
        },
      },
    },
  },
  {
    name: 'vela_reply_propose',
    module: 'chat',
    access: 'propose',
    label: '生成待审核回复草稿',
    description: '针对一条已到期的 10 分钟未回复提醒，写入带中文对照与证据引用的待确认回复草稿（绝不绕过人工直接发送）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['reminderId', 'text', 'language'],
      properties: {
        reminderId: UUID_PROP,
        text: { type: 'string', minLength: 1, maxLength: 800 },
        language: { type: 'string', minLength: 2, maxLength: 12 },
        zhReference: { type: 'string', maxLength: 800 },
        evidence: EVIDENCE_REFS_PROP,
      },
    },
  },
  {
    name: 'vela_orders_prefill_request',
    module: 'orders',
    access: 'propose',
    label: '建议启动报价预填',
    description: '向「需要你」提交一条报价单/PI 预填启动建议，由人工点击后走既有 order_prefill 核对流程。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['threadId', 'companyId', 'reason'],
      properties: {
        threadId: UUID_PROP,
        companyId: ID_PROP,
        reason: { type: 'string', minLength: 1, maxLength: 400 },
        evidence: EVIDENCE_REFS_PROP,
      },
    },
  },
  {
    name: 'vela_decision_propose',
    module: 'decisions',
    access: 'propose',
    label: '提交待人工决策事项',
    description: '向「需要你」提交一条需要业务员判断的非自动执行事项（如客户异常、需核价跟进或风控提示）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['topic', 'summary'],
      properties: {
        topic: { type: 'string', minLength: 1, maxLength: 100 },
        summary: { type: 'string', minLength: 1, maxLength: 600 },
        severity: { type: 'string', enum: ['info', 'warn', 'high'], default: 'info' },
        evidence: EVIDENCE_REFS_PROP,
      },
    },
  },
];

export const VELA_CORE_TOOL_BY_NAME: Readonly<Record<VelaCoreToolName, VelaCoreToolDefinition>> = Object.fromEntries(
  VELA_CORE_TOOL_DEFINITIONS.map(def => [def.name, def]),
) as Record<VelaCoreToolName, VelaCoreToolDefinition>;

export function isVelaCoreToolName(raw: unknown): raw is VelaCoreToolName {
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(VELA_CORE_TOOL_BY_NAME, raw);
}

export const VELA_BROWSER_TOOL_NAMES = [
  'vela_browser_spaces',
  'vela_browser_open',
  'vela_browser_snapshot',
  'vela_browser_batch',
  'vela_browser_screenshot',
  'vela_browser_close',
  'vela_browser_chat_reply',
] as const;

export type VelaBrowserToolName = (typeof VELA_BROWSER_TOOL_NAMES)[number];

export interface VelaBrowserToolDefinition {
  name: VelaBrowserToolName;
  module: 'browser';
  access: 'read' | 'action';
  label: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const VELA_BROWSER_TOOL_DEFINITIONS: readonly VelaBrowserToolDefinition[] = [
  {
    name: 'vela_browser_spaces',
    module: 'browser',
    access: 'read',
    label: '查看 Vela 浏览器空间',
    description: '列出当前已打开的 Vela 浏览器任务空间、页面标签与人工接管状态。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'vela_browser_open',
    module: 'browser',
    access: 'action',
    label: '打开 Vela 浏览器',
    description: '在持久化登录态的 Vela 内置浏览器任务空间中打开或复用页面并导航到目标网址，返回带 @eN 引用的紧凑交互快照。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        space: { type: 'string', minLength: 1, maxLength: 64, default: 'default' },
        url: { type: 'string', minLength: 4, maxLength: 2048 },
        label: { type: 'string', pattern: '^p\\d{1,3}$' },
        visible: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'vela_browser_snapshot',
    module: 'browser',
    access: 'read',
    label: '读取页面快照',
    description: '读取指定页面的紧凑 DOM/ARIA 交互快照（支持 delta 增量模式以大幅节省上下文）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        space: { type: 'string', minLength: 1, maxLength: 64, default: 'default' },
        page: { type: 'string', pattern: '^p\\d{1,3}$' },
        delta: { type: 'boolean', default: true },
        scopeSelector: { type: 'string', maxLength: 240 },
      },
    },
  },
  {
    name: 'vela_browser_batch',
    module: 'browser',
    access: 'action',
    label: '批量操作网页',
    description: '在单轮内顺序执行 1–12 个网页操作步骤（goto/click/fill/press/scroll/wait/extract/snapshot/screenshot），并自动返回增量快照。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['steps'],
      properties: {
        space: { type: 'string', minLength: 1, maxLength: 64, default: 'default' },
        page: { type: 'string', pattern: '^p\\d{1,3}$' },
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['action'],
            properties: {
              action: { type: 'string', enum: ['goto', 'click', 'fill', 'press', 'scroll', 'wait', 'extract', 'snapshot', 'screenshot'] },
              url: { type: 'string', maxLength: 2048 },
              target: { type: 'string', maxLength: 400 },
              value: { type: 'string', maxLength: 4000 },
              key: { type: 'string', maxLength: 32 },
              deltaY: { type: 'integer', minimum: -3000, maximum: 3000 },
              ms: { type: 'integer', minimum: 50, maximum: 8000 },
              settleMs: { type: 'integer', minimum: 50, maximum: 1000 },
              delta: { type: 'boolean' },
              scopeSelector: { type: 'string', maxLength: 240 },
            },
          },
        },
      },
    },
  },
  {
    name: 'vela_browser_screenshot',
    module: 'browser',
    access: 'read',
    label: '截取网页画面',
    description: '仅在需要视觉核对排版或图片时截取当前页面 PNG 保存到 Bot 工作目录。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        space: { type: 'string', minLength: 1, maxLength: 64, default: 'default' },
        page: { type: 'string', pattern: '^p\\d{1,3}$' },
      },
    },
  },
  {
    name: 'vela_browser_close',
    module: 'browser',
    access: 'action',
    label: '关闭浏览器空间',
    description: '任务完成后关闭指定 Vela 浏览器任务空间并释放窗口（持久化登录态保留）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        space: { type: 'string', minLength: 1, maxLength: 64, default: 'default' },
      },
    },
  },
  {
    name: 'vela_browser_chat_reply',
    module: 'browser',
    access: 'action',
    label: '浏览器交互回复聊天',
    description: '在显式授权的聊天视图附着模式下，先严格核对 waJid 与 peerJid 一致且输入框无草稿，再通过原生浏览器输入与发送按钮交互发出低风险兜底回复（遇价格/收款/冷却期自动拦截）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['accountId', 'platform', 'waJid', 'peerJid', 'text'],
      properties: {
        accountId: UUID_PROP,
        platform: { type: 'string', enum: ['whatsapp', 'zalo', 'meta'] },
        waJid: { type: 'string', minLength: 3, maxLength: 180 },
        peerJid: { type: 'string', minLength: 3, maxLength: 180 },
        text: { type: 'string', minLength: 1, maxLength: 1200 },
      },
    },
  },
];

export const VELA_BROWSER_TOOL_BY_NAME: Readonly<Record<VelaBrowserToolName, VelaBrowserToolDefinition>> = Object.fromEntries(
  VELA_BROWSER_TOOL_DEFINITIONS.map(def => [def.name, def]),
) as Record<VelaBrowserToolName, VelaBrowserToolDefinition>;

export function isVelaBrowserToolName(raw: unknown): raw is VelaBrowserToolName {
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(VELA_BROWSER_TOOL_BY_NAME, raw);
}

export function formatVelaToolLabel(name: string): string {
  if (isVelaCoreToolName(name)) return VELA_CORE_TOOL_BY_NAME[name].label;
  if (isVelaBrowserToolName(name)) return VELA_BROWSER_TOOL_BY_NAME[name].label;
  return `调用工具 ${name}`;
}

export interface VelaCoreToolEnvelope<T = unknown> {
  v: 1;
  trust: 'trusted_structured' | 'untrusted_external_content';
  source?: Record<string, string | number | boolean | null>;
  data: T;
  truncated?: boolean;
  omitted?: number;
  nextCursor?: string | null;
}

export function wrapUntrustedToolResult<T>(
  data: T,
  meta: {
    source?: Record<string, string | number | boolean | null>;
    truncated?: boolean;
    omitted?: number;
    nextCursor?: string | null;
  } = {},
): VelaCoreToolEnvelope<T> {
  return {
    v: 1,
    trust: 'untrusted_external_content',
    ...(meta.source ? { source: meta.source } : {}),
    data,
    truncated: Boolean(meta.truncated),
    ...(meta.omitted ? { omitted: meta.omitted } : {}),
    nextCursor: meta.nextCursor ?? null,
  };
}
