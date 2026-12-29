import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AccountError, accountRequest, readSession} from './account-client.ts';

test('only the expected account with a valid draft owner can complete sign-in', async t => {
  const user = {id: 'member', name: '演示成员', role: 'member'};
  const session = {configured: true, user, workspaceId: 'workspace', allowRegistration: true};
  let result: unknown = session;
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/session');
    assert.equal(init.body, undefined);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal);
    return Response.json(result);
  });
  assert.deepEqual(await readSession(user.id), session);
  for (result of [null, {}, {...session, user: null}, {...session, workspaceId: ''}, {...session, user: {...user, id: 'other'}}]) {
    await assert.rejects(readSession(user.id), /无法确认登录状态/);
  }
  result = {configured: false, user: null};
  assert.deepEqual(await readSession(), result);
});

test('registration sends JSON once, without redirecting or discarding the failure status', async t => {
  const payload = {name: '演示成员', phone: '+84901234567', password: 'pass1234'};
  const post = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/register');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(JSON.parse(String(init.body)), payload);
    return Response.json({error: '手机号或成员名称已被使用'}, {status: 409});
  });
  await assert.rejects(accountRequest('/api/register', payload),
    e => e instanceof AccountError && e.status === 409 && e.message.includes('已被使用'));
  assert.equal(post.mock.callCount(), 1);
});
