import assert from 'node:assert/strict';
import test from 'node:test';
import type {ProspectCounts, ProspectHit} from '../prospect-types.ts';
import {
  MAPS_ENTRY_RESULT_OPTIONS,
  MAPS_REVIEW_RESULT_OPTIONS,
  canRestoreExcludedHit,
  canUndoRestoredHit,
  cleanSingleLineSnippet,
  collapseSecondaryBucketFilter,
  computeBucketReconciliation,
  filterHitsByBucket,
  formatMapsReviewSummary,
  formatReadableExcerpt,
  getMapsResultOptions,
  getVisibleBucketPills,
  mapsDrawerPolicyText,
  mapsReviewResultLabel,
  parseKeywordsText,
  parsePublicUrlsText,
  prospectingTabPath,
  resolveMapsDrawerConcurrency,
  resolveProspectingRouteTab,
  searchProviderLabel,
  shouldCloseGlobalBotForMapsDrawer,
  transitionHitExclusion,
  validateMapsEntryDraft,
  validateMapsReviewDraft,
  validateResearchDraft,
} from './prospecting-state.ts';

function makeHit(overrides: Partial<ProspectHit>): ProspectHit {
  return {
    id: 'hit-1',
    companyName: 'Saigon Solar & Lighting Co.',
    domain: 'saigonsolar.vn',
    email: 'purchasing@saigonsolar.vn',
    country: '越南',
    url: 'https://saigonsolar.vn/about',
    excerpt: 'Commercial LED floodlight importer in HCMC',
    lineRef: '公开目录',
    bucket: 'new_company',
    leadId: null,
    crmCustomerId: null,
    duplicateOf: null,
    restoredFromExcluded: false,
    audit: [],
    mapsReviews: [],
    mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Saigon+Solar',
    ...overrides,
  };
}

test('resolveProspectingRouteTab defaults /prospecting to overview and keeps all legacy/new routes & ?tab= compatible', () => {
  assert.equal(resolveProspectingRouteTab('/prospecting'), 'overview');
  assert.equal(resolveProspectingRouteTab('/prospecting/overview'), 'overview');
  assert.equal(resolveProspectingRouteTab('/prospecting/research'), 'research');
  assert.equal(resolveProspectingRouteTab('/prospecting/leads'), 'leads');
  assert.equal(resolveProspectingRouteTab('/prospecting/search'), 'leads');
  assert.equal(resolveProspectingRouteTab('/prospecting/flow'), 'flow');
  assert.equal(resolveProspectingRouteTab('/prospecting/auto'), 'flow');
  assert.equal(resolveProspectingRouteTab('/prospecting/dossier'), 'dossier');
  assert.equal(resolveProspectingRouteTab('/prospecting/list'), 'dossier');
  assert.equal(resolveProspectingRouteTab('/prospecting/outreach'), 'outreach');
  assert.equal(resolveProspectingRouteTab('/prospecting/followups'), 'followups');
  assert.equal(resolveProspectingRouteTab('/prospecting/follow'), 'followups');
  assert.equal(resolveProspectingRouteTab('/prospecting/unknown'), 'overview');
  assert.equal(resolveProspectingRouteTab('/prospecting', '?tab=leads'), 'leads');
  assert.equal(resolveProspectingRouteTab('/prospecting', '?tab=research'), 'research');
  assert.equal(resolveProspectingRouteTab('/prospecting', '?tab=flow'), 'flow');
  assert.equal(resolveProspectingRouteTab('/prospecting/leads', '?tab=outreach'), 'leads');
  assert.equal(prospectingTabPath('overview'), '/prospecting');
  assert.equal(prospectingTabPath('leads'), '/prospecting/leads');
  assert.equal(prospectingTabPath('flow'), '/prospecting/flow');
});

test('U04 validateResearchDraft accepts productName-only input and rejects blank productName', () => {
  const minimal = validateResearchDraft({
    productName: 'LED 投光灯',
    region: '',
    customerProfile: '',
    keywordsText: '',
  });
  assert.equal(minimal.ok, true);
  if (minimal.ok) {
    assert.deepEqual(minimal.input, {
      productName: 'LED 投光灯',
      region: '',
      customerProfile: '',
      keywords: [],
    });
  }

  const withOptional = validateResearchDraft({
    productName: '光伏组件',
    region: '越南',
    customerProfile: '安装商',
    keywordsText: 'solar, IP66，光伏\nsolar',
  });
  assert.equal(withOptional.ok, true);
  if (withOptional.ok) {
    assert.deepEqual(withOptional.input.keywords, ['solar', 'IP66', '光伏']);
  }

  assert.deepEqual(parseKeywordsText('a, b；c\nd'), ['a', 'b', 'c', 'd']);

  const blank = validateResearchDraft({
    productName: '   ',
    region: '越南',
    customerProfile: '经销商',
    keywordsText: 'LED',
  });
  assert.equal(blank.ok, false);
});

test('U05 parsePublicUrlsText accepts public URLs and rejects Maps, social, internal, and >12 URLs', () => {
  const ok = parsePublicUrlsText('https://saigonsolar.vn/contact\nhttps://lumina.co.th\nhttps://saigonsolar.vn/contact');
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.urls.length, 2);

  assert.equal(parsePublicUrlsText('https://www.google.com/maps/search/?api=1&query=led').ok, false);
  assert.equal(parsePublicUrlsText('https://www.facebook.com/saigonsolar').ok, false);
  assert.equal(parsePublicUrlsText('http://127.0.0.1/internal').ok, false);
  assert.equal(
    parsePublicUrlsText(Array.from({length: 13}, (_, i) => `https://supplier${i}.example.com`).join('\n')).ok,
    false,
  );
});

test('U05 7 mutually exclusive bucket counts, core/expanded toggle, equation check, and filtering', () => {
  const counts: ProspectCounts = {
    new_company: 3,
    known_new_evidence: 2,
    unchanged: 4,
    duplicate: 1,
    excluded: 2,
    pending_review: 1,
    error: 1,
  };
  const rawHitCount = 14;

  const corePills = getVisibleBucketPills(counts, rawHitCount, false);
  assert.deepEqual(
    corePills.map(p => [p.id, p.count]),
    [
      ['all', 14],
      ['new_company', 3],
      ['known_new_evidence', 2],
      ['pending_review', 1],
      ['excluded', 2],
    ],
  );

  const allPills = getVisibleBucketPills(counts, rawHitCount, true);
  assert.equal(allPills.length, 8);
  assert.deepEqual(
    allPills.map(p => p.id),
    ['all', 'new_company', 'known_new_evidence', 'pending_review', 'excluded', 'unchanged', 'duplicate', 'error'],
  );

  const rec = computeBucketReconciliation(counts, rawHitCount);
  assert.equal(rec.sum, 14);
  assert.equal(rec.balanced, true);
  assert.equal(rec.terms.length, 7);
  assert.equal(computeBucketReconciliation(counts, 13).balanced, false);

  const hits = [
    makeHit({id: 'h1', bucket: 'new_company'}),
    makeHit({id: 'h2', bucket: 'excluded', exclusionReason: '纯零售门店'}),
    makeHit({id: 'h3', bucket: 'duplicate'}),
  ];
  assert.equal(filterHitsByBucket(hits, 'all').length, 3);
  assert.deepEqual(filterHitsByBucket(hits, 'excluded').map(h => h.id), ['h2']);
  assert.equal(collapseSecondaryBucketFilter('duplicate'), 'all');
  assert.equal(collapseSecondaryBucketFilter('unchanged'), 'all');
  assert.equal(collapseSecondaryBucketFilter('error'), 'all');
  assert.equal(collapseSecondaryBucketFilter('excluded'), 'excluded');
  assert.equal(collapseSecondaryBucketFilter('all'), 'all');
});

test('U05 exclusion restore and undo transitions preserve 7-bucket invariants and block hardExcluded hits', () => {
  const softExcluded = makeHit({
    id: 'soft-1',
    bucket: 'excluded',
    exclusionReason: '规则初筛排除（可人工复核）',
    hardExcluded: false,
  });
  const dncExcluded = makeHit({
    id: 'dnc-1',
    companyName: 'Blocked Corp',
    bucket: 'excluded',
    exclusionReason: '永久禁联',
    hardExcluded: true,
  });
  const initialHits = [softExcluded, dncExcluded];

  assert.equal(canRestoreExcludedHit(softExcluded), true);
  assert.equal(canRestoreExcludedHit(dncExcluded), false);
  assert.equal(canUndoRestoredHit(softExcluded), false);

  const restored = transitionHitExclusion(
    initialHits,
    'soft-1',
    'restore',
    'member-1',
    '2026-12-25T10:00:00Z',
  );
  assert.equal(restored.updated.bucket, 'new_company');
  assert.equal(restored.updated.restoredFromExcluded, true);
  assert.equal(restored.counts.new_company, 1);
  assert.equal(restored.counts.excluded, 1);
  assert.equal(canUndoRestoredHit(restored.updated), true);

  const undone = transitionHitExclusion(
    restored.hits,
    'soft-1',
    'undo',
    'member-1',
    '2026-12-25T10:01:00Z',
  );
  assert.equal(undone.updated.bucket, 'excluded');
  assert.equal(undone.updated.restoredFromExcluded, false);
  assert.equal(undone.counts.new_company, 0);
  assert.equal(undone.counts.excluded, 2);
  assert.equal(undone.updated.audit.length, 2);

  assert.throws(() =>
    transitionHitExclusion(initialHits, 'dnc-1', 'restore', 'member-1', '2026-12-25T10:02:00Z'),
  );
});

test('U05 controlled Maps validation enforces official Google Maps URLs and required notes', () => {
  const validEntry = validateMapsEntryDraft({
    companyName: 'Hanoi Industrial LED',
    domain: 'hanoiled.vn',
    email: 'buy@hanoiled.vn',
    country: '越南',
    url: 'https://www.google.com/maps/search/?api=1&query=Hanoi+Industrial+LED',
    result: 'verified',
    note: '展厅在营，官网与电话一致',
  });
  assert.equal(validEntry.ok, true);

  const nonOfficial = validateMapsReviewDraft({
    url: 'https://maps.evil.test/?q=Hanoi',
    result: 'verified',
    note: '核对完成',
  });
  assert.equal(nonOfficial.ok, false);

  const emptyNote = validateMapsReviewDraft({
    url: 'https://maps.google.com/?q=Hanoi',
    result: 'uncertain',
    note: '   ',
  });
  assert.equal(emptyNote.ok, false);
});

test('U05 controlled Maps entry vs review mode copy strictly separates bucketing from note-only review', () => {
  const entryOptions = getMapsResultOptions('entry');
  const reviewOptions = getMapsResultOptions('review');
  assert.equal(entryOptions, MAPS_ENTRY_RESULT_OPTIONS);
  assert.equal(reviewOptions, MAPS_REVIEW_RESULT_OPTIONS);
  assert.deepEqual(entryOptions.map(o => o.value), ['verified', 'uncertain', 'mismatch']);
  assert.deepEqual(reviewOptions.map(o => o.value), ['verified', 'uncertain', 'mismatch']);

  // Entry mode keeps bucketing semantics
  assert.match(entryOptions[0].label, /纳入潜客/);
  assert.match(entryOptions[1].label, /归入待核/);
  assert.match(entryOptions[2].label, /归入排除/);
  assert.match(mapsDrawerPolicyText('entry'), /新建条目并归入对应分桶/);

  // Review mode explicitly states no bucket mutation and never promises bucketing or exclusion
  const falseBucketPromiseRe = /纳入潜客|转待核|归入待核|归入排除|不匹配排除/;
  for (const opt of reviewOptions) {
    assert.match(opt.label, /不改分桶/);
    assert.doesNotMatch(opt.label, falseBucketPromiseRe);
  }
  assert.match(mapsDrawerPolicyText('review'), /不更改当前分桶与潜客状态/);
  assert.doesNotMatch(mapsDrawerPolicyText('review'), /归入对应分桶/);

  // Existing-hit review summary never contradicts active buckets with "不匹配排除"
  assert.equal(mapsReviewResultLabel('verified'), '一致');
  assert.equal(mapsReviewResultLabel('uncertain'), '待确认');
  assert.equal(mapsReviewResultLabel('mismatch'), '不匹配（未改分桶）');
  const mismatchSummary = formatMapsReviewSummary({result: 'mismatch', note: '现场核对为纯零售店'});
  assert.equal(mismatchSummary, 'Maps 复核：不匹配（未改分桶） · 现场核对为纯零售店');
  assert.doesNotMatch(mismatchSummary, /不匹配排除/);
  assert.equal(
    formatMapsReviewSummary({result: 'verified', note: '展厅与官网一致'}),
    'Maps 复核：一致 · 展厅与官网一致',
  );
  assert.equal(
    formatMapsReviewSummary({result: 'uncertain', note: '暂未找到实景照片'}),
    'Maps 复核：待确认 · 暂未找到实景照片',
  );
});

test('U05 controlled Maps drawer strictly yields to global 312px Bot sidebar at <=1440px', () => {
  // At <=1440px with global Bot open, Maps drawer must yield (never coexist)
  assert.deepEqual(
    resolveMapsDrawerConcurrency({
      drawerRequested: true,
      globalBotOpen: true,
      isCompactConcurrentViewport: true,
    }),
    {drawerVisible: false, yieldedByBot: true},
  );
  // Opening Maps drawer while Bot is open at <=1440px requests closing Bot first
  assert.equal(
    shouldCloseGlobalBotForMapsDrawer({
      globalBotOpen: true,
      isCompactConcurrentViewport: true,
    }),
    true,
  );
  // At <=1440px with global Bot closed, Maps drawer renders normally
  assert.deepEqual(
    resolveMapsDrawerConcurrency({
      drawerRequested: true,
      globalBotOpen: false,
      isCompactConcurrentViewport: true,
    }),
    {drawerVisible: true, yieldedByBot: false},
  );
  // Above 1440px wide screen, both can coexist without forced yield
  assert.deepEqual(
    resolveMapsDrawerConcurrency({
      drawerRequested: true,
      globalBotOpen: true,
      isCompactConcurrentViewport: false,
    }),
    {drawerVisible: true, yieldedByBot: false},
  );
  assert.equal(
    shouldCloseGlobalBotForMapsDrawer({
      globalBotOpen: true,
      isCompactConcurrentViewport: false,
    }),
    false,
  );
});

test('searchProviderLabel formats degraded and unavailable zero-key states cleanly', () => {
  assert.equal(searchProviderLabel('degraded'), '免费搜索受限');
  assert.equal(searchProviderLabel('unavailable'), '检索不可用');
  assert.equal(searchProviderLabel('tavily'), 'Tavily 海外搜索');
});

test('cleanSingleLineSnippet and formatReadableExcerpt normalize scraped multi-line text', () => {
  assert.equal(
    cleanSingleLineSnippet('  Home\r\n\n\tProducts   About Us\n  Contact  '),
    'Home Products About Us Contact',
  );
  assert.equal(cleanSingleLineSnippet(null), '');
  assert.equal(
    formatReadableExcerpt('Line 1   \r\n\r\n\r\n\r\nLine 2\t\n'),
    'Line 1\n\nLine 2',
  );
});
