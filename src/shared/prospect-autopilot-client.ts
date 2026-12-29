import type {
  BotWorkflowDescriptor,
  ProspectAutopilotRequest,
  ProspectAutopilotResult,
} from '../prospect-types.ts';
import {readableError} from './ui-errors.ts';

function internalBotOnly() {
  if (typeof location !== 'undefined' && /^\/share(?:\/|$)/i.test(location.pathname)) {
    throw new Error('当前页面无法访问 Bot 工作流');
  }
}

export function createAutopilotOpId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `autopilot-${crypto.randomUUID()}`;
  }
  return `autopilot-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function listBotWorkflows(signal?: AbortSignal): Promise<BotWorkflowDescriptor[]> {
  internalBotOnly();
  const res = await fetch('/api/bots/workflows', {
    method: 'GET',
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {'X-Bot-View': 'internal'},
  });
  const data = (await res.json().catch(() => null)) as {workflows?: BotWorkflowDescriptor[]; error?: string} | null;
  if (!res.ok) {
    throw new Error(readableError(data?.error ?? '', `读取工作流列表失败（HTTP ${res.status}）`));
  }
  return Array.isArray(data?.workflows) ? data.workflows : [];
}

export async function runProspectingAutopilot(
  input: ProspectAutopilotRequest,
  signal?: AbortSignal,
): Promise<ProspectAutopilotResult> {
  internalBotOnly();
  const res = await fetch('/api/bots/workflows/prospecting_autopilot/run', {
    method: 'POST',
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Bot-View': 'internal',
    },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => null)) as
    | (ProspectAutopilotResult & {error?: string})
    | {error?: string}
    | null;
  if (!res.ok) {
    throw new Error(readableError(data?.error ?? '', `一键开发客户执行失败（HTTP ${res.status}）`));
  }
  if (!data || !('workflowKey' in data) || data.workflowKey !== 'prospecting_autopilot') {
    throw new Error('一键开发客户返回数据异常，请重试');
  }
  return data;
}

export interface ParsedAutopilotCommand {
  matched: boolean;
  productName: string;
  region?: string;
}

const AUTOPILOT_TRIGGER_RE = /^(?:帮我|请帮我|请)?一键开发客户(?:[:：\s]+([\s\S]+))?$/;

export function parseAutopilotChatCommand(raw: string): ParsedAutopilotCommand {
  const trimmed = raw.trim();
  const match = AUTOPILOT_TRIGGER_RE.exec(trimmed);
  if (!match) return {matched: false, productName: ''};
  const rest = (match[1] ?? '').trim();
  if (!rest) return {matched: true, productName: ''};
  const parts = rest.split(/[\s,，/]+/).filter(Boolean);
  if (parts.length <= 1) return {matched: true, productName: parts[0] ?? ''};
  return {
    matched: true,
    productName: parts[0],
    region: parts.slice(1).join(' ').slice(0, 100),
  };
}
