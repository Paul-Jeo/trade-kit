import {useEffect, useState} from 'react';
import {ArrowCounterClockwise, SidebarSimple} from '@phosphor-icons/react';
import {
  DEFAULT_META_LAYOUT_PREFS,
  normalizeMetaLayoutPrefs,
  type DesktopMetaLayoutPatch,
  type DesktopMetaLayoutPrefs,
  type TradeKitDesktopBridge,
} from '../chat-desktop-bridge';

interface ChatMetaLayoutControlsProps {
  bridge: TradeKitDesktopBridge | null;
}

export function ChatMetaLayoutControls({bridge}: ChatMetaLayoutControlsProps) {
  const [prefs, setPrefs] = useState<DesktopMetaLayoutPrefs>(() => ({...DEFAULT_META_LAYOUT_PREFS}));
  const [busy, setBusy] = useState(false);

  const canControl = Boolean(bridge && typeof bridge.setMetaLayoutPrefs === 'function');

  useEffect(() => {
    if (!canControl || !bridge) return;
    let active = true;
    if (typeof bridge.getMetaLayoutPrefs === 'function') {
      void bridge.getMetaLayoutPrefs().then(
        saved => {
          if (active) setPrefs(normalizeMetaLayoutPrefs(saved));
        },
        () => {},
      );
    }
    const off = typeof bridge.onMetaLayoutPrefs === 'function'
      ? bridge.onMetaLayoutPrefs(next => {
          if (active) setPrefs(normalizeMetaLayoutPrefs(next));
        })
      : undefined;
    return () => {
      active = false;
      off?.();
    };
  }, [bridge, canControl]);

  if (!canControl || !bridge?.setMetaLayoutPrefs) return null;

  const applyPatch = async (patch: DesktopMetaLayoutPatch) => {
    if (busy) return;
    const previous = prefs;
    const optimistic: DesktopMetaLayoutPrefs = {
      hideRightSidebar: patch.hideRightSidebar ?? previous.hideRightSidebar,
      listWidthPx: patch.listWidthPx !== undefined ? patch.listWidthPx : previous.listWidthPx,
    };
    setPrefs(optimistic);
    setBusy(true);
    try {
      const updated = await bridge.setMetaLayoutPrefs?.(patch);
      if (updated) setPrefs(normalizeMetaLayoutPrefs(updated));
    } catch {
      setPrefs(previous);
    } finally {
      setBusy(false);
    }
  };

  const rightExpanded = !prefs.hideRightSidebar;

  return (
    <div className="chat-meta-layout-controls" role="group" aria-label="Meta 布局控制">
      {prefs.listWidthPx !== null && (
        <button
          type="button"
          className="chat-meta-layout-btn"
          title="恢复 Meta 会话列表默认宽度"
          disabled={busy}
          onClick={() => void applyPatch({listWidthPx: null})}
        >
          <ArrowCounterClockwise size={13} aria-hidden/>
          <span>重置列宽</span>
        </button>
      )}
      <button
        type="button"
        className={`chat-meta-layout-btn${rightExpanded ? ' is-active' : ''}`}
        aria-pressed={rightExpanded}
        title={rightExpanded ? '隐藏 Meta 右侧资料栏，释放对话区宽度' : '展开 Meta 原生右侧资料栏'}
        disabled={busy}
        onClick={() => void applyPatch({hideRightSidebar: !prefs.hideRightSidebar})}
      >
        <SidebarSimple size={14} aria-hidden/>
        <span>{rightExpanded ? '隐藏 Meta 右栏' : '展开 Meta 右栏'}</span>
      </button>
    </div>
  );
}
