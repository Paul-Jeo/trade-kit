import { defineApi, jsonReply, readJson, uuidPattern } from './api-plugin.ts';
import type { Connect } from 'vite';
import { requestUser, checkWrite } from './auth.ts';
import { ApiError } from './api-error.ts';
import { store } from './store.ts';
import {
  readUnifiedTranslationConfig,
  saveUnifiedTranslationConfig,
  testUnifiedTranslationConfig,
  translationConfigStatus,
} from './translation-config.ts';
import { currentLocalization, enqueueLocalization, pollLocalization, editLocalization } from './localization-service.ts';
import { translationBudget } from './translation-budget.ts';
import { isTranslationLanguage, type TranslationLanguage } from '../src/localization.ts';

const targetLanguage = (value: unknown): TranslationLanguage => {
  if (value === undefined || value === null || value === '') return 'vi';
  if (!isTranslationLanguage(value)) throw new ApiError(400, '目标语言无效');
  return value;
};

export function localizationMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;
    const config = path === '/api/translation-config';
    const configTest = path === '/api/translation-config/test';
    const status = path === '/api/translation-status';
    const usage = path === '/api/translation-usage';
    const quote = path.match(/^\/api\/quotes\/([^/]+)\/localization$/);
    const item = path.match(/^\/api\/localizations\/([^/]+)$/);
    if (!config && !configTest && !status && !usage && !quote && !item) return next();

    const reply = jsonReply(res);
    const user = requestUser(req);
    if (!user) return reply(401, { error: '请先登录' });
    if (item && !uuidPattern.test(item[1])) return reply(404, { error: '译文不存在' });

    try {
      if (req.method === 'GET') {
        if (config) return reply(200, await translationConfigStatus());
        if (configTest) throw new ApiError(405, '不支持的请求');
        if (usage) return reply(200, await translationBudget.read());
        if (status) {
          const cfg = await readUnifiedTranslationConfig().catch(() => null);
          return reply(200, { available: Boolean(cfg?.apiKey), budget: await translationBudget.read() });
        }
        if (quote) {
          const language = targetLanguage(url.searchParams.get('language'));
          const { quote: q } = await store.quote(decodeURIComponent(quote[1]));
          return reply(200, { localization: await currentLocalization(q, language) });
        }
        return reply(200, await pollLocalization(item![1]));
      }

      if (
        (config && req.method !== 'PUT') ||
        (configTest && req.method !== 'POST') ||
        usage || status ||
        (quote && req.method !== 'POST') ||
        (item && req.method !== 'PATCH')
      ) {
        throw new ApiError(405, '不支持的请求');
      }

      if ((config || configTest) && user.role !== 'admin') {
        throw new ApiError(403, '只有管理员可以修改或测试翻译 API 设置。');
      }

      checkWrite(req);
      const body = await readJson(req, 1024 * 1024, '请求超过 1MiB');
      if (config) return reply(200, await saveUnifiedTranslationConfig(body));
      if (configTest) return reply(200, await testUnifiedTranslationConfig(body));
      if (quote) {
        if (!Number.isSafeInteger(body.revision)) throw new ApiError(400, '报价修订无效');
        return reply(200, { localization: await enqueueLocalization(decodeURIComponent(quote[1]), body.revision, targetLanguage(body.language)) });
      }
      return reply(200, await editLocalization(item![1], body.version, body.edits));
    } catch (e) {
      reply(
        e instanceof ApiError ? e.status : e instanceof SyntaxError ? 400 : 503,
        { error: e instanceof ApiError ? e.message : e instanceof SyntaxError ? 'JSON 格式错误' : '翻译服务暂不可用，请重试' },
      );
    }
  };
}

export const localizationApi = defineApi('localization-api', localizationMiddleware);
