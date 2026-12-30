import {ArrowClockwise, QrCode} from '@phosphor-icons/react';
import type {TradeKitDesktopBridge} from '../chat-desktop-bridge';
import type {DesktopSlotBusyAction} from './chat-slot-actions';

interface ChatZaloRecoveryControlsProps {
  bridge: TradeKitDesktopBridge | null;
  busyAction: DesktopSlotBusyAction;
  onReload: () => void;
  onReset: () => void;
}

export function ChatZaloRecoveryControls({
  bridge,
  busyAction,
  onReload,
  onReset,
}: ChatZaloRecoveryControlsProps) {
  const canReload = typeof bridge?.reloadSlot === 'function';
  const canReset = typeof bridge?.resetSlot === 'function';
  if (!canReload && !canReset) return null;

  return (
    <div className="chat-zalo-recovery-controls" role="group" aria-label="Zalo 页面控制">
      {canReload && (
        <button
          type="button"
          className="chat-topbar-action-btn"
          title="刷新当前 Zalo 页面（保留本机登录态）"
          disabled={busyAction !== null}
          onClick={onReload}
        >
          <ArrowClockwise size={13} aria-hidden/>
          <span>{busyAction === 'reload' ? '刷新中…' : '刷新页面'}</span>
        </button>
      )}
      {canReset && (
        <button
          type="button"
          className="chat-topbar-action-btn"
          title="清空当前 Zalo 本机登录态并重新扫码"
          disabled={busyAction !== null}
          onClick={onReset}
        >
          <QrCode size={13} aria-hidden/>
          <span>{busyAction === 'reset' ? '重置中…' : '重新扫码'}</span>
        </button>
      )}
    </div>
  );
}
