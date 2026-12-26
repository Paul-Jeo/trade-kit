import type {BotDesktopClient} from '../shared/bot-desktop-client.ts';
import {generateBotOperationId} from '../shared/bots-client.ts';

type Scheduler = Pick<BotDesktopClient, 'getSchedulerStatus' | 'triggerOwnRun'>;

export async function startOverviewSync(desktop: Scheduler | null) {
  const scheduler = await desktop?.getSchedulerStatus();
  if (!desktop || !scheduler?.available) return '已刷新最新数据';
  if (scheduler.paused) return '本机整理已暂停，已刷新现有数据';
  if (scheduler.activeRunId || !['idle', 'error'].includes(scheduler.state)) return '本机正在整理，已刷新现有数据';
  const result = await desktop.triggerOwnRun({
    operationId: generateBotOperationId('overview'), kind: 'crm_daily', autoSyncUnbound: true,
  });
  return result.ok ? '已触发 CRM 同步并刷新最新概览' : '本机暂时无法启动整理，已刷新现有数据';
}
