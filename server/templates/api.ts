import {readJson, jsonReply} from '../api-plugin.ts';
import type {Connect} from 'vite';
import {checkWrite, requestUser} from '../auth.ts';
import {ApiError} from '../api-error.ts';
import {bodyBudget, BusyError, ConcurrencyGate, requestAbort} from '../http/budget.ts';

export const templateGate = new ConcurrencyGate(1, 4, 15000);

export function templatePost(path: string, limit: number, failure: string,
  run: (body: any, signal: AbortSignal) => Promise<unknown>,
  options?: {adminOnly?: boolean; tooLarge?: string; gate?: ConcurrencyGate}): Connect.NextHandleFunction {
  return async (req, res, next) => {
    if (new URL(req.url || '/', 'http://localhost').pathname !== path) return next();
    const {signal, dispose} = requestAbort(req, res);
    res.setHeader('Cache-Control', 'no-store');
    try {
      const user = requestUser(req);
      if (!user) throw new ApiError(401, '请先登录');
      if (options?.adminOnly && user.role !== 'admin') throw new ApiError(403, '请由管理员导入模板。');
      if (req.method !== 'POST') throw new ApiError(405, '请从模板页面重试');
      try { checkWrite(req); }
      catch (e) { throw new ApiError(e instanceof ApiError ? e.status : 400, '请从模板页面重试'); }
      const tooLarge = options?.tooLarge ?? '模板内容太多，请缩短文字或换一张较小的标志图片';
      if (Number(req.headers['content-length']) > limit) throw new ApiError(413, tooLarge);
      const execute = async () => {
        const body = await readJson(req, limit, tooLarge, {invalid: failure, budget: bodyBudget});
        signal.throwIfAborted();
        return run(body, signal);
      };
      const result = await (options?.gate ? options.gate.run(execute, signal) : execute());
      if (signal.aborted) return;
      if (!Buffer.isBuffer(result)) return jsonReply(res)(200, result);
      res.setHeader('Content-Type', 'application/pdf');
      res.end(result);
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof BusyError) res.setHeader('Retry-After', '2');
      jsonReply(res)(e instanceof ApiError ? e.status : e instanceof SyntaxError ? 400 : 503,
        {error: e instanceof ApiError ? e.message : failure});
    } finally { dispose(); }
  };
}
