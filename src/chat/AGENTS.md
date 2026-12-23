# src/chat/ · 局部规范

触及多平台聊天工作台（WhatsApp / Zalo / Meta）、右侧 Copilot、聊天翻译条或 CRM 联查抽屉时必读。全局规则见 [AGENTS.md](../../AGENTS.md)，视觉规范见 [DESIGN.md](../../DESIGN.md)。

## 关键入口

- 主工作台与分栏：[ChatPage.tsx](ChatPage.tsx)、[ChatLeftRail.tsx](ChatLeftRail.tsx)、[ChatMessageItem.tsx](ChatMessageItem.tsx)、[ChatRightPanel.tsx](ChatRightPanel.tsx)、[ChatTranslateBar.tsx](ChatTranslateBar.tsx)。
- 状态与纯逻辑（优先把可测逻辑留在纯 `.ts` 中）：[chat-state.ts](chat-state.ts)、[chat-right-panel-state.ts](chat-right-panel-state.ts)、[chat-translate-state.ts](chat-translate-state.ts)、[chat-desktop-state.ts](chat-desktop-state.ts)、[chat-client.ts](chat-client.ts)。
- 共享契约与公共组件：[src/chat-types.ts](../../src/chat-types.ts)、[src/shared/ui.tsx](../../src/shared/ui.tsx)、[src/shared/ProviderModelPicker.tsx](../../src/shared/ProviderModelPicker.tsx)、样式 [src/styles/chat.css](../../src/styles/chat.css)。

## 模块红线

1. **严格单向分层**：`src/chat/` 属于 `feature` 层，只能依赖 `src/shared/` 与 `src/` 根核心域；严禁导入 `src/app/`、其他 feature 形成循环、`server/` 或 `tests/`。
2. **输入法与发送安全**：输入框必须遵守 `Enter` 发送 / `Shift+Enter` 换行，且经 `isImeComposing` / `preventImeSubmit` 防止中文输入法选词误发；切换会话或失败时保草稿不丢字。
3. **Copilot 与翻译解耦**：聊天 Copilot 走本地 Bot 提供商，不耦合翻译渠道；界面用白话，报错可重试。

## 必跑验证

- 局部快测：`npm run check:changed`（优先跑同名单测、边界检查与前端类型检查）；改动跨多个聊天状态文件时补跑全目录 `node --experimental-strip-types --test src/chat/*.test.ts`
- UI 变更自查：[docs/styleguide/ux-review-rubric.md](../../docs/styleguide/ux-review-rubric.md)
