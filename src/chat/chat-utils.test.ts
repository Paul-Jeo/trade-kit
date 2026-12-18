import assert from 'node:assert/strict';
import test from 'node:test';
import type {ChatMediaItem, ChatMessage, ChatThread, WaAccount} from '../chat-types.ts';
import type {Customer} from '../domain.ts';
import {MAX_CHAT_SEARCH_LENGTH, buildThreadsQuery, fetchChatAccounts} from './chat-client.ts';
import {
  CHAT_FOREIGN_LANGUAGE_OPTIONS,
  MAX_DRAFT_CODE_POINTS,
  accountDisplayLabel,
  accountSelfReportedInfo,
  accountStatusLabel,
  accountsForMember,
  canTranslateMessage,
  chatLanguageLabel,
  chatPlatformLabel,
  countCodePoints,
  formatAccountIdentifier,
  formatAccountOptionLabel,
  formatFileSize,
  formatMessageTime,
  formatThreadTime,
  isForeignChatLanguage,
  isInlineImageMedia,
  isInlineImageMime,
  mediaDownloadUrl,
  mediaStatusLabel,
  memberOptionsFromAccounts,
  mergeMoreThreads,
  mergeOlderMessages,
  messageEditLabel,
  messagePreviewText,
  normalizeChatLangCode,
  pendingAccounts,
  resolveDefaultTargetLang,
  sortCustomerOptions,
  stripJid,
  threadDisplayTitle,
  threadSecondaryInfo,
} from './chat-utils.ts';

function makeAccount(overrides: Partial<WaAccount> = {}): WaAccount {
  return {
    id: 'acc-1',
    memberId: 'mem-1',
    memberName: '张三',
    waJid: '8613800138000@s.whatsapp.net',
    displayPhone: '+86 138 0013 8000',
    label: '华南外贸号',
    status: 'active',
    lastCursor: 0,
    lastSeenAt: null,
    createdAt: '2026-12-10T08:00:00Z',
    updatedAt: '2026-12-10T08:00:00Z',
    ...overrides,
  };
}

function makeThread(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: 'thr-1',
    waAccountId: 'acc-1',
    memberId: 'mem-1',
    memberName: '张三',
    peerJid: '84901234567@s.whatsapp.net',
    peerPhone: '+84 90 123 4567',
    peerName: 'Nguyen Van A',
    isGroup: false,
    customerId: null,
    customer: null,
    customerCandidates: [],
    detectedLang: 'vi',
    lastMessageAt: '2026-12-17T01:00:00Z',
    lastDirection: 'in',
    lastPreview: 'Xin chao, bao gia giup toi',
    needsReply: true,
    messageCount: 12,
    ...overrides,
  };
}

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    waAccountId: 'acc-1',
    threadId: 'thr-1',
    externalMsgId: 'ext-1',
    canonicalKey: null,
    direction: 'in',
    msgType: 'chat',
    bodyText: 'Hello',
    translatedText: '',
    translatedLang: '',
    ack: null,
    sentAt: '2026-12-17T01:00:00Z',
    firstSentAt: null,
    editedAt: null,
    deletedAt: null,
    media: [],
    revisionsCount: 0,
    ...overrides,
  };
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'cust-1',
    name: '河内明光玻璃',
    address: 'Hanoi',
    contact: 'Nguyen',
    phone: '+84 90 123 4567',
    registration: '',
    email: '',
    note: '',
    disabled: false,
    version: 1,
    updated: '2026-12-10',
    ...overrides,
  };
}

test('isInlineImageMime and isInlineImageMedia only trust server-sniffed detectedMime when uploaded', () => {
  assert.equal(isInlineImageMime('image/png'), true);
  assert.equal(isInlineImageMime('IMAGE/JPEG; charset=utf-8'), true);
  assert.equal(isInlineImageMime('image/webp'), true);
  assert.equal(isInlineImageMime('image/gif'), true);
  assert.equal(isInlineImageMime('image/svg+xml'), false);
  assert.equal(isInlineImageMime('application/pdf'), false);
  assert.equal(isInlineImageMime(''), false);
  assert.equal(isInlineImageMime(null), false);

  const base: ChatMediaItem = {
    id: 'm-1',
    messageId: 'msg-1',
    sha256: 'a'.repeat(64),
    detectedMime: 'image/png',
    clientMime: 'image/png',
    filename: 'photo.png',
    sizeBytes: 2048,
    status: 'uploaded',
  };
  assert.equal(isInlineImageMedia(base), true);
  assert.equal(isInlineImageMedia({...base, status: 'pending'}), false);
  assert.equal(isInlineImageMedia({...base, status: 'too_large'}), false);
  assert.equal(isInlineImageMedia({...base, status: 'failed'}), false);
  // NIT 2 regression: never fall back to client-reported MIME when detectedMime is empty or non-image.
  const spoofedEmpty: ChatMediaItem = {...base, detectedMime: '', clientMime: 'image/png'};
  const spoofedOctet: ChatMediaItem = {...base, detectedMime: 'application/octet-stream', clientMime: 'image/png'};
  assert.equal(isInlineImageMedia(spoofedEmpty), false);
  assert.equal(isInlineImageMedia(spoofedOctet), false);
  assert.equal(mediaDownloadUrl('abc-123'), '/api/chat/media/abc-123');
});

test('formatFileSize formats bytes, KB, MB, and GB cleanly', () => {
  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(-10), '0 B');
  assert.equal(formatFileSize(Number.NaN), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(1024), '1 KB');
  assert.equal(formatFileSize(1536), '1.5 KB');
  assert.equal(formatFileSize(24 * 1024), '24 KB');
  assert.equal(formatFileSize(1024 * 1024), '1 MB');
  assert.equal(formatFileSize(12.5 * 1024 * 1024), '12.5 MB');
  assert.equal(formatFileSize(2 * 1024 * 1024 * 1024), '2 GB');
});

test('formatThreadTime and formatMessageTime handle today, yesterday, same year, and prior year in Asia/Shanghai', () => {
  const now = new Date('2026-12-17T10:30:00+08:00');
  assert.equal(formatThreadTime('2026-12-17T00:05:00+08:00', now), '00:05');
  assert.equal(formatThreadTime('2026-12-16T23:55:00+08:00', now), '昨天');
  assert.equal(formatThreadTime('2026-11-02T14:20:00+08:00', now), '11-02');
  assert.equal(formatThreadTime('2025-12-31T18:00:00+08:00', now), '2025-12-31');
  assert.equal(formatThreadTime(null, now), '');
  assert.equal(formatThreadTime('not-a-date', now), '');

  assert.equal(formatMessageTime('2026-12-17T09:05:00+08:00', now), '09:05');
  assert.equal(formatMessageTime('2026-12-16T21:15:00+08:00', now), '昨天 21:15');
  assert.equal(formatMessageTime('2026-11-02T14:20:00+08:00', now), '11-02 14:20');
  assert.equal(formatMessageTime('2025-08-01T08:00:00+08:00', now), '2025-08-01 08:00');
});

test('account helpers filter pending accounts, preserve full waJid to distinguish duplicates, and group members', () => {
  const accounts = [
    makeAccount({id: 'a1', memberId: 'm1', memberName: '李四', status: 'active'}),
    makeAccount({id: 'a2', memberId: 'm2', memberName: '王五', status: 'pending', label: 'Origin', displayPhone: '123456', waJid: '11445566@c.us'}),
    makeAccount({id: 'a3', memberId: 'm2', memberName: '王五', status: 'pending', label: 'Origin', displayPhone: '123456', waJid: '12445566@c.us'}),
    makeAccount({id: 'a4', memberId: 'm1', memberName: '李四', status: 'disabled', label: '旧号', displayPhone: '', waJid: '8613000000000@s.whatsapp.net'}),
  ];
  assert.deepEqual(pendingAccounts(accounts).map(a => a.id), ['a2', 'a3']);
  assert.equal(accountStatusLabel('pending'), '待审批');
  assert.equal(accountStatusLabel('active'), '已启用');
  assert.equal(accountStatusLabel('disabled'), '已停用');

  // B7 regression: waJid appears first so accounts with identical label and displayPhone are distinguishable even when truncated.
  const labelA2 = accountDisplayLabel(accounts[1]);
  const labelA3 = accountDisplayLabel(accounts[2]);
  assert.notEqual(labelA2, labelA3);
  assert.equal(labelA2, '11445566@c.us · Origin · 123456');
  assert.equal(labelA3, '12445566@c.us · Origin · 123456');
  assert.equal(accountSelfReportedInfo(accounts[1]), 'Origin · 123456');
  assert.equal(accountDisplayLabel(accounts[3]), '8613000000000@s.whatsapp.net · 旧号');

  const longA = makeAccount({
    id: 'long-a',
    memberName: 'Member',
    label: 'Trade Service Shanghai',
    displayPhone: '123456',
    waJid: '8613800138010@s.whatsapp.net',
    status: 'active',
  });
  const longB = makeAccount({
    id: 'long-b',
    memberName: 'Member',
    label: 'Trade Service Shanghai',
    displayPhone: '123456',
    waJid: '8613800138011@s.whatsapp.net',
    status: 'active',
  });
  const optA = formatAccountOptionLabel(longA, {includeMemberName: true});
  const optB = formatAccountOptionLabel(longB, {includeMemberName: true});
  assert.equal(optA, '8613800138010@s.whatsapp.net · Member · Trade Service Shanghai · 123456');
  assert.equal(optB, '8613800138011@s.whatsapp.net · Member · Trade Service Shanghai · 123456');
  assert.equal(optA.startsWith(longA.waJid), true);
  assert.equal(optB.startsWith(longB.waJid), true);
  assert.equal(
    formatAccountOptionLabel(accounts[1]),
    '11445566@c.us · Origin · 123456（待审批）',
  );

  assert.equal(stripJid('84901234567@s.whatsapp.net'), '84901234567');
  assert.equal(stripJid('8613800138000@c.us'), '8613800138000');
  assert.equal(stripJid('1203630123@g.us'), '1203630123');
  assert.equal(stripJid('zalo:123456789012345678'), '123456789012345678');
  assert.equal(stripJid('ZALO:abc_123'), 'abc_123');
  assert.equal(chatPlatformLabel('whatsapp'), 'WhatsApp');
  assert.equal(chatPlatformLabel('zalo'), 'Zalo');
  assert.equal(formatAccountIdentifier('zalo:123456789'), '123456789');
  assert.equal(formatAccountIdentifier('8613800138000@c.us'), '8613800138000@c.us');

  const zaloAccount = makeAccount({
    id: 'z-1',
    memberName: '李四',
    waJid: 'zalo:9988776655',
    label: 'Minh Store',
    displayPhone: '',
    status: 'active',
  });
  assert.equal(accountSelfReportedInfo(zaloAccount), 'Minh Store');
  assert.equal(accountDisplayLabel(zaloAccount), 'Minh Store · 9988776655');
  assert.equal(formatAccountOptionLabel(zaloAccount), 'Minh Store · 9988776655');
  assert.equal(
    formatAccountOptionLabel(zaloAccount, {includeMemberName: true}),
    'Minh Store · 李四 · 9988776655',
  );
  assert.equal(
    formatAccountOptionLabel({...zaloAccount, status: 'pending'}),
    'Minh Store · 9988776655（待审批）',
  );
  assert.equal(
    formatAccountOptionLabel({...zaloAccount, label: ''}),
    '9988776655',
  );
  assert.equal(
    threadDisplayTitle(
      makeThread({peerName: '', peerPhone: '', peerJid: 'zalo:55667788'}),
    ),
    '55667788',
  );
  assert.deepEqual(memberOptionsFromAccounts(accounts).map(m => m.id), ['m1', 'm2']);
  assert.deepEqual(accountsForMember(accounts, 'm1').map(a => a.id), ['a1', 'a4']);
  assert.deepEqual(accountsForMember(accounts, '').map(a => a.id), ['a1', 'a2', 'a3', 'a4']);
});

test('thread and message display helpers return clean Chinese labels', () => {
  const unlinked = makeThread();
  assert.equal(threadDisplayTitle(unlinked), 'Nguyen Van A');
  assert.equal(threadSecondaryInfo(unlinked), '+84 90 123 4567');

  const linked = makeThread({
    customerId: 'cust-1',
    customer: {id: 'cust-1', name: '河内明光玻璃', phone: '+84 90 123 4567', contact: 'Nguyen'},
  });
  assert.equal(threadDisplayTitle(linked), '河内明光玻璃');
  assert.equal(threadSecondaryInfo(linked), 'Nguyen Van A · +84 90 123 4567');

  const groupThread = makeThread({isGroup: true, peerName: '越南项目群', peerPhone: ''});
  assert.equal(threadSecondaryInfo(groupThread), '群聊');

  assert.equal(messagePreviewText(makeThread({lastPreview: 'hello\nworld', lastDirection: 'in'})), 'hello world');
  assert.equal(messagePreviewText(makeThread({lastPreview: '收到，马上发报价', lastDirection: 'out'})), '我：收到，马上发报价');
  assert.equal(messagePreviewText(makeThread({lastPreview: '   '})), '暂无文字内容');

  assert.equal(mediaStatusLabel('too_large'), '原件超 50MB 未留存');
  assert.equal(mediaStatusLabel('pending'), '原件待留存');
  assert.equal(mediaStatusLabel('failed'), '留存失败');
  assert.equal(mediaStatusLabel('uploaded'), '');

  assert.equal(messageEditLabel({editedAt: null, revisionsCount: 0}), '');
  assert.equal(messageEditLabel({editedAt: '2026-12-17T02:00:00Z', revisionsCount: 0}), '已编辑');
  assert.equal(messageEditLabel({editedAt: '2026-12-17T02:00:00Z', revisionsCount: 2}), '已编辑（2 次修改）');
});

test('sortCustomerOptions prioritizes candidates, filters disabled customers, and matches queries', () => {
  const customers = [
    makeCustomer({id: 'c1', name: '北方贸易', phone: '+84 111'}),
    makeCustomer({id: 'c2', name: '河内明光玻璃', phone: '+84 90 123 4567'}),
    makeCustomer({id: 'c3', name: '停用客户', disabled: true}),
  ];
  const candidates = [{id: 'c2', name: '河内明光玻璃', phone: '+84 90 123 4567', contact: 'Nguyen'}];
  const all = sortCustomerOptions(customers, candidates, '');
  assert.deepEqual(all.recommended.map(c => c.id), ['c2']);
  assert.deepEqual(all.others.map(c => c.id), ['c1']);

  const filtered = sortCustomerOptions(customers, candidates, '90 123');
  assert.deepEqual(filtered.recommended.map(c => c.id), ['c2']);
  assert.deepEqual(filtered.others, []);
});

test('merge helpers deduplicate paged messages and threads while preserving order', () => {
  const m1 = makeMessage({id: 'm1'});
  const m2 = makeMessage({id: 'm2'});
  const m3 = makeMessage({id: 'm3'});
  assert.deepEqual(mergeOlderMessages([m1, m2], [m2, m3]).map(m => m.id), ['m1', 'm2', 'm3']);

  const t1 = makeThread({id: 't1'});
  const t2 = makeThread({id: 't2'});
  const t3 = makeThread({id: 't3'});
  assert.deepEqual(mergeMoreThreads([t1, t2], [t2, t3]).map(t => t.id), ['t1', 't2', 't3']);
});

test('buildThreadsQuery omits empty optional parameters and clamps search length to 256', () => {
  assert.equal(buildThreadsQuery({}), 'limit=50&offset=0');
  assert.equal(buildThreadsQuery({memberId: '', accountId: '', q: '   ', needsReply: false}), 'limit=50&offset=0');
  assert.equal(
    buildThreadsQuery({
      limit: 20,
      offset: 40,
      memberId: '11111111-1111-4111-8111-111111111111',
      accountId: '22222222-2222-4222-8222-222222222222',
      q: '玻璃',
      needsReply: true,
    }),
    'limit=20&offset=40&memberId=11111111-1111-4111-8111-111111111111&accountId=22222222-2222-4222-8222-222222222222&q=%E7%8E%BB%E7%92%83&needsReply=1',
  );
  const longQuery = 'a'.repeat(300);
  const parsed = new URLSearchParams(buildThreadsQuery({q: longQuery}));
  assert.equal(parsed.get('q')?.length, MAX_CHAT_SEARCH_LENGTH);
  assert.equal(buildThreadsQuery({platform: 'zalo'}), 'limit=50&offset=0&platform=zalo');
  assert.equal(buildThreadsQuery({platform: 'meta'}), 'limit=50&offset=0&platform=meta');
  assert.equal(
    buildThreadsQuery({platform: 'whatsapp', needsReply: true}),
    'limit=50&offset=0&platform=whatsapp&needsReply=1',
  );
});

test('Meta Business stripJid, platform label, account formatting, and fetchChatAccounts query work cleanly', async () => {
  assert.equal(chatPlatformLabel('whatsapp'), 'WhatsApp');
  assert.equal(chatPlatformLabel('zalo'), 'Zalo');
  assert.equal(chatPlatformLabel('meta'), 'Meta Business');

  assert.equal(stripJid('meta:100001234567890_99887766'), '99887766');
  assert.equal(stripJid('meta:100001234567890'), '100001234567890');
  assert.equal(stripJid('  meta:pageA_thread99  '), 'thread99');
  assert.equal(formatAccountIdentifier('meta:100001234567890'), '100001234567890');

  const metaPage = makeAccount({
    id: 'meta-1',
    memberName: '李四',
    waJid: 'meta:100001234567890',
    displayPhone: '',
    label: 'Acciurets Store',
    status: 'active',
  });
  assert.equal(accountDisplayLabel(metaPage), 'Acciurets Store · 100001234567890');
  assert.equal(
    formatAccountOptionLabel(metaPage, {includeMemberName: true}),
    'Acciurets Store · 李四 · 100001234567890',
  );
  assert.equal(
    formatAccountOptionLabel({...metaPage, status: 'pending'}),
    'Acciurets Store · 100001234567890（待审批）',
  );
  assert.equal(
    accountDisplayLabel({...metaPage, label: ''}),
    '100001234567890',
  );
  assert.equal(
    threadDisplayTitle(makeThread({peerName: '', peerPhone: '', peerJid: 'meta:100001234567890_99887766'})),
    '99887766',
  );

  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    return new Response(JSON.stringify({accounts: [metaPage]}), {status: 200});
  }) as typeof fetch;
  try {
    await fetchChatAccounts(undefined, 'meta');
    await fetchChatAccounts(undefined, 'zalo');
    await fetchChatAccounts(undefined, 'whatsapp');
    await fetchChatAccounts();
    assert.deepEqual(requestedUrls, [
      '/api/chat/accounts?platform=meta',
      '/api/chat/accounts?platform=zalo',
      '/api/chat/accounts?platform=whatsapp',
      '/api/chat/accounts',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('target language options exclude zh and resolveDefaultTargetLang prefers thread.detectedLang -> customer.language -> en', () => {
  assert.equal(CHAT_FOREIGN_LANGUAGE_OPTIONS.some(opt => (opt.code as string) === 'zh'), false);
  assert.equal(CHAT_FOREIGN_LANGUAGE_OPTIONS[0].code, 'en');
  assert.equal(CHAT_FOREIGN_LANGUAGE_OPTIONS.some(opt => opt.code === 'vi'), true);

  assert.equal(normalizeChatLangCode('VI-vn'), 'vi');
  assert.equal(normalizeChatLangCode('en_US'), 'en');
  assert.equal(normalizeChatLangCode('  '), '');
  assert.equal(isForeignChatLanguage('vi'), true);
  assert.equal(isForeignChatLanguage('zh'), false);
  assert.equal(isForeignChatLanguage('auto'), false);
  assert.equal(chatLanguageLabel('vi'), '越南语');
  assert.equal(chatLanguageLabel('zh'), '中文');
  assert.equal(chatLanguageLabel('xx'), '');

  // Priority 1: thread.detectedLang (non-zh supported foreign lang)
  assert.equal(
    resolveDefaultTargetLang(makeThread({detectedLang: 'vi'}), makeCustomer({language: 'es'})),
    'vi',
  );
  assert.equal(
    resolveDefaultTargetLang(makeThread({detectedLang: 'DE-de'}), makeCustomer({language: 'fr'})),
    'de',
  );
  // Priority 2: customer.language when detectedLang is empty, zh, or unsupported
  assert.equal(
    resolveDefaultTargetLang(makeThread({detectedLang: ''}), makeCustomer({language: 'es'})),
    'es',
  );
  assert.equal(
    resolveDefaultTargetLang(makeThread({detectedLang: 'zh'}), makeCustomer({language: 'fr'})),
    'fr',
  );
  assert.equal(
    resolveDefaultTargetLang(makeThread({detectedLang: 'auto'}), makeCustomer({language: 'vi'})),
    'vi',
  );
  // Priority 3: fallback to 'en' when neither has a supported foreign language
  assert.equal(
    resolveDefaultTargetLang(makeThread({detectedLang: 'zh'}), makeCustomer({language: 'zh'})),
    'en',
  );
  assert.equal(resolveDefaultTargetLang(makeThread({detectedLang: ''}), null), 'en');
  assert.equal(resolveDefaultTargetLang(null, undefined), 'en');
});

test('countCodePoints counts Unicode scalar values including surrogate pairs accurately', () => {
  assert.equal(MAX_DRAFT_CODE_POINTS, 4000);
  assert.equal(countCodePoints(''), 0);
  assert.equal(countCodePoints('报价 120 USD'), 10);
  // Surrogate pair emoji (2 UTF-16 code units) counts as 1 code point.
  assert.equal('😀'.length, 2);
  assert.equal(countCodePoints('😀'), 1);
  assert.equal(countCodePoints('你好😀🚀'), 4);
  assert.equal(countCodePoints('𠀀'.repeat(4000)), 4000);
  assert.equal(countCodePoints('𠀀'.repeat(4001)), 4001);
});

test('canTranslateMessage requires non-empty, non-deleted, non-placeholder body text', () => {
  assert.equal(canTranslateMessage(makeMessage({bodyText: 'Please quote 5000 pcs'})), true);
  assert.equal(canTranslateMessage(makeMessage({bodyText: '   '})), false);
  assert.equal(canTranslateMessage(makeMessage({bodyText: ''})), false);
  assert.equal(
    canTranslateMessage(makeMessage({bodyText: 'Hello', deletedAt: '2026-12-17T02:00:00Z'})),
    false,
  );
  for (const placeholder of ['[图片]', '[语音]', '[涂鸦]', '[动图]', '[位置]', '[卡片]', '[自动欢迎语]', '[image]', '[PTT]', ' [文件] ']) {
    assert.equal(canTranslateMessage(makeMessage({bodyText: placeholder})), false);
  }
  assert.equal(canTranslateMessage(makeMessage({bodyText: '[图片] 请看这个瓶盖样品'})), true);
});
