import {isBotProviderId, normalizeBotPermissionMode} from '../src/bot-desktop-bridge.ts';

export function resolveCapabilities(input, {api, servers = [], skills = [], background = false} = {}) {
  const {provider, useCoreMcp, workspacePath} = input;
  if (!isBotProviderId(provider)) throw new Error('未知的 AI 提供商');
  const warnings = [];
  const restricted = background || useCoreMcp === true;
  const requested = normalizeBotPermissionMode(input.permissionMode) ?? 'default';
  const mode = restricted || api ? 'plan' : requested;
  const coreMcpActive = useCoreMcp === true && (api || provider !== 'kimi');
  if (useCoreMcp && !coreMcpActive) warnings.push('Kimi CLI 尚未验证工具隔离，请改用 Kimi API。');
  if (restricted && (requested === 'full-access' || requested === 'accept-edits' || input.enabledMcpIds?.length || workspacePath)) {
    warnings.push('中台和后台运行禁用任意 Shell、外部 MCP 及自选工作区，业务变更须人工确认。');
  }
  if (api && input.enabledMcpIds?.length) warnings.push('API 模式仅支持内置中台工具。');
  const external = api || restricted ? [] : servers;
  const selected = new Set(Array.isArray(input.enabledSkillIds) ? input.enabledSkillIds : []);
  const selectedVelaBrowser = skills.some(x => selected.has(x.id) && x.name === 'vela-browser');
  const enabled = skills.filter(x => selected.has(x.id) && x.ready
    && (!restricted || (x.source === 'builtin' && x.name !== 'vela-browser'))
    && (!x.requiresFullAccess || (!api && mode === 'full-access'))).slice(0, 64);
  if (restricted && selectedVelaBrowser) {
    warnings.push('已开启中台数据授权或处于后台运行，为防客户数据外泄本轮未挂载内置浏览器；如需操作外部网站请在未开中台授权的助手中启用。');
  } else if (selected.size > enabled.length) {
    warnings.push('部分技能已变更、缺少依赖或超出当前权限，本轮未载入。');
  }
  const shellAllowed = !api && !restricted && mode !== 'plan';
  const fileWriteScope = api || restricted ? 'none' : mode === 'full-access' ? 'host'
    : mode === 'accept-edits' ? 'workspace' : 'none';
  const sandboxLabel = api ? 'API · 无本机文件访问' : restricted ? '受管目录 · 只读分析'
    : fileWriteScope === 'host' ? '完全访问' : fileWriteScope === 'workspace' ? '工作区可写' : '只读分析';
  if (!api && ['antigravity', 'workbuddy', 'kimi'].includes(provider)) {
    warnings.push('本机命令和文件限制取决于 CLI 版本，无法保证系统级隔离。');
  }
  return {enabled, external, capabilities: {provider, mode, shellAllowed, fileWriteScope, sandboxLabel, coreMcpActive,
    externalMcpNames: external.map(x => x.name), skillNames: enabled.map(x => x.name), warnings}};
}
