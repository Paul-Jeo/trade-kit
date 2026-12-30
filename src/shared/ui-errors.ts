const IPC_PREFIX_RE = /^(?:(?:Error invoking remote method ['"][^'"]+['"]|[A-Za-z0-9_]*Error):\s*)+/i;
export function isBotBusyMessage(message: unknown) {
  return typeof message === 'string' && /\bbusy\b|忙碌|上一条.*(?:进行中|处理中)|本机正在运行|对话正在进行|(?:turn|run|generation).*(?:already|in progress|running|active)/i.test(message.replace(IPC_PREFIX_RE, ''));
}
const TECH_DIAGNOSTIC_RE =
  /数据库|接口|服务器|服务端|后端|渲染|任务租约|任务不存在|请求|堆栈|\b(API|worker|token|schema|SQL|Traceback|TypeError|ReferenceError|RangeError|URIError|EvalError|IPC|Electron|ENOENT|EACCES|EPERM|EPIPE|ETIMEDOUT|EISDIR|ENOTDIR|EMFILE|EADDRINUSE|ERR_[A-Z0-9_]+|UnhandledPromiseRejection)\b|(?:\/Users\/|\/home\/|node_modules\/)|[A-Za-z]:\\|https?:\/\/|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i;
const MIXED_ENGLISH_DIAG_RE =
  /\b(?:Error|Exception|Cannot|Failed|Failure|Invalid|Unexpected|Undefined|Rejected|Timeout|Timed out|Remote method|Invoking|Unhandled|Exit code|Status code|Spawn)\b|\bat\s+[\w.<>$]+\s*\([^)]*:\d+:\d+\)|[A-Za-z]{2,}(?:\s+[a-z]{2,}){2,}/i;

/** Keep actionable business validation; do not display infrastructure diagnostics. */
export function readableError(message:unknown, fallback='操作未完成，请稍后重试。') {
  if(typeof message!=='string'||!message.trim())return fallback;
  const cleaned=message.trim().replace(IPC_PREFIX_RE,'').trim();
  if(!cleaned)return fallback;
  if(/Failed to fetch|Load failed|NetworkError|ECONN|ENOTFOUND|fetch failed/i.test(cleaned))return '连接中断，请检查网络后重试。';
  if(/渲染环境已更新/.test(cleaned))return '报价预览已更新，请重新生成 PDF。';
  if(/修订|工作区已被修改/.test(cleaned))return '报价内容有更新，请先保存当前内容，再读取最新报价。';
  if(/请求过多/.test(cleaned))return '操作过于频繁，请一分钟后重试。';
  if(/翻译请求已取消/.test(cleaned))return '翻译已取消，中文报价已保留。请重新生成译文。';
  if(isBotBusyMessage(cleaned))return '上一条还在处理，请稍候再试。';
  if(/\bcancell?ed\b|\bAbortError\b|已取消|已停止生成|已停止当前/i.test(cleaned))return '已停止当前操作。';
  if(/Gemini|翻译.*配置|__K\d*/i.test(cleaned))return '自动翻译未完成，请重试；仍无法完成时，可手动补全译文或联系管理员。';
  if(/首次配置.*本机/.test(cleaned))return '请在安装工作台的电脑上设置首位管理员。';
  if(/JSON|SyntaxError|Unexpected token|Unexpected end|not valid JSON/i.test(cleaned))return fallback;
  if(TECH_DIAGNOSTIC_RE.test(cleaned)||MIXED_ENGLISH_DIAG_RE.test(cleaned))return fallback;
  // Unexpected English-only exceptions are diagnostics, not translated UI copy.
  if(!/[\u3400-\u9fff]/.test(cleaned))return fallback;
  return cleaned;
}
