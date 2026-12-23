import {isBotProviderId, normalizeBotPermissionMode} from '../src/bot-desktop-bridge.ts';
import {VELA_CORE_TOOL_DEFINITIONS, isVelaBrowserToolName} from '../src/bot-tools.ts';
import {selectedSkill} from './bot-skills.mjs';

export function grantedTools(grants, writeMode, definitions = VELA_CORE_TOOL_DEFINITIONS) {
  return definitions.filter(tool => {
    if (grants && (!grants.enabled || (tool.module !== 'decisions' && !grants.modules?.[tool.module]))) return false;
    if (tool.access === 'write') return writeMode === 'direct';
    return tool.access === 'read' || grants?.allowProposals !== false;
  });
}

export function applyCoreGrant(plan, core) {
  if (!core) return;
  plan.availableCoreTools = core.definitions.map(x => x.name).filter(name => !isVelaBrowserToolName(name));
  plan.browserToolsActive = core.definitions.some(d => isVelaBrowserToolName(d.name));
  plan.coreMcpActive = plan.availableCoreTools.length > 0;
  if (core.writeMode) plan.writeMode = core.writeMode;
}

export function resolveCapabilities(input, {api, servers = [], skills = [], background = false, browser = true} = {}) {
  const {provider, useCoreMcp, workspacePath, coreGrants} = input;
  if (!isBotProviderId(provider)) throw new Error('未知的 AI 提供商');
  const warnings = [];
  const mode = normalizeBotPermissionMode(input.permissionMode) ?? (background ? 'plan' : 'default');
  const full = mode === 'full-access';
  const kimiCli = !api && provider === 'kimi';
  const coreMcpActive = useCoreMcp === true && !kimiCli && coreGrants?.enabled !== false;
  const writeMode = (coreGrants?.writeMode ?? input.writeMode) === 'direct' ? 'direct' : 'propose';
  if (kimiCli) warnings.push('Kimi CLI 尚未验证工具隔离，使用中台或浏览器工具请改用 Kimi API。');
  if (useCoreMcp && coreGrants?.enabled === false) warnings.push('该 Bot 未启用中台授权。');
  if (api) warnings.push('API 账号不提供本机命令、文件访问或外部 MCP。');
  const ids = new Set(Array.isArray(input.enabledMcpIds) ? input.enabledMcpIds : []);
  const external = api || !full ? [] : servers.filter(x => x.enabled !== false && ids.has(x.id ?? x.name)
    && x.name.toLowerCase() !== 'vela-core');
  if (ids.size > external.length) warnings.push('部分外部 MCP 未启用、名称冲突或超出当前权限。');
  const selected = new Set(Array.isArray(input.enabledSkillIds) ? input.enabledSkillIds : []);
  const browserAllowed = full && !kimiCli && browser && input.browserAutomation !== false && input.allowBrowserTools !== false;
  const enabled = skills.filter(x => selectedSkill(x, selected) && x.ready
    && (!background || full || x.source === 'builtin') && (!x.requiresFullAccess || (!api && full))
    && (x.name !== 'vela-browser' || (x.source === 'builtin' && browserAllowed))
  ).slice(0, 64);
  if (selected.size > enabled.length) warnings.push('部分技能已变更、缺少依赖或超出当前权限，本轮未载入。');
  const browserToolsActive = browserAllowed && (input.browserAutomation === true || selected.has('vela-builtin-vela-browser')
    || enabled.some(x => x.id === 'vela-builtin-vela-browser'));
  const fileWriteScope = api ? 'none' : full ? 'host' : mode === 'accept-edits' ? 'workspace' : 'none';
  const sandboxLabel = api ? 'API · 无本机文件访问' : fileWriteScope === 'host' ? '完全访问'
    : fileWriteScope === 'workspace' ? '工作区可写' : '只读分析';
  if (!api && ['antigravity', 'workbuddy', 'kimi'].includes(provider)) {
    warnings.push('本机命令和文件限制取决于 CLI 版本，无法保证系统级隔离。');
  }
  const availableCoreTools = coreMcpActive && coreGrants ? grantedTools(coreGrants, writeMode).map(d => d.name) : [];
  return {enabled, external, capabilities: {provider, mode, hostMode: mode, writeMode, browserToolsActive,
    allowChatBrowserReply: Boolean(browserToolsActive && input.allowChatBrowserReply === true),
    shellAllowed: !api && full, fileWriteScope, sandboxLabel, coreMcpActive, availableCoreTools,
    activeAccountId: input.accountId ?? null, allowedDirs: fileWriteScope !== 'none' && workspacePath ? [workspacePath] : [],
    externalMcpNames: external.map(x => x.name), skillNames: enabled.map(x => x.name), warnings, unavailableReasons: warnings}};
}
