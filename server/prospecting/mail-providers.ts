import {readFile} from 'node:fs/promises';
import {isCrmInstant} from '../../src/crm-domain.ts';
import {isValidOutreachEmail} from '../../src/prospect-rules.ts';
import {CONTACT_EVENTS, type ProspectMailbox} from '../../src/prospect-types.ts';
import {ApiError} from '../api-error.ts';
import {workspaceId} from '../store.ts';
import {gmailAdapter} from './gmail.ts';
import {ProspectMailRejected, type Providers, type ProspectMailReplySyncer, type ProspectMailSender} from './service.ts';

type MailTransport = ProspectMailSender & ProspectMailReplySyncer;
type Tools = Record<'profile' | 'send' | 'lookup' | 'events',string>;
interface Config extends ProspectMailbox {
  workspaceId: string;
  memberId: string;
  accessToken: string;
  endpoint: string;
  tools: Tools;
}

function required(value: unknown, limit = 512): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value) || value.length > limit)
    throw new Error('缺少有效的邮箱信息');
}

// Streamable HTTP, JSON responses. Each operation owns its MCP session and credential.
function mcpAdapter(config: Config, http: typeof fetch): MailTransport {
  const {accessToken,endpoint,tools,senderEmail} = config;
  const protocolVersion = '2025-06-18';
  async function call(action: keyof Tools, args: object) {
    const headers: Record<string,string> = {Authorization:'Bearer ' + accessToken,Accept:'application/json, text/event-stream',
      'Content-Type':'application/json'};
    async function rpc(method: string, params: object, id?: number) {
      const response = await http(endpoint,{method:'POST',headers:{...headers},redirect:'error',signal:AbortSignal.timeout(15000),
        body:JSON.stringify({jsonrpc:'2.0',method,params,id})});
      if (!response.ok) throw new Error('邮箱连接失败');
      if (!id) return;
      const envelope = await response.json();
      if (envelope.jsonrpc !== '2.0' || envelope.id !== id || envelope.error || !envelope.result)
        throw new Error('邮箱返回结果不完整');
      const session = response.headers.get('mcp-session-id');
      if (method === 'initialize' && session) headers['Mcp-Session-Id'] = session;
      return envelope.result;
    }
    async function tool(name: string, input: object, id: number) {
      const result = await rpc('tools/call',{name,arguments:input},id);
      if (result.isError) throw new Error('邮箱操作未确认');
      const content = result.structuredContent ?? JSON.parse(result.content[0].text);
      if (content.senderEmail !== senderEmail) throw new Error('邮箱身份不一致');
      return content;
    }
    try {
      const init = await rpc('initialize',{protocolVersion,capabilities:{},clientInfo:{name:'Vela',version:'1'}},1);
      if (init.protocolVersion !== protocolVersion) throw new Error('邮箱协议不匹配');
      headers['MCP-Protocol-Version'] = protocolVersion;
      await rpc('notifications/initialized',{});
      await tool(tools.profile,{},2);
    } catch (error) {
      if (action === 'send') throw new ProspectMailRejected();
      throw error;
    }
    return tool(tools[action],args,3);
  }
  async function delivery(action: 'send'|'lookup', input: {idempotencyKey:string}) {
    const result = await call(action,input);
    if (result.idempotencyKey !== input.idempotencyKey) throw new Error('发件编号不符');
    if (result.status === 'rejected' && action === 'send') throw new ProspectMailRejected();
    if (result.status === 'missing' && action === 'lookup') return null;
    if (result.status !== 'sent') throw new Error('没有明确的发送回执');
    const {providerMessageId,providerThreadId,sentAt} = result;
    required(providerMessageId);
    required(providerThreadId);
    if (sentAt !== undefined && (typeof sentAt !== 'string' || !isCrmInstant(sentAt))) throw new Error('发送时间无效');
    return {providerMessageId,providerThreadId,senderEmail,mailChannel:config.mailChannel,sentAt};
  }
  return {
    async send(input) { return (await delivery('send',input))!; },
    lookup(key) { return delivery('lookup',{idempotencyKey:key}); },
    async fetchEvents(input) {
      const {events} = await call('events',input);
      if (!Array.isArray(events)) throw new Error('邮件事件不完整');
      return events.map(({providerMessageId,providerThreadId,eventKind,contactEmail,occurredAt}) => {
        required(providerMessageId);
        if (providerThreadId != null) required(providerThreadId);
        required(contactEmail,320);
        if (!isValidOutreachEmail(contactEmail) || !CONTACT_EVENTS.includes(eventKind) ||
            typeof occurredAt !== 'string' || !isCrmInstant(occurredAt)) throw new Error('邮件事件无效');
        return {providerMessageId,providerThreadId,eventKind,contactEmail,occurredAt};
      });
    },
  };
}

export async function mailProviders(memberId: string, providers: Providers, http: typeof fetch = fetch): Promise<Providers> {
  const path = process.env.VELA_PROSPECT_MAIL_CONFIG;
  if (!path || providers.mailSender || providers.mailSync) return providers;
  try {
    const accounts: Config[] = JSON.parse(await readFile(path,'utf8'));
    const own = accounts.filter(row => row.workspaceId === workspaceId && row.memberId === memberId);
    if (!own.length) return providers;
    if (own.length !== 1) throw new Error();
    const [config] = own;
    const {senderEmail,mailChannel,companyId,accessToken} = config;
    required(senderEmail,320);
    required(companyId);
    required(accessToken,16384);
    if (!isValidOutreachEmail(senderEmail) || senderEmail !== senderEmail.trim().toLowerCase()) throw new Error();
    let adapter: MailTransport;
    if (mailChannel === 'gmail') adapter = gmailAdapter(senderEmail,accessToken,http);
    else if (mailChannel === 'gmail_mcp') {
      const url = new URL(config.endpoint);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error();
      const tools = ['profile','send','lookup','events'] as const;
      for (const action of tools) required(config.tools[action],128);
      if (new Set(tools.map(k => config.tools[k])).size !== tools.length) throw new Error();
      adapter = mcpAdapter(config,http);
    } else throw new Error();
    function owner(member: string) {
      if (member !== memberId) throw new ApiError(403,'不能使用其他成员的邮箱');
    }
    return {...providers,mailbox:{senderEmail,mailChannel,companyId},mailSender:{
      send(input,member) {
        owner(member);
        if (input.senderEmail !== senderEmail || input.mailChannel !== mailChannel) throw new ProspectMailRejected();
        return adapter.send(input,member);
      },
      lookup(key,member) { owner(member); return adapter.lookup!(key,member); },
    },mailSync:{fetchEvents(input,member) { owner(member); return adapter.fetchEvents(input,member); }}};
  } catch {
    throw new ApiError(503,'邮箱配置不可用，请联系管理员检查绑定');
  }
}
