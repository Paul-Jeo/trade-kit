import assert from 'node:assert/strict';
import test from 'node:test';
import {attachmentMeta, botFileFormat, limitBotImages, MAX_BOT_FILE_BYTES, WEB_SCAN_NOTICE} from '../bot-attachments.ts';
import {readBrowserFileAttachment} from './bot-attachment-files.ts';
import {localTurnBody} from './local-bot-bridge-adapter.ts';

test('Bot formats and native binary upload preserve names, MIME, bytes and old text', async t => {
  for (const ext of ['PDF', 'XLSX', 'CSV', 'TSV', 'DOCX', 'HEIC', 'HEIF', 'PNG', 'JPG', 'JPEG', 'WEBP']) {
    assert.equal(botFileFormat('a.' + ext).ext, '.' + ext.toLowerCase());
  }
  for (const ext of ['doc', 'XLS']) assert.throws(() => botFileFormat('a.' + ext, 'text/plain'), /另存为/);
  const file = new File(['单价,20'], '商品.csv', {type:'text/csv'});
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/bots/attachments/parse');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('content-type'), 'application/octet-stream');
    assert.equal(headers.get('x-file-type'), file.type);
    assert.equal(decodeURIComponent(headers.get('x-file-name')!), file.name);
    assert.equal(init.body, file);
    return Response.json({name:file.name, size:file.size, mimeType:file.type, textExcerpt:'单价,20'});
  });
  assert.equal((await readBrowserFileAttachment(file)).textExcerpt, '单价,20');
  assert.equal((await readBrowserFileAttachment(new File(['hello'], 'a.md'))).textExcerpt, 'hello');
  await assert.rejects(readBrowserFileAttachment(new File([new Uint8Array(MAX_BOT_FILE_BYTES + 1)], 'a.pdf')), /16 MB/);
});

test('one PDF retains only safe metadata, desktop rebalances page slots and Web stays below 256 KiB', () => {
  const image = {name:'page.jpg', mimeType:'image/jpeg', size:300000, dataUrl:'data:image/jpeg;base64,' + 'A'.repeat(400000)};
  const pdf = {name:'合同.pdf', mimeType:'application/pdf', size:800000, parseNotice:'已转图片',
    textExcerpt:'合同'.repeat(8192), pageImages:[image, image, image]};
  assert.deepEqual(attachmentMeta(pdf), {name:pdf.name, size:pdf.size, mimeType:pdf.mimeType, parseNotice:pdf.parseNotice});
  const prepared = limitBotImages([pdf, pdf, image]);
  assert.equal(prepared[1].pageImages?.length, 2);
  assert.match(prepared[1].parseNotice!, /仅发送 2 页/);
  assert.equal(pdf.pageImages.length, 3);
  const body = localTurnBody({botName:'Bot', chatId:'c', prompt:'检查', attachments:Array(6).fill(pdf)}, 'r');
  assert.ok(Buffer.byteLength(body) <= 262144);
  assert.ok(body.includes(WEB_SCAN_NOTICE));
  assert.match(body, /摘录已缩短/);
  assert.doesNotMatch(body, /dataUrl|pageImages|base64/);
  assert.equal(JSON.parse(body).attachments.length, 6);
});
