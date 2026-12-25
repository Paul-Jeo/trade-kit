import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import type {BotDecisionRecord} from '../bot-types.ts';
import {formatDecisionView, mergeNeedsYouItems} from './needs-you-helpers.ts';

describe('NeedsYou orchestration plan decision mapping', () => {
  it('surfaces payload.planId and labels orchestration plan decisions properly', () => {
    const planDecision: BotDecisionRecord = {
      id: 'dec-plan-99',
      botId: 'bot-manager-1',
      kind: 'decision_propose',
      state: 'pending',
      version: 1,
      reason: '总管编排核查客户并更新条款',
      payload: {
        planId: 'plan-uuid-123',
        topic: '跨模块核查计划',
        stepCount: 2,
        budgetLimit: 4,
      },
      sourceVersions: {},
      createdAt: '2026-12-25T00:00:00Z',
      expiresAt: '2026-12-26T00:00:00Z',
      decidedAt: null,
      receiptRef: null,
    };

    const view = formatDecisionView(planDecision);
    assert.equal(view.planId, 'plan-uuid-123');
    assert.equal(view.kindLabel, '编排计划');
    assert.equal(view.title, '跨模块核查计划');
    assert.ok(view.lines.some(line => line.label === '编排规模' && line.detail.includes('共 2 步')));

    const merged = mergeNeedsYouItems({
      botId: 'bot-manager-1',
      inboxItems: [],
      decisions: [planDecision],
      prefills: [],
      dismissedKeys: new Set(),
    });
    assert.equal(merged.decisionViews.length, 1);
    assert.equal(merged.decisionViews[0].planId, 'plan-uuid-123');
  });
});
