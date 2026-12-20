import { store, workspaceId, type Store } from './store.ts';
import { ApiError } from './api-error.ts';

export type TranslationLimits = { daily: number|null; monthly: number|null; dailyChars?: number|null };
export type TranslationBudgetStatus = {
 daily: { used: number; limit: number|null; resetsAt: string };
 monthly: { used: number; limit: number|null; resetsAt: string };
 blocked: boolean;
 retryAt: string | null;
};

// Zero explicitly disables external requests. Invalid values never disable the limit.
export function translationLimits(env: NodeJS.ProcessEnv = process.env): TranslationLimits {
 const read = (name: string) => {
  const raw = env[name];
  if (raw === undefined || raw === 'unlimited') return null;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
   throw new ApiError(503, `${name} 配置无效，应为非负安全整数；翻译服务外发已停止`);
  return Number(raw);
 };
 const limit = (...names: string[]) => read(names.find(name => env[name] !== undefined) ?? names[0]);
 const dailyChars = limit('QUOTE_TRANSLATION_DAILY_CHAR_LIMIT', 'QUOTE_GEMINI_DAILY_CHAR_LIMIT');
 return {
  daily: limit('QUOTE_TRANSLATION_DAILY_REQUEST_LIMIT', 'QUOTE_GEMINI_DAILY_REQUEST_LIMIT', 'QUOTE_GEMINI_DAILY_LIMIT'),
  monthly: read('QUOTE_GEMINI_MONTHLY_LIMIT'),
  ...(dailyChars === null ? {} : {dailyChars}),
 };
}

// Without login anyone can press translate, so a daily cap applies on top of the configured
// limits above. Unset means 200; a value that is not a whole number also means 200 and is logged.
export const defaultDailyCap = 200;
export function translationDailyCap(env: NodeJS.ProcessEnv = process.env): number {
 const raw = env.QUOTE_TRANSLATION_DAILY_CAP;
 if (raw === undefined) return defaultDailyCap;
 if (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) return Number(raw);
 process.stderr.write(JSON.stringify({ event: 'translation-daily-cap-invalid', fallback: defaultDailyCap }) + '\n');
 return defaultDailyCap;
}
// The smaller of the two daily limits counts; capped tells whether the cap is the one that binds.
export function effectiveLimits(env: NodeJS.ProcessEnv = process.env): TranslationLimits & { capped: boolean } {
 const limits = translationLimits(env), cap = translationDailyCap(env);
 const capped = limits.daily === null || cap < limits.daily;
 return { ...limits, daily: capped ? cap : limits.daily, capped };
}
// Beijing time of the next UTC day, when the daily count starts again.
const beijing = (iso: string) => { const d = new Date(new Date(iso).getTime() + 8 * 3600000); return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${String(d.getUTCHours()).padStart(2, '0')}:00`; };
export const dailyCapMessage = (resetsAt: string) => `今天的翻译次数用完了，明天恢复（北京时间 ${beijing(resetsAt)} 起）。已经翻好的内容可以照常查看、修改和下载。`;

export function utcPeriods(now: Date) {
 if (!Number.isFinite(now.getTime())) throw new Error('Invalid budget clock');
 const day = now.toISOString().slice(0, 10);
 const month = day.slice(0, 7) + '-01';
 return {
  day, month,
  dayReset: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString(),
  monthReset: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
 };
}

type BudgetStore = Pick<Store, 'migrate' | 'transaction'>;
export class TranslationBudget {
 private db: BudgetStore;
 private workspace: string;
 private clock?: () => Date;
 constructor(db: BudgetStore = store, workspace = workspaceId, clock?: () => Date) {
  this.db = db; this.workspace = workspace; this.clock = clock;
 }
 private async access(reserve: boolean, characters = 0): Promise<TranslationBudgetStatus> {
  const limits = effectiveLimits();
  await this.db.migrate();
  return this.db.transaction(async c => {
   await c.query('INSERT INTO translation_budgets(workspace_id) VALUES($1) ON CONFLICT DO NOTHING', [this.workspace]);
   const row = (await c.query('SELECT day_start::text,month_start::text,day_used,month_used FROM translation_budgets WHERE workspace_id=$1 FOR UPDATE', [this.workspace])).rows[0];
   // Read database time after acquiring the lock, including after a UTC boundary wait.
   const now = this.clock ? this.clock() : (await c.query('SELECT clock_timestamp() AS now')).rows[0].now;
   const period = utcPeriods(now);
   let dayUsed = row.day_start === period.day ? Number(row.day_used) : 0;
   let monthUsed = row.month_start === period.month ? Number(row.month_used) : 0;
   // Separate counter in the same transaction, serialized by the workspace lock above.
   const characterKey = 'translation-characters:' + this.workspace;
   const charLimit = limits.dailyChars;
   let charsUsed = 0;
   if (charLimit != null) {
    const chars = (await c.query('SELECT day_start::text,day_used FROM translation_budgets WHERE workspace_id=$1', [characterKey])).rows[0];
    if (chars?.day_start === period.day) charsUsed = Number(chars.day_used);
   }
   const status = (): TranslationBudgetStatus => {
    const dayBlocked = limits.daily !== null && dayUsed >= limits.daily;
    const monthBlocked = limits.monthly !== null && monthUsed >= limits.monthly;
    const charsBlocked = charLimit != null && charsUsed >= charLimit;
    const blocked = dayBlocked || monthBlocked || charsBlocked;
    const resets = [dayBlocked || charsBlocked ? period.dayReset : null, monthBlocked ? period.monthReset : null].filter((x): x is string => !!x);
    return {
     daily: { used: dayUsed, limit: limits.daily, resetsAt: period.dayReset },
     monthly: { used: monthUsed, limit: limits.monthly, resetsAt: period.monthReset },
     blocked, retryAt: blocked && charLimit !== 0 && limits.daily !== 0 && limits.monthly !== 0 ? resets.sort().at(-1)! : null,
    };
   };
   if (reserve) {
    if (charLimit != null && (charsUsed >= charLimit || characters > charLimit - charsUsed))
     throw new ApiError(429, '今天的翻译字符额度不足，请减少内容或明天再试。');
    const before = status();
    if (before.blocked) {
     const monthBlocked = limits.monthly !== null && monthUsed >= limits.monthly;
     if (limits.capped && limits.daily !== 0 && !monthBlocked) throw new ApiError(429, dailyCapMessage(period.dayReset));
     const reason = limits.daily === 0 || limits.monthly === 0
      ? '工作空间已停用翻译服务，请联系管理员修改服务端次数上限'
      : `工作空间翻译服务${limits.monthly !== null && monthUsed >= limits.monthly ? '月' : '日'}次数已达上限；${before.retryAt}（UTC）后可重试`;
     throw new ApiError(429, `${reason}；中文报价和已完成译文已保留`);
    }
    if (charLimit != null) {
     charsUsed += characters;
     await c.query(`INSERT INTO translation_budgets(workspace_id,day_start,day_used) VALUES($1,$2,$3)
       ON CONFLICT(workspace_id) DO UPDATE SET day_start=excluded.day_start,day_used=excluded.day_used`,
       [characterKey, period.day, charsUsed]);
    }
    dayUsed++; monthUsed++;
    await c.query('UPDATE translation_budgets SET day_start=$2,month_start=$3,day_used=$4,month_used=$5 WHERE workspace_id=$1', [this.workspace, period.day, period.month, dayUsed, monthUsed]);
   }
   return status();
  });
 }
 read() { return this.access(false); }
 reserve(characters = 0) {
  if (!Number.isSafeInteger(characters) || characters < 0) throw new RangeError('翻译字符数无效');
  return this.access(true, characters);
 }
}

export const translationBudget = new TranslationBudget();
