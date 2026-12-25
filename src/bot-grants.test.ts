import assert from 'node:assert/strict';
import {test} from 'node:test';
import {FULL_ACCESS_BOT_CORE_GRANTS as full, intersectBotGrants, type BotGrantIntersection} from './bot-grants.ts';

const base: BotGrantIntersection = {
  module: 'crm', access: 'write', manager: full, specialist: full, memberAllowed: true,
  objectVisible: true, sourceAllowed: true, attempts: 0, budgetLimit: 3, depth: 1, maxDepth: 1,
};

test('every permission dimension is mandatory in all 32 combinations', () => {
  for (let bits = 0; bits < 32; bits++) {
    const result = intersectBotGrants({...base, memberAllowed: !!(bits & 1), manager: bits & 2 ? full : undefined,
      specialist: bits & 4 ? full : undefined, objectVisible: !!(bits & 8), sourceAllowed: !!(bits & 16)});
    assert.equal(result.allowed, bits === 31);
  }
});

test('intersection only narrows scopes and refuses legacy grants, proposal-only writes and invalid limits', () => {
  const limited = {...full, accountIds: ['a','b'], allowAllAccounts: false, allowAllCustomers: false};
  const result = intersectBotGrants({...base, manager: limited, specialist: {...limited, accountIds: ['b','c']}});
  assert.ok(result.allowed);
  assert.deepEqual(result.grants.accountIds, ['b']);
  assert.equal(result.grants.allowAllCustomers, false);
  assert.deepEqual(Object.keys(result.grants.modules).filter(k => Reflect.get(result.grants.modules,k)), ['crm']);
  const deny = (patch: Partial<BotGrantIntersection>, reason: string) =>
    assert.deepEqual(intersectBotGrants({...base, ...patch}), {allowed: false, reason});
  deny({manager: {...limited, schemaVersion: undefined}}, 'MANAGER_DENIED');
  deny({specialist: {...full, writeMode: 'propose'}}, 'SPECIALIST_DENIED');
  deny({manager: {...full, modules: {...full.modules, crm: false}}}, 'MANAGER_DENIED');
  for (const attempts of [-1, 3, 4, NaN, 0.5]) deny({attempts}, 'BUDGET_EXCEEDED');
  deny({budgetLimit: 33}, 'BUDGET_EXCEEDED');
  deny({depth: 2}, 'DEPTH_EXCEEDED');
  deny({maxDepth: 2}, 'DEPTH_EXCEEDED');
});
