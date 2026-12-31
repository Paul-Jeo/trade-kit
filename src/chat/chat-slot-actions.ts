import type {DesktopSyncStatus, TradeKitDesktopBridge} from '../chat-desktop-bridge.ts';
import type {ChatPlatform} from '../chat-types.ts';
import {readableError} from '../shared/ui-errors.ts';

export type DesktopSlotBusyAction = 'refresh' | 'slot' | 'add' | 'remove' | 'reset' | 'reload' | null;

export interface SlotActionEnv {
  bridge: TradeKitDesktopBridge | null;
  busyAction: DesktopSlotBusyAction;
  liveActionsDisabled: boolean;
  targetPlatform: ChatPlatform;
  reqSeq: number;
  isCurrent: (platform: ChatPlatform, reqSeq: number) => boolean;
  setBusy: (action: DesktopSlotBusyAction) => void;
  syncStatus: (status: DesktopSyncStatus) => boolean;
  onSlotResetOrAdded: () => void;
  onRefresh: () => void;
  onNotify: (msg: {text: string; kind: 'info' | 'success' | 'error'}) => void;
}

export async function runRefreshDesktopSync(env: SlotActionEnv): Promise<void> {
  if (!env.bridge || env.busyAction || env.liveActionsDisabled) return;
  env.setBusy('refresh');
  try {
    const nextStatus = await env.bridge.refreshSync();
    if (env.isCurrent(env.targetPlatform, env.reqSeq)) {
      if (!nextStatus || !env.syncStatus(nextStatus)) return;
      env.onSlotResetOrAdded();
      env.onRefresh();
    }
  } catch (error) {
    env.onNotify({
      text: readableError(error instanceof Error ? error.message : '', '立即同步失败，请稍后重试。'),
      kind: 'error',
    });
  } finally {
    env.setBusy(null);
  }
}

export async function runSwitchDesktopSlot(
  env: SlotActionEnv,
  nextSlot: string,
  currentSlot: string | undefined,
  warm: boolean,
  onCloseNarrowRail: () => void,
): Promise<void> {
  if (!env.bridge || env.busyAction || env.liveActionsDisabled || !nextSlot || nextSlot === currentSlot) return;
  if (warm) onCloseNarrowRail();
  else env.setBusy('slot');
  try {
    const nextStatus = await env.bridge.switchSlot(nextSlot);
    if (env.isCurrent(env.targetPlatform, env.reqSeq)) {
      if (!nextStatus || !env.syncStatus(nextStatus)) return;
      onCloseNarrowRail();
      env.onRefresh();
    }
  } catch (error) {
    env.onNotify({
      text: readableError(error instanceof Error ? error.message : '', '切换账号失败，请重试。'),
      kind: 'error',
    });
  } finally {
    if (!warm) env.setBusy(null);
  }
}

export async function runAddDesktopSlot(env: SlotActionEnv): Promise<string | null> {
  if (!env.bridge || env.busyAction || env.liveActionsDisabled) return null;
  env.setBusy('add');
  try {
    const nextStatus = await env.bridge.addSlot();
    if (env.isCurrent(env.targetPlatform, env.reqSeq)) {
      if (!nextStatus || !env.syncStatus(nextStatus)) return null;
      env.onSlotResetOrAdded();
    }
    env.onNotify({
      text: env.targetPlatform === 'meta' ? '已新增账号，请在页面内登录 Meta Business' : '已新增账号，请扫码登录',
      kind: 'success',
    });
    return nextStatus?.slot ?? null;
  } catch (error) {
    env.onNotify({
      text: readableError(error instanceof Error ? error.message : '', '新增账号失败，请重试。'),
      kind: 'error',
    });
    return null;
  } finally {
    env.setBusy(null);
  }
}

export async function runRemoveDesktopSlot(
  env: SlotActionEnv,
  slot: string,
  platformOverride?: ChatPlatform,
): Promise<boolean> {
  if (!env.bridge || env.busyAction || env.liveActionsDisabled || !slot || slot === 'primary') return false;
  if (typeof env.bridge.removeSlot !== 'function') {
    env.onNotify({text: '当前桌面端暂不支持删除账号分区，请升级客户端。', kind: 'error'});
    return false;
  }
  const platform = platformOverride ?? env.targetPlatform;
  env.setBusy('remove');
  try {
    const nextStatus = await env.bridge.removeSlot({slot, platform});
    if (env.isCurrent(env.targetPlatform, env.reqSeq)) {
      if (nextStatus && env.syncStatus(nextStatus)) {
        if (platform === env.targetPlatform) env.onSlotResetOrAdded();
        env.onRefresh();
      }
      env.onNotify({text: '已删除该账号分区并清空本机登录态。', kind: 'success'});
    }
    return true;
  } catch (error) {
    env.onNotify({
      text: readableError(error instanceof Error ? error.message : '', '删除账号分区失败，请重试。'),
      kind: 'error',
    });
    return false;
  } finally {
    env.setBusy(null);
  }
}

export async function runReloadDesktopSlot(
  env: SlotActionEnv,
  slot?: string,
  platformOverride?: ChatPlatform,
): Promise<boolean> {
  if (!env.bridge || env.busyAction) return false;
  if (typeof env.bridge.reloadSlot !== 'function') {
    env.onNotify({text: '当前桌面端暂不支持刷新页面，请升级客户端。', kind: 'error'});
    return false;
  }
  const platform = platformOverride ?? env.targetPlatform;
  env.setBusy('reload');
  try {
    const nextStatus = await env.bridge.reloadSlot({slot, platform});
    if (env.isCurrent(env.targetPlatform, env.reqSeq)) {
      if (nextStatus && env.syncStatus(nextStatus)) {
        env.onRefresh();
      }
      env.onNotify({
        text: '正在刷新页面，已保留当前登录态。',
        kind: 'success',
      });
    }
    return true;
  } catch (error) {
    env.onNotify({
      text: readableError(error instanceof Error ? error.message : '', '刷新页面失败，请重试。'),
      kind: 'error',
    });
    return false;
  } finally {
    env.setBusy(null);
  }
}

export async function runResetDesktopSlot(
  env: SlotActionEnv,
  slot: string,
  platformOverride?: ChatPlatform,
): Promise<boolean> {
  if (!env.bridge || env.busyAction || !slot) return false;
  if (typeof env.bridge.resetSlot !== 'function') {
    env.onNotify({text: '当前桌面端暂不支持重置账号登录态，请升级客户端。', kind: 'error'});
    return false;
  }
  const platform = platformOverride ?? env.targetPlatform;
  env.setBusy('reset');
  try {
    const nextStatus = await env.bridge.resetSlot({slot, platform});
    if (env.isCurrent(env.targetPlatform, env.reqSeq)) {
      if (nextStatus && env.syncStatus(nextStatus)) {
        if (platform === env.targetPlatform) env.onSlotResetOrAdded();
        env.onRefresh();
      }
      env.onNotify({
        text: platform !== env.targetPlatform
          ? '已清空该账号本机登录态，切换至该平台后可重新登录。'
          : platform === 'meta'
            ? '已清空本机登录态，请在页面内重新登录 Meta Business。'
            : '已清空本机登录态，请重新扫码登录。',
        kind: 'success',
      });
    }
    return true;
  } catch (error) {
    // The desktop process asks before deleting messages that were never synced; the user declined.
    if (slotResetCancelled(error)) {
      env.onNotify({text: '已取消，该账号的本机数据没有改动。', kind: 'info'});
      return false;
    }
    env.onNotify({
      text: readableError(error instanceof Error ? error.message : '', '退出并重置账号失败，请重试。'),
      kind: 'error',
    });
    return false;
  } finally {
    env.setBusy(null);
  }
}

function slotResetCancelled(error: unknown): boolean {
  return error instanceof Error && error.message.includes('已取消清除本机数据');
}
