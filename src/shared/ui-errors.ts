/** Keep actionable business validation; do not display infrastructure diagnostics. */
export function readableError(message:unknown, fallback='操作未完成，请稍后重试。') {
  if(typeof message!=='string'||!message.trim())return fallback;
  if(/Failed to fetch|Load failed|NetworkError|ECONN|ENOTFOUND|fetch failed/i.test(message))return '连接中断，请检查网络后重试。';
  if(/渲染环境已更新/.test(message))return '报价预览已更新，请重新生成 PDF。';
  if(/修订|工作区已被修改/.test(message))return '报价内容有更新，请先保存当前内容，再读取最新报价。';
  if(/请求过多/.test(message))return '操作过于频繁，请一分钟后重试。';
  if(/翻译请求已取消/.test(message))return '翻译已取消，中文报价已保留。请重新生成译文。';
  if(/Gemini|翻译.*配置|__K\d*/i.test(message))return '自动翻译未完成，请重试；仍无法完成时，可手动补全译文或联系管理员。';
  if(/首次配置.*本机/.test(message))return '请在安装工作台的电脑上设置首位管理员。';
  if(/JSON|SyntaxError|Unexpected token|Unexpected end|not valid JSON/i.test(message))return fallback;
  if(/数据库|接口|服务器|服务端|后端|渲染|任务租约|任务不存在|请求|堆栈|\b(API|worker|token|schema|SQL|Traceback|TypeError|ReferenceError)\b|(?:\/Users\/|\/home\/|node_modules\/)|https?:\/\/|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i.test(message))return fallback;
  // Unexpected English-only exceptions are diagnostics, not translated UI copy.
  if(!/[\u3400-\u9fff]/.test(message))return fallback;
  return message;
}
