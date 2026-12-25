import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  CRM_FILING_STATUS_LABELS,
  DEFAULT_CRM_TAG_CATALOG,
  type CrmFilingItemResult,
  type CrmFilingRequest,
  type CrmOpportunity,
  type CrmProfile,
  type CrmTagLink,
} from "../../src/crm-domain.ts";
import { create as createCustomer } from "../../src/customers.ts";
import { initialWorkspace, type Data } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import {
  executeUnifiedFiling,
  matchCustomerIdentity,
  normalizePhoneKeys,
  parseCrmFilingRequest,
  planEmptyFieldFill,
  type FilingAccountRecord,
  type FilingActor,
  type FilingReceiptRecord,
  type FilingRepository,
  type FilingThreadRecord,
} from "./filing-engine.ts";

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();
  async acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>(resolve => {
      release = resolve;
    });
    const prev = this.tail;
    this.tail = this.tail.then(() => next);
    await prev;
    return release;
  }
}

interface MemoryStoreState {
  accounts: FilingAccountRecord[];
  threads: Map<string, FilingThreadRecord>;
  data: Data;
  profiles: Map<string, CrmProfile>;
  opportunities: Map<string, CrmOpportunity[]>;
  tagLinks: Map<string, CrmTagLink[]>;
  humanEditedIds: Set<string>;
  opReceipts: Map<string, FilingReceiptRecord>;
  batchReceipts: Map<string, FilingReceiptRecord>;
  summaryEvents: Array<{ customerId: string; summary: string; detail: string }>;
  mutations: {
    saveCustomers: number;
    ensureCards: number;
    saveProfile: number;
    saveOpportunity: number;
    addConfirmedTag: number;
    bindThreads: number;
    markThreadsDirty: number;
  };
}

function createMemoryHarness() {
  const memberA = randomUUID();
  const memberB = randomUUID();
  const accA = randomUUID();
  const accB = randomUUID();
  const accDisabled = randomUUID();

  const state: MemoryStoreState = {
    accounts: [
      {
        accountId: accA,
        memberId: memberA,
        status: "active",
        platform: "whatsapp",
        label: "业务员A-WA",
        displayPhone: "+86 13800000001",
        aclEpoch: 1,
      },
      {
        accountId: accB,
        memberId: memberB,
        status: "active",
        platform: "whatsapp",
        label: "业务员B-WA",
        displayPhone: "+86 13800000002",
        aclEpoch: 1,
      },
      {
        accountId: accDisabled,
        memberId: memberA,
        status: "disabled",
        platform: "zalo",
        label: "已停用账号",
        displayPhone: "",
        aclEpoch: 2,
      },
    ],
    threads: new Map(),
    data: { ...initialWorkspace(), customers: [] },
    profiles: new Map(),
    opportunities: new Map(),
    tagLinks: new Map(),
    humanEditedIds: new Set(),
    opReceipts: new Map(),
    batchReceipts: new Map(),
    summaryEvents: [],
    mutations: {
      saveCustomers: 0,
      ensureCards: 0,
      saveProfile: 0,
      saveOpportunity: 0,
      addConfirmedTag: 0,
      bindThreads: 0,
      markThreadsDirty: 0,
    },
  };

  const lockMap = new Map<string, AsyncMutex>();
  const getMutex = (key: string) => {
    let m = lockMap.get(key);
    if (!m) {
      m = new AsyncMutex();
      lockMap.set(key, m);
    }
    return m;
  };

  function addThread(partial: Partial<FilingThreadRecord> & { accountId: string; peerJid: string }): FilingThreadRecord {
    const id = partial.id ?? randomUUID();
    const msgId = randomUUID();
    const record: FilingThreadRecord = {
      id,
      accountId: partial.accountId,
      platform: partial.platform ?? "whatsapp",
      peerJid: partial.peerJid,
      peerPhone: partial.peerPhone ?? "+84 901112222",
      peerName: partial.peerName ?? "Alpha Buyer",
      isGroup: partial.isGroup ?? false,
      customerId: partial.customerId ?? null,
      dirtySince: partial.dirtySince ?? null,
      messageCount: partial.messageCount ?? 1,
      autoApplied: partial.autoApplied ?? null,
      hasExtractable: partial.hasExtractable ?? true,
      messages: partial.messages ?? [
        {
          id: msgId,
          direction: "in",
          body: "Need 500pcs solar inverter FOB Shenzhen",
          editedAt: null,
        },
      ],
      media: partial.media ?? [],
    };
    state.threads.set(id, record);
    return record;
  }

  async function runTx(
    actor: FilingActor,
    request: CrmFilingRequest,
    delayBeforeCommitMs = 0,
  ) {
    const heldReleases: Array<() => void> = [];
    const acquireLock = async (key: string) => {
      const release = await getMutex(key).acquire();
      heldReleases.push(release);
    };

    const repo: FilingRepository = {
      async lockOp(actorMemberId, opId) {
        await acquireLock(`op:${actorMemberId}:${opId}`);
      },
      async readOpReceipt(actorMemberId, opId) {
        return state.opReceipts.get(`${actorMemberId}:${opId}`) ?? null;
      },
      async saveOpReceipt(actorMemberId, opId, requestHash, response) {
        state.opReceipts.set(`${actorMemberId}:${opId}`, {
          requestHash,
          customerId: null,
          result: structuredClone(response),
        });
      },
      async listAccounts() {
        return state.accounts.map(a => ({ ...a }));
      },
      async lockAccounts(accountIds) {
        for (const id of [...accountIds].sort()) await acquireLock(`acc:${id}`);
      },
      async lockThreadKeys(threadIds) {
        for (const id of [...threadIds].sort()) await acquireLock(`thread:${id}`);
      },
      async loadThreadsByIds(threadIds, attachmentEnabled) {
        return threadIds
          .map(id => state.threads.get(id))
          .filter((t): t is FilingThreadRecord => Boolean(t))
          .map(t => {
            const copy = structuredClone(t);
            const hasText = copy.messages.some(m => m.body.trim().length > 0);
            const hasMedia = copy.media.length > 0;
            copy.hasExtractable = hasText || (attachmentEnabled && hasMedia);
            if (!attachmentEnabled) copy.media = [];
            return copy;
          });
      },
      async loadThreadsByAccounts(accountIds, attachmentEnabled) {
        const set = new Set(accountIds);
        return [...state.threads.values()]
          .filter(t => set.has(t.accountId) && !t.isGroup && !t.peerJid.endsWith("@broadcast") && t.messageCount > 0)
          .sort((a, b) => a.id.localeCompare(b.id))
          .map(t => {
            const copy = structuredClone(t);
            const hasText = copy.messages.some(m => m.body.trim().length > 0);
            const hasMedia = copy.media.length > 0;
            copy.hasExtractable = hasText || (attachmentEnabled && hasMedia);
            if (!attachmentEnabled) copy.media = [];
            return copy;
          });
      },
      async readBatchReceipt(threadId, batchDigest) {
        return state.batchReceipts.get(`${threadId}:${batchDigest}`) ?? null;
      },
      async saveBatchReceipt(threadId, batchDigest, customerId, item) {
        state.batchReceipts.set(`${threadId}:${batchDigest}`, {
          requestHash: batchDigest,
          customerId,
          result: structuredClone(item),
        });
      },
      async readCustomerData() {
        return structuredClone(state.data);
      },
      async saveCustomers(_data, customers) {
        if (delayBeforeCommitMs > 0) {
          await new Promise(resolve => setTimeout(resolve, delayBeforeCommitMs));
        }
        state.mutations.saveCustomers += 1;
        state.data = { ...state.data, customers: structuredClone(customers) };
      },
      async readCrmState(customerIds) {
        const profiles = new Map<string, CrmProfile>();
        const opportunities = new Map<string, CrmOpportunity[]>();
        const confirmedTagLinks = new Map<string, CrmTagLink[]>();
        const humanEditedIds = new Set<string>();
        for (const cid of customerIds) {
          const p = state.profiles.get(cid);
          if (p) profiles.set(cid, structuredClone(p));
          const opps = state.opportunities.get(cid);
          if (opps) opportunities.set(cid, structuredClone(opps));
          const links = state.tagLinks.get(cid);
          if (links) confirmedTagLinks.set(cid, structuredClone(links));
          if (state.humanEditedIds.has(cid)) humanEditedIds.add(cid);
        }
        return {
          profiles,
          opportunities,
          confirmedTagLinks,
          catalog: [...DEFAULT_CRM_TAG_CATALOG],
          humanEditedIds,
        };
      },
      async ensureCards(customers, ownerName) {
        state.mutations.ensureCards += 1;
        for (const cust of customers) {
          const existing = state.profiles.get(cust.id);
          if (!existing) {
            state.profiles.set(cust.id, {
              customerId: cust.id,
              owner: ownerName,
              doNotContact: false,
              legacySilentActivate: false,
              stageNeedsConfirm: false,
              version: 1,
            });
          } else if (!existing.owner?.trim()) {
            state.profiles.set(cust.id, { ...existing, owner: ownerName, version: existing.version + 1 });
          }
          if (!state.opportunities.has(cust.id)) {
            state.opportunities.set(cust.id, [
              {
                id: `opp:${cust.id}`,
                customerId: cust.id,
                title: cust.name,
                isPrimary: true,
                stage: "S1",
                status: "open",
                historicalWon: false,
                lossReasonTagIds: [],
                linkedOrderIds: [],
                version: 1,
              },
            ]);
          }
        }
      },
      async saveProfile(profile) {
        state.mutations.saveProfile += 1;
        state.profiles.set(profile.customerId, structuredClone(profile));
      },
      async saveOpportunity(opportunity) {
        state.mutations.saveOpportunity += 1;
        const list = state.opportunities.get(opportunity.customerId) ?? [];
        const idx = list.findIndex(o => o.id === opportunity.id);
        if (idx >= 0) list[idx] = structuredClone(opportunity);
        else list.push(structuredClone(opportunity));
        state.opportunities.set(opportunity.customerId, list);
      },
      async addConfirmedTag(customerId, tagId, evidenceVersion) {
        const list = state.tagLinks.get(customerId) ?? [];
        if (list.some(l => l.tagId === tagId)) return false;
        state.mutations.addConfirmedTag += 1;
        list.push({
          entityType: "customer",
          entityId: customerId,
          tagId,
          source: "ai",
          acceptance: "confirmed",
          evidenceVersion,
        });
        state.tagLinks.set(customerId, list);
        return true;
      },
      async recordSummaryEvent(customerId, _evidenceVersion, _opId, summary, detail) {
        state.summaryEvents.push({ customerId, summary, detail });
      },
      async bindThreads(bindings) {
        state.mutations.bindThreads += bindings.length;
        for (const b of bindings) {
          const t = state.threads.get(b.threadId);
          if (t && t.customerId === null) {
            t.customerId = b.customerId;
            t.dirtySince = t.dirtySince ?? new Date().toISOString();
          }
        }
      },
      async markThreadsDirty(threadIds) {
        state.mutations.markThreadsDirty += threadIds.length;
        for (const tid of threadIds) {
          const t = state.threads.get(tid);
          if (t) t.dirtySince = new Date().toISOString();
        }
      },
    };

    try {
      return await executeUnifiedFiling(repo, actor, request);
    } finally {
      for (const release of heldReleases.reverse()) release();
    }
  }

  const actorA: FilingActor = {
    memberId: memberA,
    memberName: "张三",
    role: "member",
    approvedAccounts: [{ accountId: accA, aclEpoch: 1 }],
  };

  return { state, actorA, memberA, memberB, accA, accB, accDisabled, addThread, runTx };
}

test("1. 同账号 A/B 双单聊隔离：A 单聊一键建档 0 触碰 B", async () => {
  const { state, actorA, accA, addThread, runTx } = createMemoryHarness();
  const threadA = addThread({
    accountId: accA,
    peerJid: "84901111111@s.whatsapp.net",
    peerPhone: "+84 901 111 111",
    peerName: "Alpha Solar Co",
  });
  const threadB = addThread({
    accountId: accA,
    peerJid: "84902222222@s.whatsapp.net",
    peerPhone: "+84 902 222 222",
    peerName: "Beta Trading Ltd",
  });

  const res = await runTx(actorA, {
    scopeMode: "single_thread",
    threadId: threadA.id,
  });

  assert.equal(res.scopeMode, "single_thread");
  assert.deepEqual(res.coverageScope.threadIds, [threadA.id]);
  assert.equal(res.summary.totalThreads, 1);
  assert.equal(res.summary.created, 1);
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].status, "created");
  assert.equal(res.results[0].statusLabel, CRM_FILING_STATUS_LABELS.created);
  assert.ok(res.results[0].customerId);
  assert.equal(res.results[0].evidenceRefs.length, 1);
  assert.equal(res.results[0].evidenceExcerpts.length, 1);

  // Thread A is bound; Thread B on the exact same account is 100% untouched.
  assert.equal(state.threads.get(threadA.id)?.customerId, res.results[0].customerId);
  assert.equal(state.threads.get(threadB.id)?.customerId, null);
  assert.equal(state.threads.get(threadB.id)?.dirtySince, null);
  assert.equal((state.data.customers ?? []).length, 1);
  assert.equal((state.data.customers ?? [])[0].name, "Alpha Solar Co");

  // authorized_accounts explicitly returns authorized account list & coverage scope.
  const fullRes = await runTx(actorA, { scopeMode: "authorized_accounts" });
  assert.equal(fullRes.authorizedAccounts.length, 1);
  assert.equal(fullRes.authorizedAccounts[0].accountId, accA);
  assert.equal(fullRes.coverageScope.accountCount, 1);
  assert.equal(fullRes.coverageScope.threadCount, 2);
  assert.equal(fullRes.summary.created, 1); // Only B created now; A was deduplicated.
  assert.ok(state.threads.get(threadB.id)?.customerId);
});

test("2. 空选集 / 群聊 / 广播 / 失效会话 / 无权限对象 100% 拒绝且 0 降级全量", async () => {
  const { state, actorA, accA, accB, accDisabled, addThread, runTx } = createMemoryHarness();
  const validDirect = addThread({
    accountId: accA,
    peerJid: "84901111111@s.whatsapp.net",
    peerPhone: "+84 901 111 111",
    peerName: "Valid Buyer",
  });
  const groupThread = addThread({
    accountId: accA,
    peerJid: "12036300001@g.us",
    peerPhone: "",
    peerName: "询价群",
    isGroup: true,
  });
  const broadcastThread = addThread({
    accountId: accA,
    peerJid: "status@broadcast",
    peerPhone: "",
    peerName: "广播",
  });
  const otherMemberThread = addThread({
    accountId: accB,
    peerJid: "84903333333@s.whatsapp.net",
    peerPhone: "+84 903 333 333",
    peerName: "Other Member Buyer",
  });
  const disabledAccThread = addThread({
    accountId: accDisabled,
    platform: "zalo",
    peerJid: "zalo:peer-disabled",
    peerPhone: "",
    peerName: "Disabled Account Buyer",
  });

  async function expectReject(req: unknown, expectedStatus: number, pattern: RegExp) {
    await assert.rejects(
      () => runTx(actorA, req as CrmFilingRequest),
      (err: unknown) => {
        assert.ok(err instanceof ApiError, `Expected ApiError, got ${String(err)}`);
        assert.equal(err.status, expectedStatus);
        assert.match(err.message, pattern);
        return true;
      },
    );
  }

  // Empty selection -> 400
  await expectReject({ scopeMode: "selected_threads", threadIds: [] }, 400, /不允许空选集/);
  // Missing scopeMode -> 400
  await expectReject({ threadId: validDirect.id }, 400, /明确指定建档作用域/);
  // Empty accountIds -> 400
  await expectReject({ scopeMode: "authorized_accounts", accountIds: [] }, 400, /不允许空账号列表/);
  // Group chat -> 400
  await expectReject({ scopeMode: "single_thread", threadId: groupThread.id }, 400, /群聊不支持/);
  // Broadcast -> 400
  await expectReject({ scopeMode: "event_auto", threadId: broadcastThread.id }, 400, /广播会话不支持/);
  // Expired / missing thread -> 404
  await expectReject({ scopeMode: "single_thread", threadId: randomUUID() }, 404, /不存在或已失效/);
  // Cross-member thread -> 403
  await expectReject({ scopeMode: "single_thread", threadId: otherMemberThread.id }, 403, /无权操作/);
  // Disabled/unapproved account thread -> 403
  await expectReject({ scopeMode: "single_thread", threadId: disabledAccThread.id }, 403, /无权操作/);
  // Unauthorized account in authorized_accounts -> 403
  await expectReject({ scopeMode: "authorized_accounts", accountIds: [accB] }, 403, /无权限或未启用/);
  // Mixed selected_threads (valid + group) -> 400 atomic reject (validDirect must remain untouched)
  await expectReject(
    { scopeMode: "selected_threads", threadIds: [validDirect.id, groupThread.id] },
    400,
    /群聊不支持/,
  );

  // Zero silent fallback to full scan: ZERO customers created, ZERO threads bound!
  assert.equal((state.data.customers ?? []).length, 0);
  assert.equal(state.threads.get(validDirect.id)?.customerId, null);
  assert.equal(state.mutations.saveCustomers, 0);
  assert.equal(state.mutations.bindThreads, 0);
});

test("3. 多入口并发与重复触发同批消息仅产生 1 次有效业务变更", async () => {
  const { state, actorA, accA, addThread, runTx } = createMemoryHarness();
  const thread = addThread({
    accountId: accA,
    peerJid: "84905555555@s.whatsapp.net",
    peerPhone: "+84 905 555 555",
    peerName: "Gamma Energy",
  });

  // Trigger concurrently from 4 distinct entry points (event_auto, single_thread, selected_threads, authorized_accounts)
  const [r1, r2, r3, r4] = await Promise.all([
    runTx(actorA, { scopeMode: "event_auto", threadId: thread.id, opId: "op-event-1" }, 15),
    runTx(actorA, { scopeMode: "single_thread", threadId: thread.id, opId: "op-single-2" }, 15),
    runTx(actorA, { scopeMode: "selected_threads", threadIds: [thread.id], opId: "op-batch-3" }, 15),
    runTx(actorA, { scopeMode: "authorized_accounts", opId: "op-full-4" }, 15),
  ]);

  // Exactly 1 customer created and 1 thread binding across all 4 concurrent entry points!
  assert.equal((state.data.customers ?? []).length, 1);
  assert.equal(state.mutations.saveCustomers, 1);
  assert.equal(state.mutations.bindThreads, 1);
  assert.equal(state.mutations.ensureCards, 1);

  const allResults: CrmFilingItemResult[] = [r1.results[0], r2.results[0], r3.results[0], r4.results[0]];
  const freshWrites = allResults.filter(r => !r.deduplicated);
  const deduped = allResults.filter(r => r.deduplicated);
  assert.equal(freshWrites.length, 1);
  assert.equal(deduped.length, 3);
  assert.equal(new Set(allResults.map(r => r.customerId)).size, 1);

  // Same opId with different payload -> 409 conflict
  await assert.rejects(
    () => runTx(actorA, { scopeMode: "authorized_accounts", opId: "op-single-2" }),
    (err: unknown) => err instanceof ApiError && err.status === 409,
  );
  // Same opId with identical payload -> cached deduplicated response, 0 mutations
  const replay = await runTx(actorA, { scopeMode: "single_thread", threadId: thread.id, opId: "op-single-2" });
  assert.equal(replay.deduplicated, true);
  assert.equal(state.mutations.saveCustomers, 1);
});

test("4. 人工编辑字段与已确认标签 0 覆盖，多匹配客户停止自动合并并返回冲突态", async () => {
  const { state, actorA, accA, addThread, runTx } = createMemoryHarness();

  // Part A: Human edit & confirmed tag protection + empty-field fill only
  const existing = createCustomer({
    name: "Delta Industrial",
    phone: "+84 906 666 666",
    contact: "Mr. Nguyen",
    address: "",
    registration: "",
    email: "",
    note: "手工录入",
  });
  state.data.customers = [existing];
  state.profiles.set(existing.id, {
    customerId: existing.id,
    owner: "李四",
    tier: "B",
    cityPort: "胡志明港",
    needs: "100kW 光伏逆变器",
    nextAction: "周五回访报价",
    doNotContact: false,
    legacySilentActivate: false,
    stageNeedsConfirm: false,
    version: 3,
  });
  state.opportunities.set(existing.id, [
    {
      id: `opp:${existing.id}`,
      customerId: existing.id,
      title: "Delta Industrial",
      isPrimary: true,
      stage: "S2",
      status: "open",
      historicalWon: false,
      lossReasonTagIds: [],
      linkedOrderIds: [],
      version: 2,
    },
  ]);
  state.tagLinks.set(existing.id, [
    {
      entityType: "customer",
      entityId: existing.id,
      tagId: "volume:small",
      source: "manual",
      acceptance: "confirmed",
      evidenceVersion: "manual-1",
    },
    {
      entityType: "customer",
      entityId: existing.id,
      tagId: "first_source:exhibition",
      source: "manual",
      acceptance: "confirmed",
      evidenceVersion: "manual-1",
    },
  ]);
  state.humanEditedIds.add(existing.id);

  const linkedThread = addThread({
    accountId: accA,
    peerJid: "84906666666@s.whatsapp.net",
    peerPhone: "+84 906 666 666",
    peerName: "Delta Industrial",
    customerId: existing.id,
  });

  const enrichRes = await runTx(actorA, {
    scopeMode: "single_thread",
    threadId: linkedThread.id,
    hintsByThread: {
      [linkedThread.id]: {
        profileHints: {
          cityPort: "马尼拉港", // Must NOT overwrite 胡志明港
          needs: "其他产品", // Must NOT overwrite
          cycle: "每季度采购一次", // Empty -> SHOULD be filled
          nextFollowup: "2027-02-10", // Empty -> SHOULD be filled
        },
        tierHint: "A", // Must NOT overwrite B
        stageHint: "S4", // Must NOT overwrite human-edited S2
        customerNameHint: "Renamed Corp", // Must NOT overwrite human name
        tagIds: [
          "volume:large", // Single cardinality already confirmed as volume:small -> MUST protect
          "first_source:website", // Single cardinality already confirmed -> MUST protect
          "interest:sample", // Multi cardinality, not yet present -> SHOULD add
        ],
      },
    },
  });

  assert.equal(enrichRes.results[0].status, "enriched");
  assert.equal(enrichRes.results[0].statusLabel, "补充字段");
  assert.deepEqual(enrichRes.results[0].updatedFields.sort(), ["cycle", "nextFollowup"]);
  assert.deepEqual(enrichRes.results[0].addedTagIds, ["interest:sample"]);
  assert.ok(enrichRes.results[0].protectedFields.includes("cityPort"));
  assert.ok(enrichRes.results[0].protectedFields.includes("needs"));
  assert.ok(enrichRes.results[0].protectedFields.includes("tier"));
  assert.ok(enrichRes.results[0].protectedFields.includes("stage"));
  assert.ok(enrichRes.results[0].protectedFields.includes("tag:volume"));
  assert.ok(enrichRes.results[0].protectedFields.includes("tag:first_source"));

  const finalProfile = state.profiles.get(existing.id)!;
  assert.equal(finalProfile.owner, "李四");
  assert.equal(finalProfile.tier, "B");
  assert.equal(finalProfile.cityPort, "胡志明港");
  assert.equal(finalProfile.needs, "100kW 光伏逆变器");
  assert.equal(finalProfile.cycle, "每季度采购一次");
  assert.equal(finalProfile.nextFollowup, "2027-02-10");
  assert.equal(state.opportunities.get(existing.id)![0].stage, "S2");
  const finalTags = state.tagLinks.get(existing.id)!.map(l => l.tagId);
  assert.ok(finalTags.includes("volume:small"));
  assert.ok(!finalTags.includes("volume:large"));
  assert.ok(finalTags.includes("interest:sample"));

  // Part B: Multi-match conflict stops auto-merge & returns needs_review with candidates
  const dupA = createCustomer({
    name: "SunPower VN Branch A",
    phone: "+86 138-1234-5678",
    contact: "A",
    address: "",
    registration: "",
    email: "",
    note: "",
  });
  const dupB = createCustomer({
    name: "SunPower VN Branch B",
    phone: "13812345678",
    contact: "B",
    address: "",
    registration: "",
    email: "",
    note: "",
  });
  state.data.customers = [...(state.data.customers ?? []), dupA, dupB];

  const conflictThread = addThread({
    accountId: accA,
    peerJid: "8613812345678@s.whatsapp.net",
    peerPhone: "0086 138 1234 5678",
    peerName: "SunPower",
  });

  const beforeCustomerCount = (state.data.customers ?? []).length;
  const conflictRes = await runTx(actorA, {
    scopeMode: "single_thread",
    threadId: conflictThread.id,
  });

  assert.equal(conflictRes.summary.needsReview, 1);
  assert.equal(conflictRes.results[0].status, "needs_review");
  assert.equal(conflictRes.results[0].statusLabel, "需核对");
  assert.equal(conflictRes.results[0].customerId, null);
  assert.equal(conflictRes.results[0].conflictCandidates.length, 2);
  assert.deepEqual(
    conflictRes.results[0].conflictCandidates.map(c => c.id).sort(),
    [dupA.id, dupB.id].sort(),
  );
  // Zero auto-merge and zero new customer created on conflict!
  assert.equal(state.threads.get(conflictThread.id)?.customerId, null);
  assert.equal((state.data.customers ?? []).length, beforeCustomerCount);
});

test("纯函数身份匹配与空字段补全边界检查", () => {
  assert.deepEqual(normalizePhoneKeys("+86 138-0000-1111"), ["8613800001111", "13800001111"]);
  const c1 = createCustomer({ name: "Shared Name", phone: "+1 555 0001", contact: "", address: "", registration: "", email: "", note: "" });
  const c2 = createCustomer({ name: "Other Name", phone: "+1 555 0002", contact: "", address: "", registration: "", email: "", note: "" });
  // Cross-field conflict: phone matches c2, name matches c1 -> must detect conflict!
  const crossConflict = matchCustomerIdentity(
    { platform: "whatsapp", peerPhone: "+1 555 0002", peerName: "Shared Name" },
    [c1, c2],
  );
  assert.equal(crossConflict.kind, "conflict");
  if (crossConflict.kind === "conflict") {
    assert.equal(crossConflict.candidates.length, 2);
  }

  // Empty profile plan protects non-empty fields
  const plan = planEmptyFieldFill({
    customer: c1,
    profile: {
      customerId: c1.id,
      owner: "王五",
      doNotContact: false,
      legacySilentActivate: false,
      stageNeedsConfirm: false,
      version: 1,
    },
    confirmedTagLinks: [],
    catalog: DEFAULT_CRM_TAG_CATALOG,
    humanEdited: false,
    hints: { profileHints: { cityPort: "深圳港" }, tierHint: "A" },
    allCustomers: [c1, c2],
  });
  assert.deepEqual(plan.updatedFields, ["cityPort", "tier"]);
  assert.equal(plan.profilePatch.cityPort, "深圳港");
  assert.equal(plan.profilePatch.tier, "A");
});

test("BLOCKER 1 & NIT(c): 附件门禁关闭时不建档/不泄露附件名，且外部 HTTP 请求禁止传入 hintsByThread", async () => {
  const { state, actorA, accA, addThread, runTx } = createMemoryHarness();
  const zaloAcc = randomUUID();
  state.accounts.push({
    accountId: zaloAcc,
    memberId: actorA.memberId,
    status: "active",
    platform: "zalo",
    label: "Zalo账号",
    displayPhone: "",
    aclEpoch: 1,
  });
  const actorOff: FilingActor = {
    ...actorA,
    approvedAccounts: [{ accountId: accA, aclEpoch: 1 }, { accountId: zaloAcc, aclEpoch: 1 }],
    attachmentMode: "off",
  };
  const imgMsgId = randomUUID();
  const mediaId = randomUUID();
  const zaloImgThread = addThread({
    accountId: zaloAcc,
    platform: "zalo",
    peerJid: "zalo:img-only-peer",
    peerPhone: "",
    peerName: "Zalo Image Only Buyer",
    messages: [{ id: imgMsgId, direction: "in", body: "", editedAt: null }],
    media: [{ mediaId, messageId: imgMsgId, filename: "confidential-pricelist.pdf", sha256: "a".repeat(64) }],
  });

  // attachmentMode='off' -> single_thread & authorized_accounts MUST NOT create/bind or leak filename
  const singleOff = await runTx(actorOff, { scopeMode: "single_thread", threadId: zaloImgThread.id });
  assert.equal(singleOff.results[0].status, "unchanged");
  assert.equal(singleOff.results[0].customerId, null);
  assert.deepEqual(singleOff.results[0].evidenceRefs, []);
  assert.deepEqual(singleOff.results[0].evidenceExcerpts, []);

  const fullOff = await runTx(actorOff, { scopeMode: "authorized_accounts" });
  assert.equal(fullOff.summary.created, 0);
  assert.equal(state.threads.get(zaloImgThread.id)?.customerId, null);
  assert.deepEqual(fullOff.results[0].evidenceExcerpts, []);

  // attachmentMode='authorized' -> creates & binds normally and includes attachment excerpt
  const actorOn: FilingActor = { ...actorOff, attachmentMode: "authorized" };
  const singleOn = await runTx(actorOn, { scopeMode: "single_thread", threadId: zaloImgThread.id });
  assert.equal(singleOn.results[0].status, "created");
  assert.ok(singleOn.results[0].customerId);
  assert.equal(singleOn.results[0].evidenceRefs[0]?.kind, "attachment");
  assert.equal(singleOn.results[0].evidenceExcerpts[0]?.quote, "confidential-pricelist.pdf");

  // NIT (c): external HTTP parser rejects hintsByThread with 400
  assert.throws(
    () => parseCrmFilingRequest(
      { scopeMode: "single_thread", threadId: zaloImgThread.id, hintsByThread: { [zaloImgThread.id]: { tagIds: ["volume:large"] } } },
      { allowHints: false },
    ),
    (err: unknown) => err instanceof ApiError && err.status === 400 && /不支持直接提交提炼字段/.test(err.message),
  );
});
