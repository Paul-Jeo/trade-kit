import type {Connect, Plugin} from 'vite';
import {checkWrite, requestUser} from './auth.ts';
import {ApiError} from './validation.ts';

export function templatePost(path: string, limit: number, failure: string,
  run: (body: any, signal: AbortSignal) => Promise<unknown>,
  options?: {adminOnly?: boolean; tooLarge?: string}): Connect.NextHandleFunction {
  return async (req, res, next) => {
    if (new URL(req.url || '/', 'http://localhost').pathname !== path) return next();
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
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
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req.iterator({destroyOnReturn: false})) {
        size += Buffer.byteLength(chunk);
        if (size > limit) throw new ApiError(413, tooLarge);
        chunks.push(Buffer.from(chunk));
      }
      const result = await run(JSON.parse(Buffer.concat(chunks).toString()), controller.signal);
      if (controller.signal.aborted) return;
      res.setHeader('Content-Type', Buffer.isBuffer(result) ? 'application/pdf' : 'application/json; charset=utf-8');
      res.end(Buffer.isBuffer(result) ? result : JSON.stringify(result));
    } catch (e) {
      if (controller.signal.aborted) return;
      res.statusCode = e instanceof ApiError ? e.status : e instanceof SyntaxError ? 400 : 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({error: e instanceof ApiError ? e.message : failure}));
    } finally { res.off('close', abort); }
  };
}

export function templateApi(name: string, middleware: () => Connect.NextHandleFunction): Plugin {
  return {name, configureServer(s) { s.middlewares.use(middleware()); }, configurePreviewServer(s) { s.middlewares.use(middleware()); }};
}
