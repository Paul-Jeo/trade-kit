import { ApiError } from '../api-error.ts';
import { defineApi, jsonReply, readSubmission, uuidPattern } from '../api-plugin.ts';
import { openAccess, requestUser } from '../auth.ts';
import { checkOrigin, checkWrite, perMinute, requestUrl } from '../http/guards.ts';
import { prospect, research, reviewMaps, type Providers } from './service.ts';
import { getBatch, listWorkspace, selectHs, writeBatch } from './store.ts';

function invalid(): never { throw new ApiError(400,'请检查提交的内容'); }
function uuid(value: string) { return uuidPattern.test(value) ? value : invalid(); }
const limit = perMinute(12,'检索次数较多，请稍后再试');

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
        if (path === 'workspace') return reply(200,await listWorkspace(user.id));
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
      if (req.method !== 'POST') return next();
      if (path === 'reports') return reply(201,await research(user.id,body,providers));
      if (path === 'batches') {
        const {query,sourceMode,urls} = body;
        if (typeof query !== 'string' || !query.trim() || query.length > 200 || /[\0\ud800-\udfff]/u.test(query)
          || !['public_web','optional_api','controlled_maps'].includes(sourceMode)
          || (urls !== undefined && (!Array.isArray(urls) || urls.length > 12 || sourceMode === 'controlled_maps' ||
            urls.some(u => typeof u !== 'string' || u.length > 2048 || /[\0\ud800-\udfff]/u.test(u))))) invalid();
        limit(user.id);
        return reply(201,await prospect(user.id,{query:query.trim(),sourceMode,urls},providers));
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
      if (error instanceof ApiError) return reply(error.status,{error:error.message});
      return reply(503,{error:'主动获客暂不可用，请稍后重试'});
    }
  });
}

export const prospectingApi = createProspectingApi();
