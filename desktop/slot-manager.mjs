import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, relative, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {memberNamespace, partitionForSlot, scopedPartitionForSlot} from './boundaries.mjs';

export class SlotRecoveryError extends Error {
  constructor(code, platform, slot, message) {
    super(message);
    this.name = 'SlotRecoveryError';
    this.code = code;
    this.platform = platform;
    this.slot = slot;
  }
}

export function slotBindingFilePath(root, owner, platform, slot) {
  partitionForSlot(slot, platform);
  return join(root, memberNamespace(owner), `${platform}-${slot}.account`);
}

export function slotQueueManifestPath(root, owner, platform, slot) {
  partitionForSlot(slot, platform);
  return join(root, memberNamespace(owner), `${platform}-${slot}.queues.json`);
}

function isSafeChildPath(root, target) {
  if (typeof target !== 'string' || !target) return false;
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  const rel = relative(resolvedRoot, resolvedTarget);
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

export function trackSlotQueueDir(root, owner, platform, slot, queueDir) {
  if (!isSafeChildPath(root, queueDir)) return;
  const manifest = slotQueueManifestPath(root, owner, platform, slot);
  let dirs = [];
  if (existsSync(manifest)) {
    try {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8'));
      if (Array.isArray(parsed)) dirs = parsed.filter(d => isSafeChildPath(root, d));
    } catch {
      dirs = [];
    }
  }
  if (!dirs.includes(queueDir)) {
    dirs.push(queueDir);
    try {
      writeFileSync(manifest, JSON.stringify(dirs));
    } catch {
      // Best-effort tracking; live queue dir is still cleaned directly.
    }
  }
}

// Every local queue directory that belongs to the slot: the live one plus those recorded for
// earlier logins of the same slot. Only paths inside the app's own data directory count.
export function slotQueueDirs(root, owner, platform, slot, activeQueueDir) {
  const dirs = new Set();
  if (isSafeChildPath(root, activeQueueDir)) dirs.add(activeQueueDir);
  const manifest = slotQueueManifestPath(root, owner, platform, slot);
  if (existsSync(manifest)) {
    try {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const dir of parsed) {
          if (isSafeChildPath(root, dir)) dirs.add(dir);
        }
      }
    } catch {
      // Ignore damaged manifest.
    }
  }
  return [...dirs];
}

// Messages and attachments read from the page are uploaded to the server later and their rows
// deleted once synced, so every row still in these databases exists only on this machine.
export function countQueuedSlotWork(dirs) {
  let unsynced = 0;
  for (const dir of dirs) {
    const file = join(dir, 'queue.sqlite');
    if (!existsSync(file)) continue;
    let db;
    try {
      db = new DatabaseSync(file, {readOnly: true});
      db.exec('PRAGMA busy_timeout = 2000');
      unsynced += db.prepare(`SELECT
        (SELECT count(*) FROM queued_sync_batches) + (SELECT count(*) FROM queued_media) AS unsynced`).get().unsynced;
    } catch {
      // An unreadable database holds nothing that can still be synced.
    } finally {
      if (db?.isOpen) db.close();
    }
  }
  return unsynced;
}

export async function cleanupSlotStorage({
  root,
  owner,
  platform,
  slot,
  session,
  metaUrls,
  metaUrlFile,
  activeQueueDir,
}) {
  const partition = scopedPartitionForSlot(owner, slot, platform);
  const ses = session?.fromPartition?.(partition);
  if (typeof ses?.clearStorageData === 'function') {
    await ses.clearStorageData();
  }
  if (typeof ses?.clearCache === 'function') {
    await ses.clearCache().catch(() => {});
  }

  const bindingFile = slotBindingFilePath(root, owner, platform, slot);
  rmSync(bindingFile, {force: true});

  if (platform === 'meta' && metaUrls && Object.prototype.hasOwnProperty.call(metaUrls, slot)) {
    delete metaUrls[slot];
    if (metaUrlFile) {
      try {
        writeFileSync(metaUrlFile, JSON.stringify(metaUrls));
      } catch {
        // Ignore non-fatal meta history write failure during cleanup.
      }
    }
  }

  const manifest = slotQueueManifestPath(root, owner, platform, slot);
  for (const dir of slotQueueDirs(root, owner, platform, slot, activeQueueDir)) {
    rmSync(dir, {recursive: true, force: true, maxRetries: 3});
  }
  rmSync(manifest, {force: true});
}

export function removeSlotFromStore({slotsByPlatform, slotFiles, platform, slot}) {
  partitionForSlot(slot, platform);
  if (slot === 'primary') {
    throw new Error('主账号不可删除，请使用退出并清空本机登录态');
  }
  const current = slotsByPlatform[platform];
  if (!Array.isArray(current) || !current.includes(slot)) {
    throw new Error('未找到该账号分区');
  }
  const next = current.filter(item => item !== slot);
  if (next.length === 0) {
    throw new Error('至少保留一个账号分区');
  }
  writeFileSync(slotFiles[platform], JSON.stringify(next));
  slotsByPlatform[platform] = next;
  return next;
}
