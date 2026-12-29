import {
  BOT_BUILTIN_MCPS,
  type BotBuiltinMcpDescriptor,
  type BotCliState,
  type BotContainmentMode,
  type BotDesktopSchedulerStatus,
  type BotReasoningEffort,
  type BotRunPhase,
} from '../bot-desktop-bridge.ts';

export const WEB_UNAVAILABLE_MESSAGE = '当前在浏览器打开，本机智能体仅在电脑桌面端可用。';
export const LEGACY_SHELL_UNAVAILABLE_MESSAGE = '当前电脑桌面端暂不支持此能力，请更新桌面端后重试。';

export interface BotEffortOption {
  value: BotReasoningEffort;
  label: string;
  hint: string;
}

export const BOT_EFFORT_OPTIONS: readonly BotEffortOption[] = [
  {value: 'low', label: '快速低档', hint: '响应更快，适合日常简短对话整理'},
  {value: 'medium', label: '均衡中档', hint: '默认推荐，速度与细致度均衡'},
  {value: 'high', label: '深度高档', hint: '分析更细致，适合较长对话与复杂跟进'},
];

export type BotStatusTone = 'ok' | 'warn' | 'danger' | 'muted';

export interface BotCliStateMeta {
  label: string;
  tone: BotStatusTone;
  detail: string;
}

export function describeBotCliState(state: BotCliState, available: boolean): BotCliStateMeta {
  if (!available) {
    return {
      label: '仅电脑桌面端可用',
      tone: 'muted',
      detail: WEB_UNAVAILABLE_MESSAGE,
    };
  }
  switch (state) {
    case 'ready':
      return {
        label: '已就绪',
        tone: 'ok',
        detail: '本机 Codex 运行环境正常，可执行合成样本自检。',
      };
    case 'unverified':
      return {
        label: '待检查',
        tone: 'muted',
        detail: '尚未完成本机环境检查，可点击右侧按钮立即核对。',
      };
    case 'missing_cli':
      return {
        label: '未检测到 Codex',
        tone: 'warn',
        detail: '当前电脑尚未检测到官方 Codex 工具，请安装后再重新检查。',
      };
    case 'unauthenticated':
      return {
        label: '尚未登录',
        tone: 'warn',
        detail: '请在独立隔离目录完成官方 Codex 登录后重新检查。',
      };
    case 'blocked_shared_host':
      return {
        label: '共享电脑已停用',
        tone: 'danger',
        detail: '当前系统为多人共享环境，为防止成员间串号，本机智能体已自动停用。',
      };
    case 'containment_unavailable':
      return {
        label: '进程隔离不可用',
        tone: 'danger',
        detail: '当前电脑未能开启安全进程保护，暂不允许运行本机智能体。',
      };
    case 'error':
      return {
        label: '检查未通过',
        tone: 'danger',
        detail: '本机运行环境检查未通过，请查看下方提示后重试。',
      };
  }
}

export function describeBotContainment(mode: BotContainmentMode): string {
  if (mode === 'windows_job_object') return 'Windows 进程隔离保护';
  if (mode === 'posix_process_group') return '系统进程组保护';
  return '暂未启用';
}

export function describeBotRunPhase(phase: BotRunPhase): string {
  switch (phase) {
    case 'idle':
      return '空闲';
    case 'checking':
      return '正在检查本机运行环境…';
    case 'starting':
      return '正在启动隔离运行环境…';
    case 'running':
      return '正在运行合成样本自检…';
    case 'validating':
      return '正在核对自检结果…';
    case 'completed':
      return '自检已完成';
    case 'cancelled':
      return '已取消自检';
    case 'failed':
      return '自检未完成';
  }
}

export function isBotRunActive(phase: BotRunPhase): boolean {
  return phase === 'checking' || phase === 'starting' || phase === 'running' || phase === 'validating';
}

export function describeBotSchedulerState(
  state: BotDesktopSchedulerStatus['state'],
  paused: boolean,
): {label: string; tone: BotStatusTone} {
  if (paused) return {label: '队列已暂停', tone: 'warn'};
  switch (state) {
    case 'idle':
      return {label: '空闲待命', tone: 'ok'};
    case 'claiming':
      return {label: '正在检查任务', tone: 'muted'};
    case 'preparing':
      return {label: '正在准备对话摘要', tone: 'muted'};
    case 'running':
      return {label: '正在整理对话', tone: 'warn'};
    case 'committing':
      return {label: '正在提交核对结果', tone: 'muted'};
    case 'error':
      return {label: '本机队列异常', tone: 'danger'};
  }
}

export function formatBotDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} 秒`;
}

export function resolveBuiltinMcp(rawId: string | null | undefined): BotBuiltinMcpDescriptor | null {
  if (!rawId) return null;
  const trimmed = rawId.trim();
  return BOT_BUILTIN_MCPS.find(item => item.id === trimmed) ?? null;
}

export function formatMcpPayloadLimit(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '受限只读';
  return `≤ ${Math.floor(bytes).toLocaleString('en-US')} UTF-8 字节`;
}
