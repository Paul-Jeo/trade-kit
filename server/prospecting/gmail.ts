import {contactEmails, isValidOutreachEmail} from '../../src/prospect-rules.ts';
import {ProspectMailRejected, type ProspectMailReplySyncer, type ProspectMailSender} from './service.ts';

type Message = Parameters<ProspectMailSender['send']>[0];
type Events = Awaited<ReturnType<ProspectMailReplySyncer['fetchEvents']>>;
type Part = {mimeType?: string; headers?: {name: string; value: string}[]; body?: {data?: string}; parts?: Part[]};
type GmailMessage = {id: string; threadId: string; labelIds?: string[]; internalDate?: string; payload?: Part};
const base = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const messageId = (key: string) => '<vela.' + key + '@outreach.vela.invalid>';

function rawMessage(input: Message, sender: string) {
  if (!isValidOutreachEmail(input.to) || /[\r\n]/.test(input.to + input.subject) || !/^[a-f0-9]{64}$/.test(input.idempotencyKey))
    throw new ProspectMailRejected();
  const chunks = input.subject.match(/.{1,14}/gu) ?? [];
  const subject = chunks.map(s => '=?UTF-8?B?' + Buffer.from(s).toString('base64') + '?=').join('\r\n ');
  const body = Buffer.from(input.body.replace(/\r?\n/g,'\r\n')).toString('base64').match(/.{1,76}/g);
  const raw = ['From: ' + sender,'To: ' + input.to,'Message-ID: ' + messageId(input.idempotencyKey),
    'Subject: ' + subject,'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64','',...(body ?? [])].join('\r\n');
  return Buffer.from(raw).toString('base64url');
}

function header(msg: GmailMessage, name: string) {
  return msg.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value.trim() ?? '';
}

function parts(part?: Part): string[] {
  if (!part || part.mimeType === 'message/rfc822') return [];
  const text = part.body?.data && ['message/delivery-status','text/plain'].includes(part.mimeType ?? '')
    ? [Buffer.from(part.body.data,'base64url').toString('utf8')] : [];
  return [...text,...(part.parts ?? []).flatMap(parts)];
}

function inbound(msg: GmailMessage, emails: Set<string>, threads: Set<string>): Events {
  if (!msg.id || !msg.internalDate || !msg.labelIds || msg.labelIds.some(id => ['SENT','DRAFT','SPAM','TRASH'].includes(id))) return [];
  const from = contactEmails(header(msg,'from').toLowerCase());
  if (from.length !== 1) return [];
  const occurredAt = new Date(Number(msg.internalDate)).toISOString();
  const common = {providerMessageId:msg.id,occurredAt};
  if (/^(mailer-daemon|postmaster)@/.test(from[0])) {
    const failed = new Set<string>();
    for (const block of parts(msg.payload).join('\n\n').split(/\r?\n\r?\n/)) {
      if (!/^Status:\s*5\.\d+\.\d+/im.test(block) || !/^Action:\s*failed\s*$/im.test(block)) continue;
      const recipient = /^Final-Recipient:\s*rfc822;\s*<?([^\s>]+)/im.exec(block)?.[1].toLowerCase();
      if (recipient && emails.has(recipient)) failed.add(recipient);
    }
    const plain = parts(msg.payload).join('\n');
    if (/\b55\d[ -]5\.\d+\.\d+\b/i.test(plain)) {
      for (const email of contactEmails(header(msg,'x-failed-recipients').toLowerCase()))
        if (emails.has(email)) failed.add(email);
    }
    return Array.from(failed,contactEmail => ({...common,contactEmail,eventKind:'bounced'}));
  }
  if (!emails.has(from[0])) return [];
  const automatic = header(msg,'auto-submitted');
  const eventKind = automatic && automatic.toLowerCase() !== 'no' ? 'out_of_office' : 'replied';
  // A new conversation may still match by address. Preserve known thread IDs for disambiguation.
  return [{...common,eventKind,contactEmail:from[0],providerThreadId:threads.has(msg.threadId) ? msg.threadId : undefined}];
}

export function gmailAdapter(senderEmail: string, token: string, http: typeof fetch): ProspectMailSender & ProspectMailReplySyncer {
  const mailChannel = 'gmail';
  async function request<T>(path: string, raw?: string): Promise<T> {
    const response = await http(base + path,{method:raw ? 'POST' : 'GET',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},body:raw ? JSON.stringify({raw}) : undefined});
    if (raw && [400,401,403,404,413].includes(response.status)) throw new ProspectMailRejected();
    if (!response.ok) throw new Error('Gmail 请求失败');
    return response.json();
  }

  async function verify() {
    const profile = await request<{emailAddress:string}>('profile');
    if (profile.emailAddress.toLowerCase() !== senderEmail) throw new Error('邮箱绑定不一致');
  }

  async function search(q: string, read: (message: GmailMessage) => void) {
    const query = new URLSearchParams({q,maxResults:'100'});
    const seen = new Set<string>();
    for (;;) {
      const page = await request<{messages?:{id:string}[];nextPageToken?:string}>('messages?' + query);
      for (const {id} of page.messages ?? []) {
        const msg = await request<GmailMessage>('messages/' + encodeURIComponent(id) + '?format=full');
        if (msg.id !== id) throw new Error('回信编号不一致');
        read(msg);
      }
      if (!page.nextPageToken) break;
      if (seen.has(page.nextPageToken)) throw new Error('回信分页重复');
      seen.add(page.nextPageToken);
      query.set('pageToken',page.nextPageToken);
    }
  }

  function receipt(msg: GmailMessage) {
    if (typeof msg.id !== 'string' || !msg.id.trim() || typeof msg.threadId !== 'string' || !msg.threadId.trim())
      throw new Error('Gmail 回执不完整');
    return {senderEmail,mailChannel,providerMessageId:msg.id,providerThreadId:msg.threadId,
      sentAt:msg.internalDate ? new Date(Number(msg.internalDate)).toISOString() : undefined};
  }

  return {
    async send(message) {
      try { await verify(); } catch { throw new ProspectMailRejected(); }
      return receipt(await request<GmailMessage>('messages/send',rawMessage(message,senderEmail)));
    },
    async lookup(key) {
      await verify();
      const matches: GmailMessage[] = [];
      await search('in:sent rfc822msgid:' + messageId(key),msg => {
        if (msg.labelIds?.includes('SENT') && header(msg,'message-id') === messageId(key) &&
            contactEmails(header(msg,'from').toLowerCase()).join() === senderEmail) matches.push(msg);
      });
      return matches.length === 1 ? receipt(matches[0]) : null;
    },
    async fetchEvents({trackedThreads,trackedEmails,since}) {
      await verify();
      const emails = new Set(trackedEmails.filter(isValidOutreachEmail));
      const threads = new Set(trackedThreads);
      const after = since ? ' after:' + (Math.floor(Date.parse(since)/1000)-1) : '';
      const filters = ['from:mailer-daemon','from:postmaster',...Array.from(emails,email => 'from:' + email)];
      const events: Events = [];
      const seen = new Set<string>();
      while (filters.length) {
        await search('-in:sent {' + filters.splice(0,20).join(' ') + '}' + after,msg => {
          if (seen.has(msg.id)) return;
          seen.add(msg.id);
          events.push(...inbound(msg,emails,threads));
        });
      }
      return events;
    },
  };
}
