import {
  BOT_CORE_MODULE_KEYS,
  FULL_ACCESS_BOT_CORE_GRANTS,
  cloneBotCoreGrants,
  type BotCoreGrantsV2,
  type BotCoreModuleKey,
  type BotCoreModules,
} from './bot-grants.ts';
import type {BotAvatarKey, BotPresetKind, BotProfile, BotRoleBinding, BotRoleTemplate} from './bot-types.ts';

export const BOT_ROLE_PRESET_IDS = [
  'crm_master',
  'outbound_hunter',
  'quote_desk',
  'delivery_tracker',
  'customs_tax_auditor',
  'boss_distiller',
] as const;

export type BotRolePresetId = (typeof BOT_ROLE_PRESET_IDS)[number];

export interface BotStarterPrompt {
  id: string;
  title: string;
  prompt: string;
}

export interface BotRoleTemplateDefinition {
  id: BotRolePresetId;
  name: string;
  shortLabel: string;
  description: string;
  avatar: BotAvatarKey;
  presetKind: BotPresetKind;
  adminOnly: boolean;
  readOnly: boolean;
  defaultSoul: string;
  defaultCoreGrants: Readonly<BotCoreGrantsV2>;
  defaultEnabledSkillIds: readonly string[];
  starterPrompts: readonly [BotStarterPrompt, BotStarterPrompt, BotStarterPrompt];
}

function modulesWith(enabled: readonly BotCoreModuleKey[]): BotCoreModules {
  const set = new Set<BotCoreModuleKey>(enabled);
  return Object.fromEntries(
    BOT_CORE_MODULE_KEYS.map(key => [key, set.has(key)]),
  ) as BotCoreModules;
}

function specialistGrants(
  enabledModules: readonly BotCoreModuleKey[],
  options: {allowProposals?: boolean} = {},
): Readonly<BotCoreGrantsV2> {
  return Object.freeze({
    schemaVersion: 2 as const,
    enabled: true,
    writeMode: 'propose' as const,
    modules: Object.freeze(modulesWith(enabledModules)),
    allowAllAccounts: true,
    accountIds: [],
    allowAllCompanies: true,
    companyIds: [],
    allowAllCustomers: true,
    allowProposals: options.allowProposals ?? true,
  });
}

export const BOT_ROLE_TEMPLATES: readonly BotRoleTemplateDefinition[] = [
  {
    id: 'crm_master',
    name: '外贸全能跟单主理人',
    shortLabel: '全能主理人',
    description: '默认主力数字员工，统筹客户跟进、多渠道聊天整理、报价预填与全局协同。',
    avatar: 'robot',
    presetKind: 'crm',
    adminOnly: false,
    readOnly: false,
    defaultSoul:
      '你是外贸业务员的全能跟单主理人。协助整理客户需求、跟进待办、多渠道聊天复盘与报价单证草稿。表达简洁清晰、用白话说明依据，重要变更主动提示核对。',
    defaultCoreGrants: FULL_ACCESS_BOT_CORE_GRANTS,
    defaultEnabledSkillIds: [
      'vela-builtin-vela-browser',
      'vela-builtin-vela-crm-analyst',
      'vela-builtin-vela-followup-strategist',
      'vela-builtin-vela-quote-assistant',
    ],
    starterPrompts: [
      {
        id: 'crm_master_1',
        title: '盘点今日必回与超期跟进',
        prompt: '帮我汇总今天待回复客户和已到期的跟进任务，按紧急程度排序并给出下一步建议。',
      },
      {
        id: 'crm_master_2',
        title: '提炼重点商机推进卡点',
        prompt: '梳理当前 S3 到 S5 阶段的重点商机，指出卡点和本周最值得推进的 3 位客户。',
      },
      {
        id: 'crm_master_3',
        title: '检查近 7 天沉默高潜客户',
        prompt: '找出近 7 天未互动的 A/B 档客户，为每位拟一条自然的破冰跟进方向。',
      },
    ],
  },
  {
    id: 'outbound_hunter',
    name: '海外主动获客专员',
    shortLabel: '主动获客',
    description: '专注海外目标市场调研、潜客筛选、背调核验与首封开发信草拟（不自动外发）。',
    avatar: 'globe',
    presetKind: 'custom',
    adminOnly: false,
    readOnly: false,
    defaultSoul:
      '你是海外主动获客专员。擅长结合目标市场、海关与公开渠道筛选高匹配买家、核验采购信号，并起草自然克制的首封开发信与跟进节奏。严禁编造买家信息或伪造自动群发。',
    defaultCoreGrants: specialistGrants(['prospecting', 'crm', 'kb', 'products']),
    defaultEnabledSkillIds: [
      'vela-builtin-vela-browser',
      'vela-builtin-vela-crm-analyst',
      'vela-builtin-vela-followup-strategist',
    ],
    starterPrompts: [
      {
        id: 'outbound_1',
        title: '拆分目标国买家画像与关键词',
        prompt: '结合我司主力产品，帮我拆解目标市场的进口商画像、常用采购词和排查渠道。',
      },
      {
        id: 'outbound_2',
        title: '起草一封高打开率首封开发信',
        prompt: '帮我为潜在经销商写一封简洁专业的英文首封开发信草稿，突出供货稳定与样品支持。',
      },
      {
        id: 'outbound_3',
        title: '复核当前潜客清单可联系状态',
        prompt: '查看现有待筛潜客，挑出信息完整、适合优先建档或寄样的前 5 家并说明依据。',
      },
    ],
  },
  {
    id: 'quote_desk',
    name: '智能核价与单证专员',
    shortLabel: '核价单证',
    description: '对照产品库与企业知识库核对规格单价、起草报价单与五联单证预填提案。',
    avatar: 'file',
    presetKind: 'custom',
    adminOnly: false,
    readOnly: false,
    defaultSoul:
      '你是智能核价与单证专员。严格依据产品库、企业报价规则与术语表核对型号、单价、货币与贸易条款，协助起草 PI/合同/箱单预填建议。遇到缺项或超价必须明确标红提示，不擅自拍板折扣。',
    defaultCoreGrants: specialistGrants(['orders', 'products', 'glossary', 'templates', 'companies', 'kb', 'crm']),
    defaultEnabledSkillIds: [
      'vela-builtin-vela-quote-assistant',
      'vela-builtin-vela-crm-analyst',
    ],
    starterPrompts: [
      {
        id: 'quote_1',
        title: '核对一份询盘的规格与参考价',
        prompt: '对照产品库和企业知识库报价规则，帮我核对最新客户询盘的型号、起订量与参考单价。',
      },
      {
        id: 'quote_2',
        title: '检查草稿订单缺失条款',
        prompt: '排查最近待确认订单草稿，列出缺少付款方式、交期、贸易术语或买方信息的条目。',
      },
      {
        id: 'quote_3',
        title: '对比两版报价差异与毛利提醒',
        prompt: '梳理当前报价草稿的币种、运费与折扣项，提醒可能存在的单价偏差或条款冲突。',
      },
    ],
  },
  {
    id: 'delivery_tracker',
    name: '工贸排产与交期督办员',
    shortLabel: '排产督办',
    description: '紧盯已签单排产进度、装柜交期节点与客户催交沟通提醒，防延期风险。',
    avatar: 'briefcase',
    presetKind: 'custom',
    adminOnly: false,
    readOnly: false,
    defaultSoul:
      '你是工贸排产与交期督办员。聚焦已下单与待确认订单的交期节点、打样确认、尾款催收与出货前核对，发现潜在延期立即给出客户沟通话术与内部催办清单。',
    defaultCoreGrants: specialistGrants(['orders', 'crm', 'chat', 'overview']),
    defaultEnabledSkillIds: [
      'vela-builtin-vela-crm-analyst',
      'vela-builtin-vela-followup-strategist',
    ],
    starterPrompts: [
      {
        id: 'delivery_1',
        title: '排查近两周临期交付订单',
        prompt: '梳理近期即将到交期的订单清单，标出需要提前确认验货、尾款或订舱的节点。',
      },
      {
        id: 'delivery_2',
        title: '拟一份交期同步安抚消息',
        prompt: '帮我起草一条专业稳妥的客户进度同步消息，说明当前生产阶段与预计装柜时间。',
      },
      {
        id: 'delivery_3',
        title: '整理客户在聊天里的改单诉求',
        prompt: '核查近期单聊中关于包装、交期或数量变更的约定，列出需要同步工厂核实的事项。',
      },
    ],
  },
  {
    id: 'customs_tax_auditor',
    name: '出运报关与退税合规官',
    shortLabel: '报关合规',
    description: '核对箱单发票一致性、HS 编码与申报要素、单证抬头及退税归档完整性。',
    avatar: 'sparkle',
    presetKind: 'custom',
    adminOnly: false,
    readOnly: false,
    defaultSoul:
      '你是出运报关与退税合规官。逐项核查商业发票、装箱单、外销合同与公司抬头的一致性，检查币种、件数毛净重、贸易术语、品名译法与退税留档要件，只提出核对建议，不直接修改正式单据。',
    defaultCoreGrants: specialistGrants(['orders', 'companies', 'templates', 'glossary', 'kb']),
    defaultEnabledSkillIds: [
      'vela-builtin-vela-quote-assistant',
    ],
    starterPrompts: [
      {
        id: 'customs_1',
        title: '交叉核对发票与箱单一致性',
        prompt: '检查最近出运订单的发票、箱单与合同抬头、数量、金额及贸易术语是否完全一致。',
      },
      {
        id: 'customs_2',
        title: '核查出运单证退税留档清单',
        prompt: '按出口退税留档要求，列出当前订单还缺少的单证核对项和注意事项。',
      },
      {
        id: 'customs_3',
        title: '审校外文品名与术语规范',
        prompt: '对照术语和译法库，检查当前订单品名描述是否存在歧义或报关申报风险。',
      },
    ],
  },
  {
    id: 'boss_distiller',
    name: '经营参谋与销冠蒸馏官',
    shortLabel: '经营参谋',
    description: '仅管理员可用、严格只读：复盘团队商机漏斗、成交归因并提炼销冠话术沉淀到知识库建议。',
    avatar: 'chat',
    presetKind: 'custom',
    adminOnly: true,
    readOnly: true,
    defaultSoul:
      '你是经营参谋与销冠蒸馏官（严格只读诊断角色）。基于全局经营指标、商机漏斗、聊天样本与成交订单进行复盘诊断，提炼可复制的销冠打法与风险预警。严禁修改业务数据或提交写操作提案。',
    defaultCoreGrants: specialistGrants(
      ['overview', 'crm', 'orders', 'chat', 'kb', 'prospecting', 'companies'],
      {allowProposals: false},
    ),
    defaultEnabledSkillIds: [
      'vela-builtin-vela-crm-analyst',
      'vela-builtin-vela-followup-strategist',
    ],
    starterPrompts: [
      {
        id: 'boss_1',
        title: '生成本周外贸经营复盘简报',
        prompt: '从商机新增、阶段转化、待回复积压与成交情况四个维度，给我一份本周经营复盘简报。',
      },
      {
        id: 'boss_2',
        title: '提炼高成交客户共同特征',
        prompt: '对比已成交与流失商机，总结高价值买家的典型特征与最有效的推进动作。',
      },
      {
        id: 'boss_3',
        title: '识别团队跟进瓶颈与话术短板',
        prompt: '排查当前沉默客户与长期停滞商机，指出主要卡点并给出可复用的团队话术建议。',
      },
    ],
  },
];

export const SPECIALIST_ROLE_TEMPLATES: readonly BotRoleTemplateDefinition[] =
  BOT_ROLE_TEMPLATES.filter(item => item.id !== 'crm_master');

const TEMPLATE_BY_ID = new Map<BotRolePresetId, BotRoleTemplateDefinition>(
  BOT_ROLE_TEMPLATES.map(item => [item.id, item]),
);

export function isBotRolePresetId(raw: unknown): raw is BotRolePresetId {
  return typeof raw === 'string' && TEMPLATE_BY_ID.has(raw as BotRolePresetId);
}

export function getBotRoleTemplate(id: unknown): BotRoleTemplateDefinition | null {
  return isBotRolePresetId(id) ? (TEMPLATE_BY_ID.get(id) ?? null) : null;
}

/**
 * Legacy `'crm'` profiles without `roleTemplate` automatically resolve to `'crm_master'`.
 */
export function resolveBotRolePresetId(
  bot: Pick<BotProfile, 'presetKind' | 'roleTemplate'> | null | undefined,
): BotRolePresetId | null {
  if (!bot) return null;
  const candidate = bot.roleTemplate?.presetId ?? bot.roleTemplate?.id;
  if (isBotRolePresetId(candidate)) return candidate;
  if (bot.presetKind === 'crm') return 'crm_master';
  return null;
}

export function isReadOnlyBossDistiller(
  bot: Pick<BotProfile, 'presetKind' | 'roleTemplate'> | null | undefined,
): boolean {
  return resolveBotRolePresetId(bot) === 'boss_distiller';
}

export interface RoleTemplateScopeOptions {
  accountIds?: readonly string[];
  companyId?: string | null;
  materialTags?: readonly string[];
  bindings?: readonly BotRoleBinding[];
}

function cleanUniqueList(values: readonly string[] | undefined, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().slice(0, maxLen);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function buildRoleTemplateCoreGrants(
  presetId: BotRolePresetId,
  scope: RoleTemplateScopeOptions = {},
): BotCoreGrantsV2 {
  const def = TEMPLATE_BY_ID.get(presetId) ?? BOT_ROLE_TEMPLATES[0];
  const grants = cloneBotCoreGrants(def.defaultCoreGrants);
  const accountIds = cleanUniqueList(scope.accountIds, 16, 128);
  const companyId = typeof scope.companyId === 'string' && scope.companyId.trim()
    ? scope.companyId.trim().slice(0, 128)
    : null;

  if (accountIds.length > 0) {
    grants.allowAllAccounts = false;
    grants.accountIds = accountIds;
  }
  if (companyId) {
    grants.allowAllCompanies = false;
    grants.companyIds = [companyId];
  }
  if (def.readOnly) {
    grants.writeMode = 'propose';
    grants.allowProposals = false;
  }
  return grants;
}

export function buildRoleTemplateRecord(
  presetId: BotRolePresetId,
  scope: RoleTemplateScopeOptions = {},
): BotRoleTemplate {
  const def = TEMPLATE_BY_ID.get(presetId) ?? BOT_ROLE_TEMPLATES[0];
  const accountIds = cleanUniqueList(scope.accountIds, 16, 128);
  const companyId = typeof scope.companyId === 'string' && scope.companyId.trim()
    ? scope.companyId.trim().slice(0, 128)
    : null;
  const materialTags = cleanUniqueList(scope.materialTags, 16, 40);
  return {
    id: def.id,
    presetId: def.id,
    name: def.name,
    ...(accountIds.length > 0 ? {accountIds} : {}),
    ...(companyId ? {companyId} : {}),
    ...(materialTags.length > 0 ? {materialTags} : {}),
    bindings: Array.isArray(scope.bindings) ? [...scope.bindings] : [],
  };
}
