import test from 'node:test';
import assert from 'node:assert/strict';
import {readableError} from './ui-errors.ts';

test('technical diagnostics become actionable messages without identifiers or paths',()=>{
  const fallback='PDF 预览未能更新，请重试。';
  for(const message of ['数据库不可用','Worker 已停止','Traceback: /Users/operator/render.py','生成失败：API /api/pdf','任务租约已失效','TypeError: Cannot read properties of null','接口不存在','JSON 格式错误','Unexpected token < in JSON','故障 b6b5e01d-a95a-40c7-aac4-45ef8a7ec9c8']) {
    assert.equal(readableError(message,fallback),fallback);
  }
  assert.match(readableError('Gemini HTTP 503'),/自动翻译未完成/);
  assert.match(readableError('渲染环境已更新，请重新生成'),/重新生成 PDF/);
  assert.match(readableError('Failed to fetch'),/检查网络/);
  assert.equal(readableError(undefined,fallback),fallback);
});

test('business validation retains the cause and required next step',()=>{
  for(const message of ['名称或密码错误','单张图片超过10MiB','译文中的数字与原文不一致，请重试','译文仍有中文，请修改原文或重试','请填写第 1 行单价','平台翻译服务已暂停，请联系管理员','已达今日翻译次数上限；中文报价和已完成译文已保留'])assert.equal(readableError(message),message);
  assert.match(readableError('报价已被修改，请读取最新修订'),/先保存当前内容/);
});

test('Bot IPC nested exceptions preserve actionable Chinese and classify follow-ups', () => {
  const prefix = "Error invoking remote method 'tk:botStartBotChatTurn': Error: ";
  assert.equal(readableError(prefix + prefix + '请重新选择图片'), '请重新选择图片');
  assert.match(readableError(prefix + 'Turn already in progress'), /上一条还在处理/);
});
