import {
  buildOverviewActionTarget,
  buildOverviewSendAdapterPayload,
  type OverviewActionTarget,
  type OverviewPriorityAction,
  type OverviewSendAdapterPayload,
} from '../overview-domain.ts';

export const OVERVIEW_SEND_ADAPTER_EVENT = 'trade-kit:overview-send-adapter';

type DesktopSendAdapterHook = {
  chat?: {
    prepareDraftSend?: (payload: OverviewSendAdapterPayload) => unknown;
  };
  bot?: {
    prepareDraftSend?: (payload: OverviewSendAdapterPayload) => unknown;
  };
};

let lastDispatchedPayload: OverviewSendAdapterPayload | null = null;

export function readLastOverviewSendAdapter(): OverviewSendAdapterPayload | null {
  return lastDispatchedPayload;
}

export function clearLastOverviewSendAdapter() {
  lastDispatchedPayload = null;
}

export function emitOverviewSendAdapter(payload: OverviewSendAdapterPayload): OverviewSendAdapterPayload {
  lastDispatchedPayload = payload;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<OverviewSendAdapterPayload>(OVERVIEW_SEND_ADAPTER_EVENT, {
      detail: payload,
    }));
    const desktop = (window as unknown as { tradeKitDesktop?: DesktopSendAdapterHook }).tradeKitDesktop;
    try {
      desktop?.chat?.prepareDraftSend?.(payload);
      desktop?.bot?.prepareDraftSend?.(payload);
    } catch {
      // Desktop send adapter hook is optional; navigation must never fail if bridge rejects.
    }
  }
  return payload;
}

export function dispatchOverviewActionJump(action: OverviewPriorityAction): {
  target: OverviewActionTarget;
  state: { overviewSendAdapter: OverviewSendAdapterPayload };
} {
  const target = buildOverviewActionTarget(action);
  const payload = emitOverviewSendAdapter(target.sendAdapter);
  return {
    target,
    state: { overviewSendAdapter: payload },
  };
}

export function dispatchOverviewChatJump(action: OverviewPriorityAction): {
  href: string;
  state: { overviewSendAdapter: OverviewSendAdapterPayload };
} {
  const payload = emitOverviewSendAdapter(buildOverviewSendAdapterPayload(action));
  const params = new URLSearchParams();
  params.set('platform', action.platform ?? 'whatsapp');
  if (action.threadId) params.set('thread', action.threadId);
  if (payload.attachmentAssetIds.length) {
    params.set('attachmentAssetIds', payload.attachmentAssetIds.join(','));
  }
  return {
    href: `/chat?${params.toString()}`,
    state: { overviewSendAdapter: payload },
  };
}
