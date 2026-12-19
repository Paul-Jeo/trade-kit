import {createHash, randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {scopedPartitionForSlot} from './boundaries.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const MAX_TRANSLATION_CACHE_ROWS = 10000;
const PRUNE_TRANSLATION_CACHE_ROWS = 2000;
const maxBytes = 50 * 1024 * 1024;

export async function readSession(tradeKitSession, origin, signal) {
  const response = await tradeKitSession.fetch(new URL('/api/session', origin).href, {
    method: 'GET', credentials: 'include', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!response.ok) {
    const authInvalid = response.status === 401 || response.status === 403;
    throw Object.assign(
      new Error(authInvalid ? '无法确认工作台身份，请重新登录' : '工作台服务暂不可用，请稍后重试'),
      {status: response.status, authInvalid},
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
      throw Object.assign(new Error(error || '同步失败，服务返回 ' + response.status), {status: response.status});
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
    `);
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
    return this.db.prepare(`SELECT (SELECT count(*) FROM queued_sync_batches) AS pendingQueue,
      (SELECT count(*) FROM queued_media) AS pendingMedia`).get();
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

  enqueue({threads, messages}) {
    const byPeer = new Map(threads.map(thread => [thread.peerJid, thread]));
    const seen = this.db.prepare('SELECT signature FROM seen_messages WHERE identity=?');
    const mark = this.db.prepare('INSERT OR REPLACE INTO seen_messages VALUES (?,?)');
    const changed = [];
    this.transaction(() => {
      for (const msg of messages) {
        const identity = hash(JSON.stringify([msg.peerJid, msg.dir, msg.externalMsgId]));
        const signature = hash(JSON.stringify([msg, byPeer.get(msg.peerJid)]));
        if (seen.get(identity)?.signature === signature) continue;
        changed.push(msg);
        mark.run(identity, signature);
      }
      let batch = [];
      let size = 0;
      for (const msg of changed) {
        const length = Buffer.byteLength(JSON.stringify([msg, byPeer.get(msg.peerJid)])) + 8;
        if (size + length > 1900000 && batch.length) {
          this.insertBatch(batch, byPeer);
          batch = [];
          size = 0;
        }
        batch.push(msg);
        size += length;
      }
      if (batch.length) this.insertBatch(batch, byPeer);
    });
  }

  insertBatch(messages, byPeer) {
    const threads = [...new Set(messages.map(msg => msg.peerJid))].map(peer => byPeer.get(peer));
    const json = JSON.stringify({waJid: this.waJid, threads, messages});
    const {lastInsertRowid} = this.db.prepare('INSERT INTO queued_sync_batches(wa_jid,payload_json) VALUES (?,?)')
      .run(this.waJid, json);
    let position = 0;
    for (const {peerJid, externalMsgId, dir, media} of messages) {
      for (const item of media ?? []) {
        if (item.status !== 'too_large' && item.sizeBytes <= maxBytes) {
          this.db.prepare(`INSERT INTO queued_media(wa_jid,filename,size_bytes,batch_id,position,source_json)
            VALUES (?,?,?,?,?,?)`).run(this.waJid, item.filename, item.sizeBytes, lastInsertRowid, position,
            JSON.stringify({waJid: this.waJid, peerJid, externalMsgId, dir}));
        }
        position++;
      }
    }
  }

  async cacheMedia(readMedia, limit = 4) {
    const waiting = this.db.prepare("SELECT * FROM queued_media WHERE status='waiting' ORDER BY attempts,id LIMIT ?").all(limit);
    for (const item of waiting) {
      this.db.prepare('UPDATE queued_media SET attempts=attempts+1 WHERE id=?').run(item.id);
      const bytes = await readMedia(JSON.parse(item.source_json));
      if (!this.db.isOpen) return;
      if (!bytes?.byteLength || bytes.byteLength > maxBytes) continue;
      const localPath = join(this.dir, randomUUID() + '.bin');
      try {
        writeFileSync(localPath, bytes, {flag: 'wx'});
        this.db.prepare(`UPDATE queued_media SET local_path=?, sha256=?, size_bytes=?, status='cached'
          WHERE id=?`).run(localPath, hash(bytes), bytes.byteLength, item.id);
      } catch (error) {
        rmSync(localPath, {force: true});
        throw error;
      }
    }
  }

  async replay(account, request) {
    if (account.waJid !== this.waJid || account.status !== 'active' || !account.id
      || (this.memberId && account.memberId !== this.memberId)) throw new Error('账号未启用');
    const first = this.db.prepare('SELECT * FROM queued_sync_batches ORDER BY id LIMIT 1');
    for (let row; (row = first.get());) {
      try {
        const payload = JSON.parse(row.payload_json);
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
        if (this.db.isOpen) this.db.prepare('UPDATE queued_sync_batches SET attempts=attempts+1,last_error=? WHERE id=?').run(error.message, row.id);
        throw error;
      }
    }
    for (const row of this.db.prepare(`SELECT * FROM queued_media WHERE status='cached' AND wa_account_id=?
      ORDER BY id`).all(account.id)) {
      this.db.prepare('UPDATE queued_media SET attempts=attempts+1 WHERE id=?').run(row.id);
      const sha256 = row.sha256;
      const {exists} = await request('media/check', {waAccountId: account.id, sha256});
      const path = 'media/' + encodeURIComponent(row.media_id);
      let saved;
      if (exists === true) {
        saved = await request(path + '/reuse', {sha256, reuseExisting: true});
      } else {
        const bytes = readFileSync(row.local_path);
        if (hash(bytes) !== sha256) throw new Error('本地附件校验失败');
        saved = await request(path, bytes, sha256);
      }
      if (saved.media?.id !== row.media_id || saved.media.status !== 'uploaded' || saved.media.sha256 !== sha256) {
        throw new Error('服务未确认附件已保存');
      }
      rmSync(row.local_path, {force: true});
      this.db.prepare('DELETE FROM queued_media WHERE id=?').run(row.id);
    }
  }

  close() {
    if (this.db.isOpen) this.db.close();
  }
}
