import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {gmailAdapter} from './gmail.ts';
import {mailProviders} from './mail-providers.ts';
import {ProspectMailRejected} from './service.ts';
import {workspaceId} from '../store.ts';

const senderEmail = 'sales@example.test';
const idempotencyKey = 'a'.repeat(64);
const message = {to:'buyer@example.test',recipientName:'Buyer',body:'Hello\n买家',subject:'产品咨询',
  senderEmail,idempotencyKey,mailChannel:'gmail_mcp'};
const input = {trackedThreads:['thread'],trackedEmails:[message.to],since:'2026-01-01T00:00:00Z'};
const receipt = {providerMessageId:'m1',providerThreadId:'thread',senderEmail,mailChannel:'gmail_mcp',sentAt:undefined};

test('Gmail sends a single encoded recipient, verifies the account and queries SENT on unknown delivery',async () => {
  const calls:string[] = [];
  let address = senderEmail;
  const sent = {id:'m1',threadId:'thread'};
  const api = gmailAdapter(senderEmail,'test',async (url,options) => {
    const {pathname,searchParams} = new URL(String(url));
    const path = pathname.split('/me/')[1];
    calls.push(path);
    assert.equal(options?.redirect,'error');
    assert.equal(new Headers(options?.headers).get('authorization'),'Bearer test');
    if (path === 'profile') return Response.json({emailAddress:address});
    if (path === 'messages/send') {
      const decoded = Buffer.from(JSON.parse(String(options?.body)).raw,'base64url').toString();
      assert.match(decoded,/To: buyer@example.test\r\n/);
      assert.ok(decoded.includes('Message-ID: <vela.' + idempotencyKey + '@outreach.vela.invalid>'));
      assert.ok(decoded.includes(Buffer.from('Hello\r\n买家').toString('base64')));
      return Response.json(sent);
    }
    if (path === 'messages') {
      assert.match(searchParams.get('q')!,/^in:sent rfc822msgid:/);
      return Response.json({messages:[sent]});
    }
    return Response.json({...sent,labelIds:['SENT'],payload:{headers:[{name:'From',value:senderEmail},
      {name:'Message-ID',value:'<vela.' + idempotencyKey + '@outreach.vela.invalid>'}]}});
  });
  const result = await api.send(message,'owner');
  assert.deepEqual(result,{...receipt,mailChannel:'gmail'});
  assert.deepEqual(await api.lookup!(idempotencyKey,'owner'),result);
  await assert.rejects(api.send({...message,to:'a@example.test\r\nCc: x@example.test'},'owner'),ProspectMailRejected);
  address = 'other@example.test';
  await assert.rejects(api.send(message,'owner'),ProspectMailRejected);
  assert.equal(calls.filter(c => c === 'messages/send').length,1);
});

test('Gmail pages through replies and permanent DSNs, excluding sent, unrelated and temporary failures',async () => {
  const api = gmailAdapter(senderEmail,'test',async url => {
    const {pathname,searchParams} = new URL(String(url));
    const id = pathname.split('/').at(-1);
    if (id === 'profile') return Response.json({emailAddress:senderEmail});
    if (id === 'messages') {
      assert.match(searchParams.get('q')!,/from:buyer@example.test/);
      return Response.json(searchParams.has('pageToken') ? {messages:[{id:'bounce'},{id:'temp'},{id:'reply'}]} :
        {messages:[{id:'other'},{id:'reply'},{id:'sent'}],nextPageToken:'next'});
    }
    const dsn = id === 'bounce' || id === 'temp';
    const data = Buffer.from('Final-Recipient: rfc822; ' + message.to + '\r\nAction: failed\r\nStatus: ' +
      (id === 'temp' ? '4.1.1' : '5.1.1')).toString('base64url');
    const from = dsn ? 'mailer-daemon@example.test' : id === 'other' ? senderEmail : message.to;
    return Response.json({id,threadId:'thread',labelIds:[id === 'sent' ? 'SENT' : 'INBOX'],internalDate:'1798761600000',
      payload:{headers:[{name:'From',value:from}],parts:[{mimeType:'message/delivery-status',body:{data}}]}});
  });
  const rows = await api.fetchEvents(input,'owner');
  assert.deepEqual(rows.map(r => [r.eventKind,r.contactEmail,r.providerThreadId]),
    [['replied',message.to,'thread'],['bounced',message.to,undefined]]);
});

test('server config scopes MCP to a member, checks the signed-in identity and accepts only matching receipts',async t => {
  const dir = await mkdtemp(join(tmpdir(),'prospect-mail-'));
  const path = join(dir,'mail.json');
  const previous = process.env.VELA_PROSPECT_MAIL_CONFIG;
  t.after(async () => {
    if (previous === undefined) delete process.env.VELA_PROSPECT_MAIL_CONFIG;
    else process.env.VELA_PROSPECT_MAIL_CONFIG = previous;
    await rm(dir,{recursive:true,force:true});
  });
  process.env.VELA_PROSPECT_MAIL_CONFIG = path;
  const config = {workspaceId,memberId:'owner',companyId:'seller',mailChannel:'gmail_mcp',senderEmail,
    endpoint:'https://example.test/mcp',accessToken:'offline',tools:{send:'deliver',events:'sync',lookup:'find',profile:'who'}};
  await writeFile(path,JSON.stringify([{...config,workspaceId:'different'},config]));
  let sends = 0;
  let account = senderEmail;
  let status = 'sent';
  const transport: typeof fetch = async (url,options) => {
    assert.equal(url,config.endpoint);
    const {id,method,params} = JSON.parse(String(options?.body));
    const headers = new Headers(options?.headers);
    assert.equal(headers.get('authorization'),'Bearer offline');
    if (method === 'initialize') return Response.json({id,jsonrpc:'2.0',result:{protocolVersion:params.protocolVersion}},
      {headers:{'mcp-session-id':'session'}});
    assert.equal(headers.get('mcp-session-id'),'session');
    if (!id) return new Response(null,{status:202});
    const respond = (data:object) => Response.json({id,jsonrpc:'2.0',result:{structuredContent:{senderEmail:account,...data}}});
    if (params.name === 'who') return respond({});
    if (params.name === 'sync') return respond({events:[{eventKind:'unsubscribed',contactEmail:message.to,
      occurredAt:input.since,providerMessageId:'u1'}]});
    if (params.name === 'deliver') sends++;
    return respond({status,...receipt,idempotencyKey:params.arguments.idempotencyKey});
  };
  assert.deepEqual(await mailProviders('other',{},transport),{});
  const {mailSender:sender,mailSync:sync,mailbox} = await mailProviders('owner',{},transport);
  assert.deepEqual(mailbox,{companyId:'seller',senderEmail,mailChannel:'gmail_mcp'});
  assert.throws(() => sender!.send(message,'other'),/其他成员/);
  assert.deepEqual(await sender!.send(message,'owner'),receipt);
  assert.deepEqual(await sender!.lookup!(idempotencyKey,'owner'),receipt);
  assert.equal((await sync!.fetchEvents(input,'owner'))[0].eventKind,'unsubscribed');
  account = 'wrong@test.org';
  await assert.rejects(sender!.send(message,'owner'),ProspectMailRejected);
  assert.equal(sends,1);
  account = senderEmail;
  status = 'pending';
  await assert.rejects(sender!.send(message,'owner'),/没有明确/);
  status = 'rejected';
  await assert.rejects(sender!.send(message,'owner'),ProspectMailRejected);
  await writeFile(path,JSON.stringify([config,config]));
  await assert.rejects(mailProviders('owner',{},transport),/配置不可用/);
});
