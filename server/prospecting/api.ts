import { isCrmInstant } from '../../src/crm-domain.ts';
import { evidenceInput, isValidOutreachEmail } from '../../src/prospect-rules.ts';
import { CONTACT_EVENTS, PROSPECT_CRM_FIELDS, type ContactInput, type OutreachReviewInput, type SaveOutreachDraftInput } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { defineApi, jsonReply, readSubmission, uuidPattern } from '../api-plugin.ts';
import { openAccess, requestUser } from '../auth.ts';
import { checkOrigin, checkWrite, perMinute, requestUrl } from '../http/guards.ts';
import { id as crmId, object } from '../crm/validation.ts';
import { convertToCrm, previewCrmDiff } from './conversion.ts';
import { dossier, enrichLead, listLeads, runDossier, updateLead } from './dossier.ts';
import { contact, getProspectAnalytics, listFollowups, resolveFollowup, syncProspectReplies } from './followups.ts';
import { batchSendOutreachDrafts, finalizeOutreachDraft, GateError, listOutreachDrafts,
  saveOutreachDraft, sendOutreachDraft } from './outreach.ts';
import { mailProviders } from './mail-providers.ts';
import { prospectSkills } from './skills.ts';
import { reviewMaps, validate, type Providers } from './service.ts';
import { getBatch, listWorkspace, selectHs, writeBatch } from './store.ts';

function invalid(): never { throw new ApiError(400,'请检查提交的内容'); }
function uuid(value: string) { return uuidPattern.test(value) ? value : invalid(); }
const skillLimit = perMinute(12,'执行次数较多，请稍后再试');
const limit = perMinute(12,'检索次数较多，请稍后再试');

function optionalText(value: unknown, max: number) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max || /[\0\ud800-\udfff]/u.test(value)) invalid();
  return value;
}

function reviewInput(body: Record<string,unknown>): OutreachReviewInput {
  const {version} = body;
  if (version !== undefined && (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)) invalid();
  return {version,currentCompanyId:optionalText(body.currentCompanyId,512)};
}

function draftInput(body: Record<string,unknown>): SaveOutreachDraftInput {
  const {createOnly} = body;
  if (createOnly !== undefined && typeof createOnly !== 'boolean') invalid();
  return {...reviewInput(body),createOnly,senderCompanyId:optionalText(body.senderCompanyId,512),
    recipientName:optionalText(body.recipientName,256),recipientEmail:optionalText(body.recipientEmail,320),
    editedSubject:optionalText(body.editedSubject,500),editedBody:optionalText(body.editedBody,16000)};
}

function contactInput(body: Record<string,unknown>): ContactInput {
  const occurredAt = optionalText(body.occurredAt,50);
  if (occurredAt !== undefined && !isCrmInstant(occurredAt)) invalid();
  const opId = crmId(body.opId);
  if (/^(mail|sync):/.test(opId)) invalid();
  return {opId,occurredAt,note:optionalText(body.note,4000)};
}

function batchIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 100 || value.some(id => typeof id !== 'string')) invalid();
  return value;
}

function mailInput(body: Record<string,unknown>) {
  const mailChannel = optionalText(body.mailChannel,128)?.trim();
  if (mailChannel !== undefined && (!mailChannel || /[\r\n]/.test(mailChannel))) invalid();
  return {opId:crmId(body.opId),mailChannel};
}

export function createProspectingApi(providers: Providers = {}) {
  return defineApi('prospecting-api', () => async (req,res,next) => {
    const reply = jsonReply(res);
    try {
      const {pathname} = requestUrl(req);
      if (!pathname.startsWith('/api/prospecting/')) return next();
      const user = requestUser(req);
      if (openAccess() || !user || user.id === 'open-access') throw new ApiError(401,'请先登录');
      checkOrigin(req,'请从工作台访问');
      const ref = req.headers.referer;
      if (req.headers['x-prospecting-view'] !== 'internal' || req.headers['x-presentation-mode'] ||
          req.headers['x-client-mode'] || (ref && /^\/share(?:\/|$)/i.test(URL.parse(ref)?.pathname ?? ref))) {
        throw new ApiError(403,'当前模式无法访问主动获客');
      }
      const path = pathname.slice('/api/prospecting/'.length);
      if (req.method === 'GET') {
        if (path === 'workspace') {
          const workspace = await listWorkspace(user.id);
          try {
            return reply(200,{...workspace,mailbox:(await mailProviders(user.id,providers)).mailbox ?? null,mailboxError:null});
          } catch (error) {
            return reply(200,{...workspace,mailbox:null,mailboxError:error instanceof ApiError ? error.message : '邮箱配置不可用'});
          }
        }
        if (path === 'leads') return reply(200,await listLeads(user.id));
        if (path === 'outreach') return reply(200,await listOutreachDrafts(user.id));
        if (path === 'followups') return reply(200,await listFollowups(user.id));
        if (path === 'mailbox') return reply(200,(await mailProviders(user.id,providers)).mailbox ?? null);
        if (path === 'analytics') return reply(200,await getProspectAnalytics(user.id));
        const outreach = /^leads\/([^/]+)\/outreach$/.exec(path);
        if (outreach) return reply(200,(await listOutreachDrafts(user.id,uuid(outreach[1])))[0] ?? null);
        const lead = /^leads\/([^/]+)\/dossier$/.exec(path);
        if (lead) return reply(200,await dossier(user.id,uuid(lead[1])));
        const batch = /^batches\/([^/]+)$/.exec(path);
        if (batch) return reply(200,await getBatch(user.id,uuid(batch[1])));
        return next();
      }
      checkWrite(req);
      const body = await readSubmission(req,32768);
      if (!body || typeof body !== 'object' || Array.isArray(body)) invalid();
      const hs = /^reports\/([^/]+)\/hs$/.exec(path);
      if (req.method === 'PATCH' && hs) {
        if (typeof body.code !== 'string' || !Number.isSafeInteger(body.hsVersion)) invalid();
        return reply(200,await selectHs(user.id,uuid(hs[1]),body.code,body.hsVersion));
      }
      const leadPatch = /^leads\/([^/]+)$/.exec(path);
      if (req.method === 'PATCH' && leadPatch) {
        if (body.ignored !== undefined && typeof body.ignored !== 'boolean') invalid();
        return reply(200,await updateLead(user.id,uuid(leadPatch[1]),{
          ignored: body.ignored,
          notes: optionalText(body.notes,4000),
          email: optionalText(body.email,320),
          phone: optionalText(body.phone,64),
          whatsapp: optionalText(body.whatsapp,64),
          contactPerson: optionalText(body.contactPerson,120),
          country: optionalText(body.country,160),
        }));
      }
      if (req.method !== 'POST') return next();
      if (path === 'analytics/sync-replies') {
        const since = optionalText(body.since,50);
        if (since !== undefined && !isCrmInstant(since)) invalid();
        return reply(200,await syncProspectReplies(user.id,{...mailInput(body),since},await mailProviders(user.id,providers)));
      }
      if (path === 'outreach/batch-generate') {
        skillLimit('draft:' + user.id);
        return reply(200,await prospectSkills.prospect_draft(user.id,{
          leadIds:batchIds(body.leadIds),senderCompanyId:optionalText(body.senderCompanyId,512),
          currentCompanyId:optionalText(body.currentCompanyId,512)},providers));
      }
      const send = /^outreach\/([^/]+)\/send$/.exec(path);
      if (send || path === 'outreach/send' || path === 'outreach/batch-send') {
        const senderEmail = optionalText(body.senderEmail,320)?.trim();
        if (senderEmail !== undefined && !isValidOutreachEmail(senderEmail)) invalid();
        const mail = await mailProviders(user.id,providers);
        const options = {...mailInput(body),senderEmail,...reviewInput(body),finalizeAndSend:body.finalizeAndSend === true,
          lookupOnly:body.lookupOnly === true,releaseIfMissing:body.releaseIfMissing === true};
        if (path === 'outreach/batch-send') {
          const draftIds = batchIds(body.draftIds);
          const versions = body.versions;
          if (versions !== undefined && (!versions || typeof versions !== 'object' || Array.isArray(versions) ||
              Object.values(versions).some(n => typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1))) invalid();
          return reply(200,await batchSendOutreachDrafts(user.id,{...options,draftIds,versions},mail));
        }
        const draftId = uuid(send ? send[1] : crmId(body.draftId));
        if (body.draftId !== undefined && body.draftId !== draftId) invalid();
        return reply(200,await sendOutreachDraft(user.id,draftId,{...options,draftId},mail));
      }
      const outreach = /^outreach\/([^/]+)\/(finalize|mark-sent)$/.exec(path);
      if (outreach) {
        const id = uuid(outreach[1]);
        const review = reviewInput(body);
        if (outreach[2] === 'finalize') return reply(200,await finalizeOutreachDraft(user.id,id,review));
        return reply(200,await contact(user.id,id,{...contactInput(body),...review}));
      }
      const followup = /^followups\/([^/]+)\/resolve$/.exec(path);
      if (followup) {
        if (body.action !== 'complete' && body.action !== 'dismiss') invalid();
        return reply(200,await resolveFollowup(user.id,uuid(followup[1]),body.action));
      }
      const touch = /^leads\/([^/]+)\/(outreach\/draft|contact-events)$/.exec(path);
      if (touch) {
        const id = uuid(touch[1]);
        if (touch[2] === 'outreach/draft') return reply(200,await saveOutreachDraft(user.id,id,draftInput(body)));
        const eventKind = CONTACT_EVENTS.find(kind => kind === body.eventKind) ?? invalid();
        return reply(200,await contact(user.id,id,{...contactInput(body),eventKind}));
      }
      const lead = /^leads\/([^/]+)\/(enrich|dossier\/run|evidences|crm-diff|convert-crm|evidences\/([^/]+)\/(revoke|restore))$/.exec(path);
      if (lead) {
        const id = uuid(lead[1]);
        if (lead[2] === 'enrich') {
          limit(user.id);
          return reply(200,await enrichLead(user.id,id,providers));
        }
        if (lead[2] === 'dossier/run') {
          limit(user.id);
          return reply(200,await runDossier(user.id,id,body,providers));
        }
        if (lead[2] === 'evidences') {
          const item = validate(() => evidenceInput(body));
          return reply(201,await dossier(user.id,id,{add:[item]}));
        }
        if (lead[3]) {
          const action = lead[4] === 'revoke' ? 'revoke' : 'restore';
          const reason = action === 'revoke' ? crmId(body.reason ?? '人工撤销').trim() : undefined;
          return reply(200,await dossier(user.id,id,{action,evidenceId:uuid(lead[3]),reason}));
        }
        if (process.env.QUOTE_CRM_DISABLED === '1') throw new ApiError(503,'CRM 已停用');
        const targetCustomerId = body.targetCustomerId == null ? null : crmId(body.targetCustomerId);
        if (lead[2] === 'crm-diff') return reply(200,await previewCrmDiff(user.id,id,{targetCustomerId}));
        const {opId,crmVersionToken,decisions = {}} = body;
        object(decisions,[...PROSPECT_CRM_FIELDS]);
        if (Object.values(decisions).some(v => v !== 'use_prospect' && v !== 'keep_crm')) invalid();
        return reply(200,await convertToCrm(user.id,id,{targetCustomerId,opId:crmId(opId),
          crmVersionToken:crmId(crmVersionToken),decisions}));
      }
      if (path === 'reports') {
        skillLimit('reports:' + user.id);
        return reply(201,await prospectSkills.prospect_research(user.id,body,providers));
      }
      if (path === 'batches') {
        limit(user.id);
        return reply(201,await prospectSkills.prospect_find(user.id,body,providers));
      }
      const action = /^batches\/([^/]+)(?:\/hits\/([^/]+))?\/(maps|restore|undo)$/.exec(path);
      if (!action) return next();
      const id = uuid(action[1]);
      const hitId = action[2] && uuid(action[2]);
      if (action[3] === 'maps') return reply(200,await reviewMaps(user.id,id,body,hitId));
      if (!hitId) invalid();
      return reply(200,await writeBatch(user.id,id,{kind:action[3] === 'restore' ? 'restore' : 'undo',hitId}));
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof GateError) return reply(error.status,{error:error.message,gates:error.gates,
        blockers:error.gates.filter(g => g.status === 'blocked')});
      if (error instanceof ApiError) return reply(error.status,{error:error.message});
      console.error('[prospecting-api]', error);
      return reply(503,{error:'主动获客暂不可用，请稍后重试'});
    }
  });
}

export const prospectingApi = createProspectingApi();
