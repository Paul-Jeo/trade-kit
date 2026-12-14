import type {FeishuLogCreate, FeishuPullResult, FeishuPushItem} from './feishu-types.ts';
import {readableError} from '../shared/ui-errors.ts';

export type FeishuSyncMeta = {
  live: boolean;
  mode: string;
  fetchedAt: string;
  warning?: string;
};

const FEISHU_META_KEY = 'trade-kit-feishu-sync-meta';

export function readFeishuMeta(): FeishuSyncMeta | null {
  try {
    const raw = sessionStorage.getItem(FEISHU_META_KEY);
    return raw ? (JSON.parse(raw) as FeishuSyncMeta) : null;
  } catch {
    return null;
  }
}

export function saveFeishuMeta(meta: FeishuSyncMeta) {
  try {
    sessionStorage.setItem(FEISHU_META_KEY, JSON.stringify(meta));
  } catch {
    /* ignore */
  }
}

export function formatSyncTime(iso?: string, invalid = iso?.slice(0, 16) ?? ''): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return invalid;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function needsRefresh(meta: FeishuSyncMeta | null, now = Date.now()) {
  const last = meta?.fetchedAt ? Date.parse(meta.fetchedAt) : 0;
  return !meta?.live || !Number.isFinite(last) || now - last > 2 * 60 * 1000;
}

async function feishuRequest<T>(path: string, fallback: string, data?: unknown): Promise<T> {
  const res = await fetch(
    '/api/crm/' + path,
    data === undefined
      ? undefined
      : {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(data),
        },
  );
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.ok === false) throw new Error(readableError(body?.error, fallback));
  return body;
}

export async function pullFeishu(refresh: boolean) {
  const body = await feishuRequest<FeishuPullResult>(
    refresh ? 'feishu-records?refresh=1' : 'feishu-records',
    '暂时连不上飞书多维表格，请改用「导入客户文件」',
  );
  const meta: FeishuSyncMeta = {
    live: Boolean(body.live),
    mode: String(body.mode || 'cache'),
    fetchedAt: String(body.fetchedAt || new Date().toISOString()),
    ...(typeof body.warning === 'string' ? {warning: body.warning} : {}),
  };
  return {
    meta,
    stale: body.stale,
    records: Array.isArray(body.records) ? body.records : [],
    logs: Array.isArray(body.logs) ? body.logs : [],
  };
}

export async function sendFeishuUpdates(items: FeishuPushItem[]) {
  const {mode, updatedIds} = await feishuRequest<{mode: string; updatedIds: string[]}>('feishu-update', '飞书回写未成功', {
    updates: items.map(({customerId: _id, ...patch}) => patch),
  });
  const confirmed = new Set(Array.isArray(updatedIds) ? updatedIds : []);
  return {mode, confirmed};
}

export const saveFeishuLog = (log: FeishuLogCreate) =>
  feishuRequest<{recordId: string}>('feishu-log', '飞书日志写入失败', log);
