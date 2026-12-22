import {createHash, randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {readFile, rm, writeFile} from 'node:fs/promises';
import {setImmediate} from 'node:timers/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {scopedPartitionForSlot} from './boundaries.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const MAX_TRANSLATION_CACHE_ROWS = 10000;
const PRUNE_TRANSLATION_CACHE_ROWS = 2000;
const maxBytes = 50 * 1024 * 1024;

const maxAttempts = 5;

function retryAfterSec(response) {
  const value = response.headers?.get('Retry-After')?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  if (!/^[a-z]{3}/i.test(value)) return undefined;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

export async function mediaHash(bytes) {
  const digest = createHash('sha256');
  const chunk = 1024 * 1024;
  for (let offset = 0; offset < bytes.byteLength; offset += chunk) {
    if (offset) await setImmediate();
    digest.update(bytes.subarray(offset, offset + chunk));
  }
  return digest.digest('hex');
}

export async function readSession(tradeKitSession, origin, signal) {
  const response = await tradeKitSession.fetch(new URL('/api/session', origin).href, {
    method: 'GET', credentials: 'include', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!response.ok) {
    const authInvalid = response.status === 401 || response.status === 403;
    throw Object.assign(
      new Error(authInvalid ? '无法确认工作台身份，请重新登录' : '工作台服务暂不可用，请稍后重试'),
      {status: response.status, authInvalid, retryAfterSec: retryAfterSec(response)},
    );
  }
  return response.json();
}

export function chatClient(tradeKitSession, origin, signal) {
  return async (path, payload, sha256) => {
    const url = new URL('/api/chat/' + path, origin);
    const response = await tradeKitSession.fetch(url.href, {
      credentials: 'include', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(sha256 ? 120000 : 30000)]),
      method: sha256 ? 'PUT' : payload ? 'POST' : 'GET',
      headers: sha256 ? {'Content-Type': 'application/octet-stream', 'x-media-sha256': sha256}
        : {'Content-Type': 'application/json'},
      body: sha256 ? payload : JSON.stringify(payload),
    });
    if (!response.ok) {
      const {error} = await response.json().catch(() => ({}));
      throw Object.assign(new Error(error || '同步失败，服务返回 ' + response.status),
        {status: response.status, retryAfterSec: retryAfterSec(response)});
    }
    return response.json();
  };
}

export class LocalQueue {
  constructor(root, identity, slot, waJid, platform = 'whatsapp') {
    this.waJid = waJid;
    this.memberId = identity.memberId;
    const key = typeof identity === 'string' ? [identity, slot, waJid]
      : [scopedPartitionForSlot(identity, slot, platform), waJid];
    this.dir = join(root, hash(JSON.stringify(key)));
    mkdirSync(this.dir, {recursive: true});
    this.db = new DatabaseSync(join(this.dir, 'queue.sqlite'));
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS queued_sync_batches(
        id INTEGER PRIMARY KEY AUTOINCREMENT, wa_jid TEXT NOT NULL, payload_json TEXT NOT NULL,
        attempts INTEGER DEFAULT 0, last_error TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE IF NOT EXISTS queued_media(
        id INTEGER PRIMARY KEY AUTOINCREMENT, media_id TEXT, wa_account_id TEXT, wa_jid TEXT NOT NULL,
        sha256 TEXT, filename TEXT, local_path TEXT, size_bytes INTEGER, status TEXT DEFAULT 'waiting',
        attempts INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        batch_id INTEGER, position INTEGER, source_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS translation_cache(
        cache_key TEXT PRIMARY KEY, translated_text TEXT NOT NULL,
        source_lang TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_translation_cache_updated ON translation_cache(updated_at);
      CREATE TABLE IF NOT EXISTS seen_messages(identity TEXT PRIMARY KEY, signature TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS seen_threads(peer_jid TEXT PRIMARY KEY, signature TEXT NOT NULL);
    `);
    this.recoveredThrough = this.db.prepare('SELECT COALESCE(max(id),0) AS id FROM queued_sync_batches').get().id;
    this.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('queued_sync_batches') WHERE name='status'").get()) {
        this.db.exec("ALTER TABLE queued_sync_batches ADD COLUMN status TEXT DEFAULT 'pending'");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('queued_media') WHERE name='last_error'").get()) {
        this.db.exec("ALTER TABLE queued_media ADD COLUMN last_error TEXT DEFAULT ''");
      }
    });
  }

  translationCacheKey({peerJid, externalMsgId, bodyText, targetLang = 'zh'}) {
    return hash(JSON.stringify([this.waJid, peerJid, externalMsgId, bodyText, targetLang]));
  }

  getTranslation(params) {
    const row = this.db.prepare('SELECT translated_text, source_lang FROM translation_cache WHERE cache_key=?')
      .get(this.translationCacheKey(params));
    return row ? {translatedText: row.translated_text, sourceLang: row.source_lang} : null;
  }

  putTranslation(params, {translatedText, sourceLang = ''}) {
    if (typeof translatedText !== 'string' || !translatedText.trim()) return;
    this.db.prepare('INSERT OR REPLACE INTO translation_cache VALUES (?,?,?,?)')
      .run(this.translationCacheKey(params), translatedText, sourceLang, Date.now());
    if (this.db.prepare('SELECT count(*) AS n FROM translation_cache').get().n > MAX_TRANSLATION_CACHE_ROWS) {
      this.db.prepare(`DELETE FROM translation_cache WHERE rowid IN
        (SELECT rowid FROM translation_cache ORDER BY updated_at, rowid LIMIT ?)`).run(PRUNE_TRANSLATION_CACHE_ROWS);
    }
  }

  counts() {
    return this.db.prepare(`SELECT (SELECT count(*) FROM queued_sync_batches WHERE status='pending') AS pendingQueue,
      (SELECT count(*) FROM queued_media WHERE status!='quarantined') AS pendingMedia`).get();
  }

  transaction(run) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      run();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  enqueue({threads, messages, syncSource, realtimeSince}) {
    const byPeer = new Map(threads.map(thread => [thread.peerJid, thread]));
    const seen = this.db.prepare('SELECT signature FROM seen_messages WHERE identity=?');
    const mark = this.db.prepare('INSERT OR REPLACE INTO seen_messages VALUES (?,?)');
    const seenThread = this.db.prepare('SELECT signature FROM seen_threads WHERE peer_jid=?');
    const markThread = this.db.prepare('INSERT OR REPLACE INTO seen_threads VALUES (?,?)');
    const updated = new Map();
    this.transaction(() => {
      for (const [peer, thread] of byPeer) {
        const signature = hash(JSON.stringify(thread));
        if (syncSource !== 'reconcile' && seenThread.get(peer)?.signature === signature) continue;
        updated.set(peer, thread);
        markThread.run(peer, signature);
      }
      const overhead = Buffer.byteLength(JSON.stringify({waJid: this.waJid, threads: [], messages: []}));
      let batch = [];
      let size = overhead;
      const metadata = new Map();
      const flush = () => {
        if (batch.length || metadata.size) this.insertBatch(batch, [...metadata.values()], syncSource);
        batch = [];
        metadata.clear();
        size = overhead;
      };
      const bytes = value => Buffer.byteLength(JSON.stringify(value)) + 1;
      for (const msg of messages) {
        const identity = hash(JSON.stringify([msg.peerJid, msg.dir, msg.externalMsgId ?? {canonicalKey: msg.canonicalKey}]));
        const signature = hash(JSON.stringify(msg));
        const previous = seen.get(identity)?.signature;
        if (previous === signature) continue;
        mark.run(identity, signature);
        const thread = byPeer.get(msg.peerJid);
        // Upgrade legacy signatures without replaying an unchanged snapshot.
        if (previous && previous === hash(JSON.stringify([msg, thread]))) continue;
        const archived = syncSource === 'realtime' && (msg.fromHistory || Date.parse(msg.sentAt) < realtimeSince);
        const entry = archived ? {...msg, syncSource: 'history'} : msg;
        const length = bytes(entry);
        const extra = thread && !metadata.has(msg.peerJid) ? bytes(thread) : 0;
        if (batch.length >= 200 || size + length + extra > 1_900_000) flush();
        if (thread && !metadata.has(msg.peerJid)) {
          metadata.set(msg.peerJid, thread);
          updated.delete(msg.peerJid);
          size += bytes(thread);
        }
        batch.push(entry);
        size += length;
      }
      for (const [peer, thread] of updated) {
        const length = bytes(thread);
        if (metadata.size >= 200 || size + length > 1_900_000) flush();
        metadata.set(peer, thread);
        size += length;
      }
      flush();
    });
  }

  insertBatch(messages, threads, syncSource) {
    const json = JSON.stringify({waJid: this.waJid, threads, messages, syncSource});
    const {lastInsertRowid} = this.db.prepare('INSERT INTO queued_sync_batches(wa_jid,payload_json) VALUES (?,?)')
      .run(this.waJid, json);
    let position = 0;
    for (const {peerJid, externalMsgId, canonicalKey, dir, media} of messages) {
      for (const item of media ?? []) {
        if (item.status !== 'too_large' && item.sizeBytes <= maxBytes) {
          this.db.prepare(`INSERT INTO queued_media(wa_jid,filename,size_bytes,batch_id,position,source_json)
            VALUES (?,?,?,?,?,?)`).run(this.waJid, item.filename, item.sizeBytes, lastInsertRowid, position,
            JSON.stringify({waJid: this.waJid, peerJid, externalMsgId, canonicalKey, dir}));
        }
        position++;
      }
    }
  }

  hasQuarantined() {
    return Boolean(this.db.prepare(`SELECT 1 FROM queued_sync_batches WHERE status='quarantined'
      UNION ALL SELECT 1 FROM queued_media WHERE status='quarantined' LIMIT 1`).get());
  }

  retryQuarantined() {
    this.transaction(() => {
      this.db.exec(`UPDATE queued_sync_batches SET status='pending',attempts=0,last_error='' WHERE status='quarantined';
        UPDATE queued_media SET status=CASE WHEN local_path IS NULL THEN 'waiting' ELSE 'cached' END,
          attempts=0,last_error='' WHERE status='quarantined'`);
    });
  }

  mediaFailed(item, error) {
    const missing = error.code === 'ENOENT';
    const status = item.attempts + 1 >= maxAttempts ? 'quarantined' : missing ? 'waiting' : item.status;
    this.db.prepare('UPDATE queued_media SET attempts=attempts+1,last_error=?,status=?,local_path=? WHERE id=?')
      .run(error.message, status, missing ? null : item.local_path, item.id);
  }

  async cacheMedia(readMedia, limit = 4) {
    const waiting = this.db.prepare("SELECT * FROM queued_media WHERE status='waiting' ORDER BY attempts,id LIMIT ?").all(limit);
    for (const item of waiting) {
      let localPath;
      try {
        const bytes = await readMedia(JSON.parse(item.source_json));
        if (!this.db.isOpen) return;
        if (!bytes?.byteLength || bytes.byteLength > maxBytes) throw new Error('无法读取附件或附件过大');
        const sha256 = await mediaHash(bytes);
        localPath = join(this.dir, randomUUID() + '.bin');
        await writeFile(localPath, bytes, {flag: 'wx'});
        if (!this.db.isOpen) return rm(localPath, {force: true});
        this.db.prepare(`UPDATE queued_media SET local_path=?, sha256=?, size_bytes=?, status='cached',
          attempts=0,last_error='' WHERE id=?`).run(localPath, sha256, bytes.byteLength, item.id);
      } catch (error) {
        if (localPath && error.code !== 'EEXIST') await rm(localPath, {force: true}).catch(() => {});
        if (!this.db.isOpen || error.name === 'AbortError') return;
        this.mediaFailed(item, error);
      }
    }
  }

  async replay(account, request) {
    if (account.waJid !== this.waJid || account.status !== 'active' || !account.id
      || (this.memberId && account.memberId !== this.memberId)) throw new Error('账号未启用');
    const first = this.db.prepare("SELECT * FROM queued_sync_batches WHERE status='pending' ORDER BY id LIMIT 1");
    for (let row; (row = first.get());) {
      try {
        const payload = JSON.parse(row.payload_json);
        const delayed = row.id <= this.recoveredThrough || row.attempts || Date.now() - Date.parse(row.created_at + 'Z') > 30000;
        if (payload.syncSource === 'realtime' && delayed) {
          payload.syncSource = 'history';
        }
        const {mediaIds} = await request('sync', payload);
        const expected = payload.messages.reduce((count, msg) => count + (msg.media?.length ?? 0), 0);
        if (!Array.isArray(mediaIds) || mediaIds.length !== expected) throw new Error('同步返回的附件数量不符');
        this.transaction(() => {
          for (const item of this.db.prepare('SELECT id,position FROM queued_media WHERE batch_id=?').all(row.id)) {
            const id = mediaIds[item.position];
            if (!id || typeof id !== 'string') throw new Error('附件编号缺失');
            this.db.prepare('UPDATE queued_media SET media_id=?,wa_account_id=?,batch_id=NULL WHERE id=?')
              .run(id, account.id, item.id);
          }
          this.db.prepare('DELETE FROM queued_sync_batches WHERE id=?').run(row.id);
        });
      } catch (error) {
        if (!this.db.isOpen) throw error;
        const permanent = error.status === 400 || error.status === 413;
        this.transaction(() => {
          this.db.prepare('UPDATE queued_sync_batches SET attempts=attempts+1,last_error=?,status=? WHERE id=?')
            .run(error.message, permanent ? 'quarantined' : 'pending', row.id);
          if (permanent) this.db.prepare("UPDATE queued_media SET status='quarantined',last_error=? WHERE batch_id=?")
            .run(error.message, row.id);
        });
        if (!permanent) throw error;
      }
    }
    let firstError;
    const unavailable = new Set();
    for (const row of this.db.prepare(`SELECT * FROM queued_media WHERE status='cached' AND wa_account_id=?
      ORDER BY id`).all(account.id)) {
      if (unavailable.has(row.sha256)) continue;
      try {
        await this.upload(row, account, request);
        this.db.prepare('DELETE FROM queued_media WHERE id=?').run(row.id);
      } catch (error) {
        if (!this.db.isOpen || error.name === 'AbortError' || [401, 403].includes(error.status)) throw error;
        firstError ??= error;
        if (error.status === 503 && row.attempts + 1 < maxAttempts) unavailable.add(row.sha256);
        this.mediaFailed(row, error);
        continue;
      }
      try {
        await rm(row.local_path, {force: true});
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError) throw firstError;
  }

  async upload(row, account, request) {
    const {sha256} = row;
    const {exists} = await request('media/check', {waAccountId: account.id, sha256});
    const path = 'media/' + encodeURIComponent(row.media_id);
    let saved;
    if (exists === true) {
      saved = await request(path + '/reuse', {sha256, reuseExisting: true});
    } else {
      const bytes = await readFile(row.local_path);
      if (await mediaHash(bytes) !== sha256) throw new Error('本地附件校验失败');
      saved = await request(path, bytes, sha256);
    }
    if (saved.media?.id !== row.media_id || saved.media.status !== 'uploaded' || saved.media.sha256 !== sha256) {
      throw new Error('服务未确认附件已保存');
    }
  }

  close() {
    if (this.db.isOpen) this.db.close();
  }
}
