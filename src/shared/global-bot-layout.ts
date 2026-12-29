export const GLOBAL_BOT_MIN_WIDTH = 260;
export const GLOBAL_BOT_MAX_WIDTH = 520;
export const GLOBAL_BOT_DEFAULT_WIDTH = 320;
export const GLOBAL_BOT_LAYOUT_STORAGE_KEY = 'vela-global-bot-layout-v1';

export type GlobalBotDock = 'right' | 'left';

export interface GlobalBotLayoutPrefs {
  width: number;
  dock: GlobalBotDock;
}

export function clampGlobalBotWidth(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return GLOBAL_BOT_DEFAULT_WIDTH;
  return Math.max(GLOBAL_BOT_MIN_WIDTH, Math.min(GLOBAL_BOT_MAX_WIDTH, Math.round(num)));
}

export function normalizeGlobalBotDock(raw: unknown): GlobalBotDock {
  return raw === 'left' ? 'left' : 'right';
}

export function loadGlobalBotLayout(
  storage?: Pick<Storage, 'getItem'> | null,
): GlobalBotLayoutPrefs {
  const target = storage === undefined
    ? (typeof window !== 'undefined' ? window.localStorage : null)
    : storage;
  if (!target) return {width: GLOBAL_BOT_DEFAULT_WIDTH, dock: 'right'};
  try {
    const raw = target.getItem(GLOBAL_BOT_LAYOUT_STORAGE_KEY);
    if (!raw) return {width: GLOBAL_BOT_DEFAULT_WIDTH, dock: 'right'};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      width: clampGlobalBotWidth(parsed?.width),
      dock: normalizeGlobalBotDock(parsed?.dock),
    };
  } catch {
    return {width: GLOBAL_BOT_DEFAULT_WIDTH, dock: 'right'};
  }
}

export function saveGlobalBotLayout(
  prefs: GlobalBotLayoutPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const target = storage === undefined
    ? (typeof window !== 'undefined' ? window.localStorage : null)
    : storage;
  if (!target) return;
  try {
    target.setItem(
      GLOBAL_BOT_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        width: clampGlobalBotWidth(prefs.width),
        dock: normalizeGlobalBotDock(prefs.dock),
      }),
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function computeResizedGlobalBotWidth(input: {
  dock: GlobalBotDock;
  startWidth: number;
  startX: number;
  currentX: number;
}): number {
  const delta = input.dock === 'left'
    ? input.currentX - input.startX
    : input.startX - input.currentX;
  return clampGlobalBotWidth(input.startWidth + delta);
}
