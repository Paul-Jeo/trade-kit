import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOT_ROLE_PRESET_IDS,
  BOT_ROLE_TEMPLATES,
  SPECIALIST_ROLE_TEMPLATES,
  buildRoleTemplateCoreGrants,
  buildRoleTemplateRecord,
  getBotRoleTemplate,
  isReadOnlyBossDistiller,
  resolveBotRolePresetId,
} from './bot-role-templates.ts';
import {buildTurnTrace} from './shared/bot-turns.ts';
import {resolveStarterCards, summarizeExecutionTrace} from './shared/bot-trace-summary.ts';

test('locked 1+5 role template registry keeps zero-DDL presetKind mapping and boss_distiller read-only lock', () => {
  assert.deepEqual(BOT_ROLE_PRESET_IDS, [
    'crm_master',
    'outbound_hunter',
    'quote_desk',
    'delivery_tracker',
    'customs_tax_auditor',
    'boss_distiller',
  ]);
  assert.equal(BOT_ROLE_TEMPLATES.length, 6);
  assert.equal(SPECIALIST_ROLE_TEMPLATES.length, 5);

  const master = getBotRoleTemplate('crm_master');
  assert.ok(master);
  assert.equal(master.presetKind, 'crm');
  assert.equal(master.defaultCoreGrants.writeMode, 'direct');
  assert.equal(master.defaultCoreGrants.allowProposals, true);
  assert.equal(master.adminOnly, false);

  // Legacy crm profile without roleTemplate auto-resolves to crm_master
  assert.equal(resolveBotRolePresetId({presetKind: 'crm'}), 'crm_master');
  assert.equal(resolveBotRolePresetId({presetKind: 'custom'}), null);

  for (const tpl of SPECIALIST_ROLE_TEMPLATES) {
    assert.equal(tpl.presetKind, 'custom');
    assert.equal(tpl.defaultCoreGrants.writeMode, 'propose');
    assert.equal(tpl.starterPrompts.length, 3);
  }

  const boss = getBotRoleTemplate('boss_distiller');
  assert.ok(boss);
  assert.equal(boss.adminOnly, true);
  assert.equal(boss.readOnly, true);
  assert.equal(boss.defaultCoreGrants.writeMode, 'propose');
  assert.equal(boss.defaultCoreGrants.allowProposals, false);
  assert.equal(boss.defaultEnabledSkillIds.includes('vela-builtin-vela-browser'), false);
  assert.equal(boss.defaultEnabledSkillIds.includes('vela-builtin-vela-quote-assistant'), false);
  assert.deepEqual(boss.defaultEnabledSkillIds, [
    'vela-builtin-vela-crm-analyst',
    'vela-builtin-vela-followup-strategist',
  ]);
  assert.equal(master.defaultEnabledSkillIds.length, 4);
  assert.deepEqual(getBotRoleTemplate('customs_tax_auditor')?.defaultEnabledSkillIds, [
    'vela-builtin-vela-quote-assistant',
  ]);

  // Even when scoped with accountIds and companyId, boss_distiller stays strictly read-only
  const scopedBossGrants = buildRoleTemplateCoreGrants('boss_distiller', {
    accountIds: ['11111111-1111-4111-8111-111111111111'],
    companyId: 'factory-a',
  });
  assert.equal(scopedBossGrants.writeMode, 'propose');
  assert.equal(scopedBossGrants.allowProposals, false);
  assert.equal(scopedBossGrants.allowAllAccounts, false);
  assert.deepEqual(scopedBossGrants.accountIds, ['11111111-1111-4111-8111-111111111111']);
  assert.equal(scopedBossGrants.allowAllCompanies, false);
  assert.deepEqual(scopedBossGrants.companyIds, ['factory-a']);

  const rec = buildRoleTemplateRecord('boss_distiller', {
    accountIds: ['11111111-1111-4111-8111-111111111111'],
    companyId: 'factory-a',
    materialTags: ['太阳能灯', '太阳能灯', '光伏板'],
  });
  assert.equal(rec.presetId, 'boss_distiller');
  assert.deepEqual(rec.materialTags, ['太阳能灯', '光伏板']);
  assert.equal(isReadOnlyBossDistiller({presetKind: 'custom', roleTemplate: rec}), true);
  assert.equal(isReadOnlyBossDistiller({presetKind: 'crm'}), false);
});

test('resolveStarterCards always returns strictly 3 contextual cards across workbench, sidebar, and chat', () => {
  for (const presetId of BOT_ROLE_PRESET_IDS) {
    const cards = resolveStarterCards({surface: 'workbench', rolePresetId: presetId});
    assert.equal(cards.length, 3);
    assert.ok(cards.every(c => c.title.trim().length > 0 && c.prompt.trim().length > 0));
  }

  for (const pathname of ['/', '/customers', '/orders/ord-1', '/prospecting', '/library', '/knowledge']) {
    const cards = resolveStarterCards({surface: 'sidebar', pathname});
    assert.equal(cards.length, 3);
  }

  const chatCards = resolveStarterCards({surface: 'chat', threadTitle: 'Mekong Solar'});
  assert.equal(chatCards.length, 3);
  assert.ok(chatCards.some(c => c.prompt.includes('Mekong Solar')));
});

test('buildTurnTrace and summarizeExecutionTrace format human-readable 1-line execution summaries', () => {
  const trace = buildTurnTrace(
    {
      runId: 'run-42',
      toolCalls: [
        {
          name: 'kb_search',
          label: '检索企业知识库',
          status: 'done',
          startedAt: '2026-12-30T10:00:00.000Z',
          finishedAt: '2026-12-30T10:00:00.600Z',
        },
        {
          name: 'crm_get_customer',
          label: '读取客户档案',
          status: 'done',
          startedAt: '2026-12-30T10:00:00.600Z',
          finishedAt: '2026-12-30T10:00:01.800Z',
        },
      ],
    },
    {inputTokens: 1200, outputTokens: 320},
  );
  assert.ok(trace);
  assert.equal(trace.steps.length, 2);
  const summary = summarizeExecutionTrace({trace});
  assert.ok(summary);
  assert.equal(summary.stepCount, 2);
  assert.equal(summary.kbHitCount, 1);
  assert.equal(summary.running, false);
  assert.match(summary.headline, /已执行 2 步/);
  assert.match(summary.headline, /查知识库 1 次/);
  assert.match(summary.headline, /1\.8s/);
});
