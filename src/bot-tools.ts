/**
 * Shared contract for Vela's built-in `vela-core` middle-platform MCP & API Tool Loop.
 * Zero runtime dependencies: imported by server, desktop main/stdio shim, and frontend.
 */
import type { BotCoreModuleKey } from './bot-grants.ts';
import { DOSSIER_DIMENSIONS, EVIDENCE_SOURCES, PROSPECT_ADDRESS_KINDS, PROSPECT_MAPS_VERDICTS,
  PROSPECT_SOURCES } from './prospect-types.ts';

export const VELA_CORE_SERVER_NAME = 'vela-core' as const;
export const VELA_CORE_MAX_ARGS_BYTES = 16_384;
export const VELA_CORE_MAX_WRITE_ARGS_BYTES = 131_072;
export const VELA_CORE_MAX_PROPOSE_BYTES = 16_384;
export const VELA_CORE_MAX_RESULT_BYTES = 65_536;
export const VELA_CORE_MAX_ENVELOPE_BYTES = 80_000;
export const VELA_CORE_MAX_TURN_BYTES = 512_000;
export const VELA_CORE_MAX_TURN_CALLS = 64;
export const VELA_CORE_MAX_API_ROUNDS = 24;
export const VELA_CORE_MAX_FRAME_BYTES = 327_680;
export const VELA_CORE_HTTP_TIMEOUT_MS = 20_000;

export type VelaCoreMutationScope =
  | 'workspace'
  | 'prospecting'
  | 'crm'
  | 'kb'
  | 'chat'
  | 'bots'
  | 'settings'
  | 'exports'
  | 'shares';

export interface VelaCoreToolReceipt {
  opId: string;
  tool: string;
  status: 'preview' | 'proposed' | 'committed' | 'queued' | 'failed' | 'unknown';
  created?: number;
  updated?: number;
  unchanged?: number;
  ids?: string[];
  conflicts?: { row?: number; id?: string; reason: string; currentVersion?: number }[];
  retryable?: boolean;
  mutatedScopes?: VelaCoreMutationScope[];
  workspaceRevision?: number;
  versions?: Record<string, number>;
  message?: string;
}

export const VELA_CORE_READ_TOOLS = [
  'vela_prospect_summary',
  'vela_overview_get',
  'vela_chat_list_accounts',
  'vela_chat_list_threads',
  'vela_chat_get_messages',
  'vela_chat_list_due_reminders',
  'vela_crm_list_customers',
  'vela_crm_get_customer',
  'vela_crm_timeline',
  'vela_crm_analytics',
  'vela_crm_list_tags',
  'vela_orders_list',
  'vela_order_get',
  'vela_order_document',
  'vela_products_search',
  'vela_products_list',
  'vela_product_get',
  'vela_glossary_search',
  'vela_glossary_list',
  'vela_companies_list',
  'vela_company_get',
  'vela_templates_list',
  'vela_template_get',
  'vela_kb_search',
  'vela_kb_workspace',
  'vela_kb_export',
  'vela_bot_get_self',
  'vela_settings_get',
] as const;

export const VELA_CORE_WRITE_TOOLS = [
  'vela_prospect_save_research',
  'vela_prospect_ingest_candidates',
  'vela_prospect_add_evidence',
  'vela_prospect_save_draft',
  'vela_crm_upsert_customers',
  'vela_crm_update_customer',
  'vela_crm_manage_opportunity',
  'vela_crm_record_event',
  'vela_crm_manage_tags',
  'vela_order_create',
  'vela_order_update',
  'vela_order_delete',
  'vela_order_export_pdf',
  'vela_products_upsert',
  'vela_products_delete',
  'vela_glossary_upsert',
  'vela_glossary_delete',
  'vela_company_upsert',
  'vela_company_disable',
  'vela_template_create',
  'vela_template_update',
  'vela_template_publish',
  'vela_template_disable',
  'vela_kb_entry_upsert',
  'vela_kb_entry_delete',
  'vela_kb_quote_rows_upsert',
  'vela_kb_quote_row_delete',
  'vela_kb_company_config_update',
  'vela_kb_assets_upsert',
  'vela_kb_import_preview',
  'vela_kb_import_apply',
  'vela_chat_bind_customer',
  'vela_chat_mark_handled',
  'vela_bot_update_memory',
  'vela_bot_update_soul',
  'vela_settings_update_translation',
  'vela_share_create',
] as const;

export const VELA_CORE_PROPOSE_TOOLS = [
  'vela_crm_propose',
  'vela_reply_propose',
  'vela_orders_prefill_request',
  'vela_decision_propose',
] as const;

export const VELA_CORE_TOOL_NAMES = [
  ...VELA_CORE_READ_TOOLS,
  ...VELA_CORE_WRITE_TOOLS,
  ...VELA_CORE_PROPOSE_TOOLS,
] as const;

export type VelaCoreReadToolName = (typeof VELA_CORE_READ_TOOLS)[number];
export type VelaCoreWriteToolName = (typeof VELA_CORE_WRITE_TOOLS)[number];
export type VelaCoreProposeToolName = (typeof VELA_CORE_PROPOSE_TOOLS)[number];
export type VelaCoreToolName = (typeof VELA_CORE_TOOL_NAMES)[number];

export interface VelaCoreToolDefinition {
  name: VelaCoreToolName;
  module: BotCoreModuleKey | 'decisions';
  access: 'read' | 'propose' | 'write';
  requiresAdmin?: boolean;
  label: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const UUID_PROP = { type: 'string', minLength: 36, maxLength: 36, pattern: '^[0-9a-fA-F-]{36}$' };
const ID_PROP = { type: 'string', minLength: 1, maxLength: 128 };
const QUERY_PROP = { type: 'string', minLength: 1, maxLength: 128 };
const CURSOR_PROP = { type: 'string', minLength: 1, maxLength: 512 };
const ISO_DATE_PROP = { type: 'string', minLength: 10, maxLength: 40 };
const DAY_PROP = { type: 'string', minLength: 10, maxLength: 10, pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const DECIMAL_PROP = { type: 'string', minLength: 1, maxLength: 32, pattern: '^-?\\d+(?:\\.\\d{1,6})?$' };
const LIMIT_PROP = { type: 'integer', minimum: 1, maximum: 50, default: 20 };
const SHORT_TEXT_PROP = { type: 'string', minLength: 0, maxLength: 400 };
const NAME_PROP = { type: 'string', minLength: 1, maxLength: 200 };
const LONG_TEXT_PROP = { type: 'string', minLength: 0, maxLength: 12000 };
const EVIDENCE_REFS_PROP = {
  type: 'array',
  minItems: 1,
  maxItems: 5,
  items: { type: 'string', minLength: 2, maxLength: 40 },
};
const STRING_LIST_PROP = {
  type: 'array',
  minItems: 0,
  maxItems: 50,
  items: { type: 'string', minLength: 1, maxLength: 128 },
};
const DOC_TYPE_ENUM = ['quotation', 'proforma', 'contract', 'commercial', 'packing'] as const;
const LANG_ENUM = ['zh', 'vi', 'en', 'es', 'de', 'fr'] as const;

const ORDER_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    id: ID_PROP,
    libraryId: ID_PROP,
    name: NAME_PROP,
    model: { type: 'string', maxLength: 160 },
    spec: { type: 'string', maxLength: 600 },
    quantity: DECIMAL_PROP,
    unit: { type: 'string', maxLength: 40 },
    price: DECIMAL_PROP,
    hsCode: { type: 'string', maxLength: 40 },
    quoteOnly: { type: 'boolean' },
  },
};

const CRM_UPSERT_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    rowKey: ID_PROP,
    customerId: ID_PROP,
    expectedVersion: { type: 'integer', minimum: 0, maximum: 2147483647 },
    expectedProfileVersion: { type: 'integer', minimum: 0, maximum: 2147483647 },
    name: NAME_PROP,
    contact: { type: 'string', maxLength: 160 },
    phone: { type: 'string', maxLength: 80 },
    email: { type: 'string', maxLength: 160 },
    address: { type: 'string', maxLength: 400 },
    registration: { type: 'string', maxLength: 120 },
    currency: { type: 'string', maxLength: 12 },
    language: { type: 'string', maxLength: 12 },
    note: { type: 'string', maxLength: 1200 },
    disabled: { type: 'boolean' },
    tier: { type: 'string', enum: ['A', 'B', 'C', 'none'] },
    archived: { type: 'boolean' },
    owner: { type: 'string', maxLength: 160 },
    cityPort: { type: 'string', maxLength: 200 },
    cycle: { type: 'string', maxLength: 200 },
    needs: { type: 'string', maxLength: 600 },
    latestSummary: { type: 'string', maxLength: 800 },
    nextAction: { type: 'string', maxLength: 400 },
    nextFollowup: DAY_PROP,
    stage: { type: 'string', enum: ['S1', 'S2', 'S3', 'S4', 'S5'] },
    opportunityTitle: { type: 'string', maxLength: 160 },
    tagIds: STRING_LIST_PROP,
    clearFields: {
      type: 'array',
      minItems: 0,
      maxItems: 20,
      items: { type: 'string', minLength: 1, maxLength: 40 },
    },
  },
};

const text = (maxLength: number, minLength = 0) => ({type:'string',minLength,maxLength});
const record = (properties: Record<string,unknown>, required: string[] = []) =>
  ({type:'object',additionalProperties:false,properties,required});
const list = (items: object, maxItems: number, minItems = 0) => ({type:'array',items,minItems,maxItems});
const source = {url:text(2048,1),excerpt:text(1000,1),lineRef:text(100,1)};
const contactChannels = {email:text(320),phone:text(64),whatsapp:text(64)};
const leadDetails = {
  ...contactChannels,contactPerson:text(120),contactTitle:text(160),country:text(160),
  addresses:list(record({
    id:ID_PROP,kind:{type:'string',enum:PROSPECT_ADDRESS_KINDS},address:text(400,1),country:text(160),
    mapsUrl:text(2048),mapsVerdict:{type:'string',enum:PROSPECT_MAPS_VERDICTS},mapsNote:text(1000),
    mapsReviewedAt:text(50),sourceUrl:text(2048),
  },['id','kind','address','mapsVerdict']),10),
  contacts:list(record({
    id:ID_PROP,name:text(120),title:text(160),...contactChannels,isPrimary:{type:'boolean'},note:text(1000),
  },['id','name']),10),
};

export const VELA_CORE_TOOL_DEFINITIONS: readonly VelaCoreToolDefinition[] = [
  {
    name:'vela_prospect_summary',module:'prospecting',access:'read',label:'查看获客概览',
    description:'返回本人成员范围的获客统计、近期任务、潜客及邮箱绑定摘要。batchId 可限定任务和线索。',
    inputSchema:record({batchId:UUID_PROP,limit:LIMIT_PROP}),
  },
  {
    name:'vela_prospect_save_research',module:'prospecting',access:'write',label:'保存市场调研',
    description:'保存调研简报、地区指标、候选 HS 编码和公开来源。仅填写可核实的原文与数字。',
    inputSchema:record({
      productName:text(160,1),region:text(100),customerProfile:text(300),keywords:list(text(80),20),
      regionMetrics:list(record({region:text(100,1),note:text(1000),demandLevel:text(160),estimatedVolume:text(160),
        priceRange:text(160)},['region','note']),100),
      summary:text(2000),hsCandidates:list(record({code:{...text(10,4),pattern:'^[0-9]{4,10}$'},label:text(160,1)},
        ['code','label']),8),selectedHsCode:text(10,4),sources:list(record(source,Object.keys(source)),12),
    },['productName']),
  },
  {
    name:'vela_prospect_ingest_candidates',module:'prospecting',access:'write',label:'导入获客候选',
    description:'按来源分批导入有原文的候选企业。由 Vela 查重、过滤禁联并返回七类统计及线索编号。',
    inputSchema:record({
      query:text(200,1),sourceMode:{type:'string',enum:PROSPECT_SOURCES},reportId:UUID_PROP,
      candidates:list(record({...source,...leadDetails,companyName:text(160,1),domain:text(256),sourceUrl:text(2048),
        socialLinks:record({linkedin:text(2048),facebook:text(2048),instagram:text(2048),twitter:text(2048)}),
        summary:text(600)},['companyName',...Object.keys(source)]),100,1),
    },['query','candidates']),
  },
  {
    name:'vela_prospect_add_evidence',module:'prospecting',access:'write',label:'补充背调证据',
    description:'写入可追溯的四维证据并重新核验。地图和宏观统计不能证明企业直接进口。',
    inputSchema:record({leadId:UUID_PROP,leadPatch:record({...leadDetails,notes:text(4000),verificationHold:{type:'boolean'}}),
      evidences:list(record({...source,dimensionKey:{type:'string',enum:DOSSIER_DIMENSIONS},
        sourceKind:{type:'string',enum:EVIDENCE_SOURCES},verdict:{type:'string',enum:['supports','contradicts','pending']}},
        ['dimensionKey','sourceKind','verdict',...Object.keys(source)]),32,1),
    },['leadId','evidences']),
  },
  {
    name:'vela_prospect_save_draft',module:'prospecting',access:'write',label:'保存待审开发信',
    description:'仅保存内部草稿，返回八项门禁供人工复核。不会定稿、发送或登记联系。',
    inputSchema:record({leadId:UUID_PROP,senderCompanyId:ID_PROP,currentCompanyId:ID_PROP,recipientName:text(256),
      recipientEmail:text(320),editedSubject:text(500,1),editedBody:text(16000,1),createOnly:{type:'boolean'}},
      ['leadId','editedSubject','editedBody']),
  },

  // ---- overview ----
  {
    name: 'vela_overview_get',
    module: 'overview',
    access: 'read',
    label: '查看生意概览',
    description: '按与页面相同的口径返回指定公司的订单金额统计、阶段分布、待处理订单，以及有权限的 CRM 客户/商机指标与 Bot 待办数。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId'],
      properties: {
        companyId: ID_PROP,
        asOf: DAY_PROP,
        timeZone: { type: 'string', minLength: 1, maxLength: 80 },
      },
    },
  },

  // ---- chat ----
  {
    name: 'vela_chat_list_accounts',
    module: 'chat',
    access: 'read',
    label: '查看聊天账号',
    description: '分页列出当前成员已授权给本 Bot 的 WhatsApp / Zalo / Meta 账号、平台与最近同步时间。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        cursor: CURSOR_PROP,
      },
    },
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
    description: '查询指定已授权账号下已到期或待处理的未回复提醒单聊。',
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
    name: 'vela_chat_bind_customer',
    module: 'chat',
    access: 'write',
    label: '绑定单聊到客户',
    description: '将指定已授权单聊绑定（或改绑）到已有客户档案，按版本校验并记录变更回执。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['accountId', 'threadId', 'customerId'],
      properties: {
        accountId: UUID_PROP,
        threadId: UUID_PROP,
        customerId: ID_PROP,
        expectedBindingEpoch: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },
  {
    name: 'vela_chat_mark_handled',
    module: 'chat',
    access: 'write',
    label: '标记单聊已处理',
    description: '将已授权单聊或其未回复提醒标记为已处理，避免重复提醒。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['accountId', 'threadId'],
      properties: {
        accountId: UUID_PROP,
        threadId: UUID_PROP,
        reminderId: UUID_PROP,
        expectedActivityEpoch: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },
  {
    name: 'vela_reply_propose',
    module: 'chat',
    access: 'propose',
    label: '生成待审核回复草稿',
    description: '传 reminderId 回复已读取的未回复提醒。主动跟进老客时不传 reminderId，改传 threadId 或 customerId，并提供中文对照 zhReference。多条单聊请指定 threadId，公司授权受限且有多家公司时请指定 companyId。主动草稿仅供人工确认，不自动发送。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'language'],
      properties: {
        reminderId: UUID_PROP,
        threadId: UUID_PROP,
        customerId: ID_PROP,
        accountId: UUID_PROP,
        companyId: ID_PROP,
        text: { type: 'string', minLength: 1, maxLength: 800 },
        language: { type: 'string', minLength: 2, maxLength: 12 },
        zhReference: { type: 'string', maxLength: 800 },
        evidence: EVIDENCE_REFS_PROP,
      },
    },
  },

  // ---- crm ----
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
        includeArchived: { type: 'boolean', default: false },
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
    description: '获取单个客户的完整基础资料、CRM 画像、标签、商机列表、关联单聊与当前版本号。',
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
    name: 'vela_crm_list_tags',
    module: 'crm',
    access: 'read',
    label: '查看客户标签目录',
    description: '分页列出 CRM 标签目录及各维度，便于建档或打标时复用已有标签 ID。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        dimension: { type: 'string', enum: ['first_source', 'channel', 'volume', 'role', 'interest', 'concern', 'loss_reason', 'custom'] },
        includeDisabled: { type: 'boolean', default: false },
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_crm_upsert_customers',
    module: 'crm',
    access: 'write',
    label: '批量新建或更新客户',
    description: '在同一事务内原子创建或更新 1–100 位客户（同步基础客户档案、CRM 画像、默认主商机与标签），支持 dryRun 预检与按客户 ID/唯一电话邮箱去重。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        dryRun: { type: 'boolean', default: false },
        batchId: ID_PROP,
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: CRM_UPSERT_ITEM_SCHEMA,
        },
      },
    },
  },
  {
    name: 'vela_crm_update_customer',
    module: 'crm',
    access: 'write',
    label: '更新客户档案与画像',
    description: '直接更新单个客户的基础信息、分档、归档/恢复、负责人、需求画像与下次跟进计划。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['customerId'],
      properties: {
        customerId: ID_PROP,
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        expectedProfileVersion: { type: 'integer', minimum: 0, maximum: 2147483647 },
        name: NAME_PROP,
        contact: { type: 'string', maxLength: 160 },
        phone: { type: 'string', maxLength: 80 },
        email: { type: 'string', maxLength: 160 },
        address: { type: 'string', maxLength: 400 },
        note: { type: 'string', maxLength: 1200 },
        disabled: { type: 'boolean' },
        tier: { type: 'string', enum: ['A', 'B', 'C', 'none'] },
        archived: { type: 'boolean' },
        doNotContact: { type: 'boolean' },
        owner: { type: 'string', maxLength: 160 },
        cityPort: { type: 'string', maxLength: 200 },
        cycle: { type: 'string', maxLength: 200 },
        needs: { type: 'string', maxLength: 600 },
        latestSummary: { type: 'string', maxLength: 800 },
        nextAction: { type: 'string', maxLength: 400 },
        nextFollowup: DAY_PROP,
      },
    },
  },
  {
    name: 'vela_crm_manage_opportunity',
    module: 'crm',
    access: 'write',
    label: '管理客户商机',
    description: '创建、更新阶段/状态、设为主商机或关联订单到客户商机（S1–S5，open/paused/won/lost）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'customerId'],
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'set_primary', 'link_order'] },
        customerId: ID_PROP,
        opportunityId: ID_PROP,
        expectedVersion: { type: 'integer', minimum: 0, maximum: 2147483647 },
        title: { type: 'string', maxLength: 160 },
        stage: { type: 'string', enum: ['S1', 'S2', 'S3', 'S4', 'S5'] },
        status: { type: 'string', enum: ['open', 'paused', 'won', 'lost'] },
        isPrimary: { type: 'boolean' },
        nextAction: { type: 'string', maxLength: 400 },
        nextFollowup: DAY_PROP,
        pausedResumeDate: DAY_PROP,
        lossReasonTagIds: STRING_LIST_PROP,
        orderId: ID_PROP,
      },
    },
  },
  {
    name: 'vela_crm_record_event',
    module: 'crm',
    access: 'write',
    label: '记录客户跟进事件',
    description: '写入客户跟进或活动记录；非聊天来源使用 workspace_shared（不伪造消息证据），聊天总结须提供对应账号与证据。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['customerId', 'kind', 'summary'],
      properties: {
        customerId: ID_PROP,
        opportunityId: ID_PROP,
        kind: { type: 'string', enum: ['followup', 'chat_summary', 'order_link'] },
        visibility: { type: 'string', enum: ['workspace_shared', 'account_scoped'], default: 'workspace_shared' },
        summary: { type: 'string', minLength: 1, maxLength: 400 },
        detail: { type: 'string', maxLength: 2000 },
        channel: { type: 'string', maxLength: 40 },
        occurredAt: ISO_DATE_PROP,
        evidence: EVIDENCE_REFS_PROP,
      },
    },
  },
  {
    name: 'vela_crm_manage_tags',
    module: 'crm',
    access: 'write',
    label: '管理客户标签',
    description: '给客户添加或移除已有标签，或由管理员新建/停用标签定义。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['assign', 'remove', 'create_tag', 'disable_tag'] },
        customerId: ID_PROP,
        opportunityId: ID_PROP,
        tagId: ID_PROP,
        dimension: { type: 'string', enum: ['first_source', 'channel', 'volume', 'role', 'interest', 'concern', 'loss_reason', 'custom'] },
        label: { type: 'string', maxLength: 60 },
        tone: { type: 'string', enum: ['sky', 'indigo', 'amber', 'orange', 'rose', 'emerald', 'violet', 'teal', 'slate'] },
        aliases: { type: 'array', minItems: 0, maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 40 } },
        disabled: { type: 'boolean' },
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
              nextFollowup: DAY_PROP,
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

  // ---- orders ----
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
    name: 'vela_order_get',
    module: 'orders',
    access: 'read',
    label: '查看订单详情',
    description: '读取单个订单的完整字段、产品明细、贸易条款与当前 revision。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId'],
      properties: { orderId: ID_PROP },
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
        docType: { type: 'string', enum: [...DOC_TYPE_ENUM] },
      },
    },
  },
  {
    name: 'vela_order_create',
    module: 'orders',
    access: 'write',
    label: '新建订单',
    description: '基于指定公司与可选客户新建订单记录，自动沿用公司卖方快照与默认单据设置，走服务端统一校验。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId'],
      properties: {
        companyId: ID_PROP,
        customerId: ID_PROP,
        customer: { type: 'string', maxLength: 200 },
        currency: { type: 'string', maxLength: 12 },
        date: DAY_PROP,
        stage: { type: 'string', enum: ['quote', 'deal', 'shipping'] },
        trade: { type: 'string', maxLength: 200 },
        condition: { type: 'string', maxLength: 200 },
        terms: { type: 'string', maxLength: 2000 },
        freight: DECIMAL_PROP,
        discount: DECIMAL_PROP,
        items: { type: 'array', minItems: 0, maxItems: 100, items: ORDER_ITEM_SCHEMA },
      },
    },
  },
  {
    name: 'vela_order_update',
    module: 'orders',
    access: 'write',
    label: '更新订单',
    description: '按 expectedRevision 更新订单基础信息、阶段、贸易条款、运费折扣或产品明细，防止覆盖并发修改。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId', 'expectedRevision'],
      properties: {
        orderId: ID_PROP,
        expectedRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        customer: { type: 'string', maxLength: 200 },
        currency: { type: 'string', maxLength: 12 },
        date: DAY_PROP,
        stage: { type: 'string', enum: ['quote', 'deal', 'shipping'] },
        trade: { type: 'string', maxLength: 200 },
        condition: { type: 'string', maxLength: 200 },
        terms: { type: 'string', maxLength: 2000 },
        freight: DECIMAL_PROP,
        discount: DECIMAL_PROP,
        items: { type: 'array', minItems: 0, maxItems: 100, items: ORDER_ITEM_SCHEMA },
      },
    },
  },
  {
    name: 'vela_order_delete',
    module: 'orders',
    access: 'write',
    label: '删除订单',
    description: '按 expectedRevision 删除指定订单（支持 dryRun 先列出影响范围）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId', 'expectedRevision'],
      properties: {
        orderId: ID_PROP,
        expectedRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        dryRun: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'vela_order_export_pdf',
    module: 'orders',
    access: 'write',
    label: '提交正式 PDF 导出任务',
    description: '沿服务端正式 PDF 队列为指定订单创建导出任务，返回 jobId 与真实队列状态（queued 仅代表已受理）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId', 'docType'],
      properties: {
        orderId: ID_PROP,
        docType: { type: 'string', enum: [...DOC_TYPE_ENUM] },
        language: { type: 'string', enum: [...LANG_ENUM] },
        download: { type: 'boolean', default: false },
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

  // ---- products ----
  {
    name: 'vela_products_search',
    module: 'products',
    access: 'read',
    label: '搜索产品库',
    description: '按关键词或型号搜索产品库中的品名、SKU、规格、参考价与币种。',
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
    name: 'vela_products_list',
    module: 'products',
    access: 'read',
    label: '列出产品库',
    description: '分页列出产品库中的全部启用或全部产品。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        q: QUERY_PROP,
        includeDisabled: { type: 'boolean', default: false },
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_product_get',
    module: 'products',
    access: 'read',
    label: '查看产品详情',
    description: '读取单个产品的完整参数、型号、变体与版本号。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['productId'],
      properties: { productId: ID_PROP },
    },
  },
  {
    name: 'vela_products_upsert',
    module: 'products',
    access: 'write',
    label: '新建或批量更新产品',
    description: '单条或批量（1–50）新增/更新产品库条目，不反写历史订单快照。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        dryRun: { type: 'boolean', default: false },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            properties: {
              id: ID_PROP,
              expectedVersion: { type: 'integer', minimum: 0, maximum: 2147483647 },
              name: NAME_PROP,
              model: { type: 'string', maxLength: 160 },
              unit: { type: 'string', maxLength: 40 },
              price: DECIMAL_PROP,
              hsCode: { type: 'string', maxLength: 40 },
              owner: { type: 'string', maxLength: 120 },
              disabled: { type: 'boolean' },
              params: {
                type: 'array',
                minItems: 0,
                maxItems: 40,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['name', 'value'],
                  properties: {
                    id: ID_PROP,
                    name: { type: 'string', minLength: 1, maxLength: 120 },
                    value: { type: 'string', maxLength: 400 },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  {
    name: 'vela_products_delete',
    module: 'products',
    access: 'write',
    label: '停用或删除产品',
    description: '按稳定 ID 停用（已被订单引用时优先停用）或删除产品。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['productId'],
      properties: {
        productId: ID_PROP,
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        expectedVersion: { type: 'integer', minimum: 0, maximum: 2147483647 },
        hardDelete: { type: 'boolean', default: false },
      },
    },
  },

  // ---- glossary ----
  {
    name: 'vela_glossary_search',
    module: 'glossary',
    access: 'read',
    label: '搜索外贸术语库',
    description: '检索已维护的行业术语和多语种固定译法。',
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
    name: 'vela_glossary_list',
    module: 'glossary',
    access: 'read',
    label: '列出外贸术语库',
    description: '按范围、语言或关键词分页列出外贸术语与固定译文。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scope: { type: 'string', enum: ['general', 'company', 'customer'] },
        target: ID_PROP,
        lang: { type: 'string', enum: ['vi', 'en', 'es', 'de', 'fr'] },
        q: QUERY_PROP,
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_glossary_upsert',
    module: 'glossary',
    access: 'write',
    label: '新建或批量更新术语',
    description: '单条或批量更新术语库并沿用服务端数字一致性保护校验，维护术语版本号。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['source', 'targetText', 'lang'],
            properties: {
              id: ID_PROP,
              scope: { type: 'string', enum: ['general', 'company', 'customer'], default: 'general' },
              target: ID_PROP,
              lang: { type: 'string', enum: ['vi', 'en', 'es', 'de', 'fr'] },
              source: { type: 'string', minLength: 1, maxLength: 300 },
              targetText: { type: 'string', minLength: 1, maxLength: 400 },
              note: SHORT_TEXT_PROP,
            },
          },
        },
      },
    },
  },
  {
    name: 'vela_glossary_delete',
    module: 'glossary',
    access: 'write',
    label: '删除术语',
    description: '按稳定 ID 删除术语条目并递增术语版本号。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['entryId'],
      properties: {
        entryId: ID_PROP,
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },

  // ---- companies ----
  {
    name: 'vela_companies_list',
    module: 'companies',
    access: 'read',
    label: '查看公司资料列表',
    description: '分页列出已授权的卖方公司档案与默认单据设置。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        includeDisabled: { type: 'boolean', default: false },
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_company_get',
    module: 'companies',
    access: 'read',
    label: '查看公司资料详情',
    description: '读取指定公司的中英文/越文资料、联系信息与默认条款（不含密钥）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId'],
      properties: { companyId: ID_PROP },
    },
  },
  {
    name: 'vela_company_upsert',
    module: 'companies',
    access: 'write',
    requiresAdmin: true,
    label: '新建或更新公司资料',
    description: '仅管理员可执行：创建或更新公司档案，仅影响新建订单来源，不改动已有订单快照。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        id: ID_PROP,
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        name: NAME_PROP,
        address: { type: 'string', maxLength: 400 },
        nameEn: { type: 'string', maxLength: 200 },
        addressEn: { type: 'string', maxLength: 400 },
        nameVi: { type: 'string', maxLength: 200 },
        addressVi: { type: 'string', maxLength: 400 },
        contact: { type: 'string', maxLength: 160 },
        phone: { type: 'string', maxLength: 80 },
        zalo: { type: 'string', maxLength: 80 },
        whatsapp: { type: 'string', maxLength: 80 },
        email: { type: 'string', maxLength: 160 },
        registration: { type: 'string', maxLength: 160 },
        partner: { type: 'string', maxLength: 200 },
        partnerAddress: { type: 'string', maxLength: 400 },
        language: { type: 'string', enum: [...LANG_ENUM] },
        layout: { type: 'string', enum: ['formal', 'dongming'] },
        accent: { type: 'string', maxLength: 20 },
      },
    },
  },
  {
    name: 'vela_company_disable',
    module: 'companies',
    access: 'write',
    requiresAdmin: true,
    label: '停用或启用公司资料',
    description: '仅管理员可执行：停用或恢复公司档案（不删除已有订单与归属）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'disabled'],
      properties: {
        companyId: ID_PROP,
        disabled: { type: 'boolean' },
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },

  // ---- templates ----
  {
    name: 'vela_templates_list',
    module: 'templates',
    access: 'read',
    label: '查看单证模板列表',
    description: '分页列出指定公司或全部已授权公司的单证模板及版本。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        companyId: ID_PROP,
        includeDisabled: { type: 'boolean', default: false },
        limit: LIMIT_PROP,
        cursor: CURSOR_PROP,
      },
    },
  },
  {
    name: 'vela_template_get',
    module: 'templates',
    access: 'read',
    label: '查看单证模板详情',
    description: '读取单个单证模板的标题、栏目、条款与修订版本。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['templateId'],
      properties: { templateId: ID_PROP },
    },
  },
  {
    name: 'vela_template_create',
    module: 'templates',
    access: 'write',
    requiresAdmin: true,
    label: '新建单证模板草稿',
    description: '仅管理员可执行：在指定公司下创建新的单证模板草稿（不影响旧订单快照）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'name'],
      properties: {
        companyId: ID_PROP,
        name: NAME_PROP,
        layout: { type: 'string', enum: ['formal', 'dongming'] },
        language: { type: 'string', enum: [...LANG_ENUM] },
        paper: { type: 'string', enum: ['portrait', 'landscape'] },
        accent: { type: 'string', maxLength: 20 },
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },
  {
    name: 'vela_template_update',
    module: 'templates',
    access: 'write',
    requiresAdmin: true,
    label: '更新单证模板',
    description: '仅管理员可执行：按模板修订号更新模板标题、配色、默认条款或纸张方向。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['templateId', 'expectedRevision'],
      properties: {
        templateId: ID_PROP,
        expectedRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        name: NAME_PROP,
        layout: { type: 'string', enum: ['formal', 'dongming'] },
        language: { type: 'string', enum: [...LANG_ENUM] },
        paper: { type: 'string', enum: ['portrait', 'landscape'] },
        accent: { type: 'string', maxLength: 20 },
        incoterm: { type: 'string', maxLength: 160 },
        payment: { type: 'string', maxLength: 300 },
        leadTime: { type: 'string', maxLength: 200 },
      },
    },
  },
  {
    name: 'vela_template_publish',
    module: 'templates',
    access: 'write',
    requiresAdmin: true,
    label: '发布并设为公司默认模板',
    description: '仅管理员可执行：发布模板并设为所属公司的新单默认模板。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['templateId', 'expectedRevision'],
      properties: {
        templateId: ID_PROP,
        expectedRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        setDefault: { type: 'boolean', default: true },
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },
  {
    name: 'vela_template_disable',
    module: 'templates',
    access: 'write',
    requiresAdmin: true,
    label: '停用或启用单证模板',
    description: '仅管理员可执行：停用或恢复单证模板（已冻结的历史版本保持可读）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['templateId', 'disabled', 'expectedRevision'],
      properties: {
        templateId: ID_PROP,
        disabled: { type: 'boolean' },
        expectedRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        baseRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },

  // ---- kb ----
  {
    name: 'vela_kb_search',
    module: 'kb',
    access: 'read',
    label: '检索外贸知识库',
    description: '在指定公司已编译知识库中按类别（fact/rule/asset/price）检索合规业务事实、话术规则与报价参考（内部授权模式下可读完整报价与规则，对外发送仍受策略约束）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'q', 'kind'],
      properties: {
        companyId: ID_PROP,
        q: QUERY_PROP,
        kind: { type: 'string', enum: ['fact', 'rule', 'asset', 'price'] },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      },
    },
  },
  {
    name: 'vela_kb_workspace',
    module: 'kb',
    access: 'read',
    label: '查看知识库工作区',
    description: '读取指定公司的知识库版本、条目概要、报价行数与素材清单。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId'],
      properties: { companyId: ID_PROP },
    },
  },
  {
    name: 'vela_kb_export',
    module: 'kb',
    access: 'read',
    label: '导出知识库快照',
    description: '导出指定公司受权限约束的知识库结构化摘要或 Markdown 文本快照。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId'],
      properties: {
        companyId: ID_PROP,
        format: { type: 'string', enum: ['json', 'markdown'], default: 'json' },
      },
    },
  },
  {
    name: 'vela_kb_entry_upsert',
    module: 'kb',
    access: 'write',
    requiresAdmin: true,
    label: '新增或更新知识库条目',
    description: '仅管理员可执行：创建或编辑公司知识库条目（fact/rule/case 等），按公司 revision 加锁。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'title', 'body', 'kind'],
      properties: {
        companyId: ID_PROP,
        entryId: ID_PROP,
        expectedKbRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        kind: { type: 'string', enum: ['fact', 'rule', 'faq', 'playbook', 'case'] },
        title: NAME_PROP,
        body: LONG_TEXT_PROP,
        tags: STRING_LIST_PROP,
        status: { type: 'string', enum: ['active', 'draft', 'archived'] },
      },
    },
  },
  {
    name: 'vela_kb_entry_delete',
    module: 'kb',
    access: 'write',
    requiresAdmin: true,
    label: '删除知识库条目',
    description: '仅管理员可执行：按 ID 删除公司知识库条目。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'entryId'],
      properties: {
        companyId: ID_PROP,
        entryId: ID_PROP,
        expectedKbRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },
  {
    name: 'vela_kb_quote_rows_upsert',
    module: 'kb',
    access: 'write',
    requiresAdmin: true,
    label: '新增或批量更新知识库报价行',
    description: '仅管理员可执行：单条或批量（1–50）维护公司知识库标准报价行，价格使用十进制字符串。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'rows'],
      properties: {
        companyId: ID_PROP,
        expectedKbRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        rows: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['productName'],
            properties: {
              id: ID_PROP,
              productName: NAME_PROP,
              sku: { type: 'string', maxLength: 120 },
              spec: { type: 'string', maxLength: 400 },
              unit: { type: 'string', maxLength: 40 },
              costCny: DECIMAL_PROP,
              priceUsd: DECIMAL_PROP,
              moq: { type: 'string', maxLength: 80 },
              note: SHORT_TEXT_PROP,
            },
          },
        },
      },
    },
  },
  {
    name: 'vela_kb_quote_row_delete',
    module: 'kb',
    access: 'write',
    requiresAdmin: true,
    label: '删除知识库报价行',
    description: '仅管理员可执行：按 ID 删除知识库报价行。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'rowId'],
      properties: {
        companyId: ID_PROP,
        rowId: ID_PROP,
        expectedKbRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
    },
  },
  {
    name: 'vela_kb_company_config_update',
    module: 'kb',
    access: 'write',
    requiresAdmin: true,
    label: '更新知识库公司配置',
    description: '仅管理员可执行：更新知识库汇率、加价策略或回复规范配置（不含密钥）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId'],
      properties: {
        companyId: ID_PROP,
        expectedKbRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        usdRate: DECIMAL_PROP,
        markupPct: DECIMAL_PROP,
        pricingNote: SHORT_TEXT_PROP,
        replyTone: SHORT_TEXT_PROP,
      },
    },
  },
  {
    name: 'vela_kb_assets_upsert',
    module: 'kb',
    access: 'write',
    requiresAdmin: true,
    label: '更新知识库素材元数据',
    description: '仅管理员可执行：登记或更新素材标题、说明与外发策略（allow/review/never）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'items'],
      properties: {
        companyId: ID_PROP,
        expectedKbRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title'],
            properties: {
              id: ID_PROP,
              title: NAME_PROP,
              filename: { type: 'string', maxLength: 200 },
              sendPolicy: { type: 'string', enum: ['allow', 'review', 'never'] },
              cautionNote: SHORT_TEXT_PROP,
            },
          },
        },
      },
    },
  },
  {
    name: 'vela_kb_import_preview',
    module: 'kb',
    access: 'write',
    requiresAdmin: true,
    label: '预览知识库导入',
    description: '仅管理员可执行：校验拟导入的知识库条目与报价行并返回预计新增/更新/冲突汇总，不落库。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'content'],
      properties: {
        companyId: ID_PROP,
        kind: { type: 'string', enum: ['entries', 'quote_rows'], default: 'entries' },
        content: { type: 'string', minLength: 1, maxLength: 60000 },
      },
    },
  },
  {
    name: 'vela_kb_import_apply',
    module: 'kb',
    access: 'write',
    requiresAdmin: true,
    label: '确认应用知识库导入',
    description: '仅管理员可执行：按预览摘要与预期版本原子写入知识库条目或报价行。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['companyId', 'content'],
      properties: {
        companyId: ID_PROP,
        kind: { type: 'string', enum: ['entries', 'quote_rows'], default: 'entries' },
        expectedKbRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
        content: { type: 'string', minLength: 1, maxLength: 60000 },
      },
    },
  },

  // ---- settings / self / shares ----
  {
    name: 'vela_bot_get_self',
    module: 'settings',
    access: 'read',
    label: '查看当前 Bot 配置与记忆',
    description: '读取本 Bot 的名称、人设（soul）、记忆（memory）、版本号与生效权限摘要。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'vela_bot_update_memory',
    module: 'settings',
    access: 'write',
    label: '更新 Bot 记忆',
    description: '按 expectedDocRevision 通过版本历史安全更新本 Bot 的 memory 文档（建议作为本轮最后一个写操作）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['expectedDocRevision', 'body'],
      properties: {
        expectedDocRevision: { type: 'integer', minimum: 1, maximum: 2147483647 },
        body: LONG_TEXT_PROP,
        reason: SHORT_TEXT_PROP,
      },
    },
  },
  {
    name: 'vela_bot_update_soul',
    module: 'settings',
    access: 'write',
    label: '更新 Bot 人设',
    description: '按 expectedDocRevision 通过版本历史安全更新本 Bot 的 soul 人设文档（建议作为本轮最后一个写操作）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['expectedDocRevision', 'body'],
      properties: {
        expectedDocRevision: { type: 'integer', minimum: 1, maximum: 2147483647 },
        body: LONG_TEXT_PROP,
        reason: SHORT_TEXT_PROP,
      },
    },
  },
  {
    name: 'vela_settings_get',
    module: 'settings',
    access: 'read',
    label: '查看系统非敏感设置',
    description: '读取当前工作区的非敏感翻译与偏好设置（绝不返回 API Key、密码或设备证明）。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'vela_settings_update_translation',
    module: 'settings',
    access: 'write',
    requiresAdmin: true,
    label: '更新翻译偏好设置',
    description: '仅管理员可执行：更新非秘密翻译选项（如默认语言、提供商、开关），拒绝修改任何密钥字段。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        defaultTargetLang: { type: 'string', enum: [...LANG_ENUM] },
        provider: { type: 'string', enum: ['qwen', 'openai', 'gemini'] },
        autoTranslateInbound: { type: 'boolean' },
      },
    },
  },
  {
    name: 'vela_share_create',
    module: 'settings',
    access: 'write',
    label: '创建订单分享链接',
    description: '需同时具备 settings 与 orders 权限且明确传入 confirmed=true，为指定订单单据生成受控分享链接。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId', 'docType', 'confirmed'],
      properties: {
        orderId: ID_PROP,
        docType: { type: 'string', enum: [...DOC_TYPE_ENUM] },
        language: { type: 'string', enum: [...LANG_ENUM] },
        expiresInDays: { type: 'integer', minimum: 1, maximum: 90, default: 7 },
        confirmed: { type: 'boolean' },
      },
    },
  },

  // ---- decisions ----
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
