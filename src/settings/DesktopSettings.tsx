import {useEffect, useState, type KeyboardEvent} from 'react';
import {
  DEFAULT_DESKTOP_SHELL_PREFS,
  validateBossHotkey,
  type DesktopShellPrefs,
} from '../chat-desktop-bridge';
import {SettingsBand, SettingsHeader} from '../shared/SettingsFrame';
import {Btn} from '../shared/ui';

function keyNameFromEvent(event: KeyboardEvent<HTMLInputElement>): string | null {
  const {key, code} = event;
  if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') return null;
  if (key === 'Escape') return 'Escape';
  if (key === ' ' || code === 'Space') return 'Space';
  if (/^Key([A-Z])$/.test(code)) return code.slice(3);
  if (/^Digit([0-9])$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return key;
  if (key.length === 1 && /^[a-z0-9\-=[\]\\;',./`]$/i.test(key)) return key.toUpperCase();
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete', 'Backspace', 'Tab', 'Enter'].includes(key)) {
    return key;
  }
  return null;
}

export function acceleratorFromKeyboardEvent(
  event: Pick<KeyboardEvent<HTMLInputElement>, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  platform?: string,
): string | null {
  const mainKey = keyNameFromEvent(event as KeyboardEvent<HTMLInputElement>);
  if (!mainKey) return null;
  const parts: string[] = [];
  const isMac = platform === 'darwin';
  if (isMac && event.metaKey && !event.ctrlKey) {
    parts.push('CommandOrControl');
  } else if (!isMac && event.ctrlKey && !event.metaKey) {
    parts.push('CommandOrControl');
  } else {
    if (event.ctrlKey) parts.push('Control');
    if (event.metaKey) parts.push('Command');
  }
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(mainKey);
  return parts.join('+');
}

export function DesktopSettings() {
  const bridge = typeof window !== 'undefined' ? window.tradeKitDesktop : undefined;
  const supported = Boolean(
    bridge &&
      typeof bridge.getDesktopPrefs === 'function' &&
      typeof bridge.saveDesktopPrefs === 'function',
  );

  const [prefs, setPrefs] = useState<DesktopShellPrefs>(() => ({...DEFAULT_DESKTOP_SHELL_PREFS}));
  const [hotkeyDraft, setHotkeyDraft] = useState('');
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!supported || !bridge?.getDesktopPrefs) return;
    let active = true;
    void bridge
      .getDesktopPrefs()
      .then(loaded => {
        if (!active || !loaded) return;
        setPrefs(loaded);
        setHotkeyDraft(loaded.bossHotkey);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [supported, bridge]);

  async function persist(patch: Partial<DesktopShellPrefs>, successText: string) {
    if (!bridge?.saveDesktopPrefs) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await bridge.saveDesktopPrefs(patch);
      setPrefs(result.prefs);
      setHotkeyDraft(result.prefs.bossHotkey);
      if (!result.ok) {
        setError(result.conflictWarning || result.error || '保存失败，请重试');
        return;
      }
      setNotice(successText);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  const handleToggleMinimize = () => {
    const next = !prefs.minimizeToTrayOnClose;
    void persist(
      {minimizeToTrayOnClose: next},
      next ? '已开启关闭主窗口最小化到托盘' : '已关闭最小化到托盘',
    );
  };

  const handleToggleBossHotkey = () => {
    const nextEnabled = !prefs.bossHotkeyEnabled;
    if (!nextEnabled) {
      void persist({bossHotkeyEnabled: false}, '已停用全局老板键');
      return;
    }
    const candidate = hotkeyDraft.trim() || prefs.bossHotkey;
    const checked = validateBossHotkey(candidate);
    if (!checked.valid) {
      setError(checked.error || '请先录入有效快捷键组合');
      return;
    }
    void persist(
      {bossHotkeyEnabled: true, bossHotkey: checked.normalized},
      `已启用老板键 ${checked.normalized}`,
    );
  };

  const handleHotkeyKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      setRecording(false);
      return;
    }
    const accel = acceleratorFromKeyboardEvent(event, bridge?.platform);
    if (!accel) return;
    const checked = validateBossHotkey(accel);
    setRecording(false);
    if (!checked.valid) {
      setError(checked.error || '快捷键无效');
      return;
    }
    setError('');
    setNotice('');
    setHotkeyDraft(checked.normalized);
  };

  const handleSaveHotkey = () => {
    const trimmed = hotkeyDraft.trim();
    if (!trimmed) {
      void persist({bossHotkeyEnabled: false, bossHotkey: ''}, '已清空老板键');
      return;
    }
    const checked = validateBossHotkey(trimmed);
    if (!checked.valid) {
      setError(checked.error || '快捷键无效');
      return;
    }
    void persist(
      {bossHotkeyEnabled: true, bossHotkey: checked.normalized},
      `老板键已更新为 ${checked.normalized}`,
    );
  };

  const handleClearHotkey = () => {
    setRecording(false);
    setHotkeyDraft('');
    void persist({bossHotkeyEnabled: false, bossHotkey: ''}, '已清除全局老板键');
  };

  return (
    <>
      <SettingsHeader title="桌面与托盘"/>

      <SettingsBand title="系统托盘">
        <div className="desktop-pref-row">
          <div className="desktop-pref-label">
            <span>关闭窗口时最小化到系统托盘</span>
            <span className="desktop-pref-sub">
              托盘图标常驻并展示跨平台未读计数，右键托盘可随时退出。
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.minimizeToTrayOnClose}
            aria-label="关闭窗口时最小化到系统托盘"
            className={`desktop-switch${prefs.minimizeToTrayOnClose ? ' is-on' : ''}`}
            disabled={!supported || busy}
            onClick={handleToggleMinimize}
          >
            <span className="desktop-switch-thumb"/>
          </button>
        </div>
      </SettingsBand>

      <SettingsBand title="全局老板键">
        <div className="desktop-pref-row">
          <div className="desktop-pref-label">
            <span>启用一键隐藏 / 唤出窗口</span>
            <span className="desktop-pref-sub">
              默认关闭；需包含 Ctrl / Cmd / Alt / Shift 至少一个修饰键。
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.bossHotkeyEnabled}
            aria-label="启用全局老板键"
            className={`desktop-switch${prefs.bossHotkeyEnabled ? ' is-on' : ''}`}
            disabled={!supported || busy}
            onClick={handleToggleBossHotkey}
          >
            <span className="desktop-switch-thumb"/>
          </button>
        </div>

        <div className="desktop-hotkey-row">
          <input
            type="text"
            className={`desktop-hotkey-input${recording ? ' is-recording' : ''}`}
            aria-label="全局老板键快捷键"
            value={recording ? '请按下组合键（按 Esc 取消）…' : hotkeyDraft}
            placeholder="例如 CommandOrControl+Shift+H"
            readOnly={recording}
            disabled={!supported || busy}
            onFocus={() => setRecording(true)}
            onBlur={() => setRecording(false)}
            onKeyDown={handleHotkeyKeyDown}
            onChange={event => {
              if (!recording) setHotkeyDraft(event.target.value);
            }}
          />
          <Btn primary type="button" disabled={!supported || busy} onClick={handleSaveHotkey}>
            保存
          </Btn>
          {(prefs.bossHotkey || hotkeyDraft) && (
            <Btn quiet type="button" disabled={!supported || busy} onClick={handleClearHotkey}>
              清除
            </Btn>
          )}
        </div>

        {error && (
          <div className="desktop-pref-alert" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <p className="desktop-pref-status" role="status">
            {notice}
          </p>
        )}
      </SettingsBand>
    </>
  );
}
