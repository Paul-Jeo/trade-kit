import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {memberNamespace} from './boundaries.mjs';
import {LocalQueue} from './local-queue.mjs';
import {
  cleanupSlotStorage,
  countQueuedSlotWork,
  slotQueueDirs,
  slotQueueManifestPath,
  trackSlotQueueDir,
} from './slot-manager.mjs';

const owner = {origin: 'https://trade.example', workspaceId: 'ws1', memberId: 'm1'};
const slot = '11111111-2222-3333-4444-555555555555';

function makeTempDir(t, prefix) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 3}));
  return dir;
}

function queueWithRows(root, targetSlot, waJid, batches, media) {
  const queue = new LocalQueue(root, owner, targetSlot, waJid, 'whatsapp');
  const insertBatch = queue.db.prepare('INSERT INTO queued_sync_batches(wa_jid,payload_json) VALUES (?,?)');
  const insertMedia = queue.db.prepare('INSERT INTO queued_media(wa_jid,source_json) VALUES (?,?)');
  for (let i = 0; i < batches; i++) insertBatch.run(waJid, '[]');
  for (let i = 0; i < media; i++) insertMedia.run(waJid, '{}');
  return queue;
}

test('unsynced messages are counted across every queue directory of the slot, including while a queue is open', t => {
  const root = makeTempDir(t, 'slot-queue-');
  mkdirSync(join(root, memberNamespace(owner)), {recursive: true});
  const live = queueWithRows(root, slot, '123@c.us', 2, 1);
  trackSlotQueueDir(root, owner, 'whatsapp', slot, live.dir);
  // An earlier login of the same slot left its own queue behind.
  const earlier = queueWithRows(root, slot, '456@c.us', 1, 0);
  trackSlotQueueDir(root, owner, 'whatsapp', slot, earlier.dir);
  earlier.close();
  // Another slot's queue must not count.
  const other = queueWithRows(root, 'primary', '123@c.us', 5, 5);
  other.close();
  // Attachments quarantined after failed uploads are still data the server never received.
  live.db.prepare("UPDATE queued_media SET status='quarantined'").run();

  const dirs = slotQueueDirs(root, owner, 'whatsapp', slot, live.dir);
  assert.deepEqual(new Set(dirs), new Set([live.dir, earlier.dir]));
  assert.equal(countQueuedSlotWork(dirs), 4);

  // Uploading deletes the rows; a synced queue counts as empty.
  live.db.exec('DELETE FROM queued_sync_batches; DELETE FROM queued_media');
  assert.equal(countQueuedSlotWork(dirs), 1);
  live.close();

  assert.equal(countQueuedSlotWork([]), 0);
  assert.equal(countQueuedSlotWork([join(root, 'missing')]), 0);
});

test('only directories inside the app data belong to a slot, and an unreadable database counts as nothing', t => {
  const root = makeTempDir(t, 'slot-queue-');
  const outside = makeTempDir(t, 'slot-outside-');
  mkdirSync(join(root, memberNamespace(owner)), {recursive: true});
  const inside = queueWithRows(root, slot, '123@c.us', 1, 0);
  trackSlotQueueDir(root, owner, 'whatsapp', slot, inside.dir);
  inside.close();
  const broken = queueWithRows(root, slot, '789@c.us', 1, 0);
  broken.close();
  writeFileSync(join(broken.dir, 'queue.sqlite'), 'dummy');

  const manifest = slotQueueManifestPath(root, owner, 'whatsapp', slot);
  writeFileSync(manifest, JSON.stringify([inside.dir, broken.dir, outside, join(root, '..', 'escape')]));
  const dirs = slotQueueDirs(root, owner, 'whatsapp', slot, outside);
  assert.deepEqual(new Set(dirs), new Set([inside.dir, broken.dir]));
  assert.equal(countQueuedSlotWork(dirs), 1);

  writeFileSync(manifest, '{not json');
  assert.deepEqual(slotQueueDirs(root, owner, 'whatsapp', slot), []);
  assert.equal(existsSync(outside), true);
});

test('cleanup removes exactly the directories the count looked at', async t => {
  const root = makeTempDir(t, 'slot-queue-');
  mkdirSync(join(root, memberNamespace(owner)), {recursive: true});
  const live = queueWithRows(root, slot, '123@c.us', 1, 2);
  trackSlotQueueDir(root, owner, 'whatsapp', slot, live.dir);
  live.close();
  const keep = queueWithRows(root, 'primary', '123@c.us', 1, 0);
  keep.close();

  assert.equal(countQueuedSlotWork(slotQueueDirs(root, owner, 'whatsapp', slot)), 3);
  await cleanupSlotStorage({
    root, owner, platform: 'whatsapp', slot, session: null, metaUrls: null, metaUrlFile: null, activeQueueDir: null,
  });
  assert.equal(existsSync(live.dir), false);
  assert.equal(existsSync(keep.dir), true);
  assert.equal(existsSync(slotQueueManifestPath(root, owner, 'whatsapp', slot)), false);
  assert.equal(countQueuedSlotWork(slotQueueDirs(root, owner, 'whatsapp', slot)), 0);
});
