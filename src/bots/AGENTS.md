# src/bots/ · 局部规范

触及 Bots 工作台（三栏对话、模型/账号选择、右侧主页与设置、需要你队列、自动化与 AI 账户设置）时必读。全局规则见 [AGENTS.md](../../AGENTS.md)，视觉规范见 [DESIGN.md](../../DESIGN.md)。

## 关键入口

- 主工作台与设置：[BotsPage.tsx](BotsPage.tsx)、[BotSettingsView.tsx](BotSettingsView.tsx)、[NeedsYou.tsx](NeedsYou.tsx)、[ProviderAccountsSettings.tsx](ProviderAccountsSettings.tsx)、[BotMarkdown.tsx](BotMarkdown.tsx)。
- 布局与共享选择器（禁止复制平行实现）：[bots-layout.ts](bots-layout.ts)、[src/shared/ProviderModelPicker.tsx](../../src/shared/ProviderModelPicker.tsx)、[src/shared/provider-model-picker-state.ts](../../src/shared/provider-model-picker-state.ts)、[src/shared/bots-client.ts](../../src/shared/bots-client.ts)、[src/shared/bot-desktop-client.ts](../../src/shared/bot-desktop-client.ts)。
- 同构契约与样式：[src/bot-types.ts](../../src/bot-types.ts)、[src/bot-models.ts](../../src/bot-models.ts)、[src/bot-grants.ts](../../src/bot-grants.ts)、[src/styles/theme/bots.css](../../src/styles/theme/bots.css)、[src/styles/theme/controls.css](../../src/styles/theme/controls.css)。

## 模块红线

1. **禁止重复造轮子**：模型/思考强度与账号切换浮层统一复用 `ProviderModelPicker` / `ProviderAccountBadge`（共享 `.vela-mp-*` 样式在 `controls.css`），禁止在 `BotsPage.tsx` 或 `bots.css` 里另写副本。
2. **串行按字段 PATCH 与偏好保留**：Bot 配置更新须经 `createSerialQueue` 串行化，模型/思考切换经 `resolveQueuedBotModelPatch` 在队列执行当下按最新已提交 `BotProfile` 解析；切换 `effort` / `thinking` 只提交对应变更字段，非布尔思考模型不覆写 `thinkingEnabled`，确保正反向快速连点与 GLM↔GPT 往返不丢偏好。
3. **Orca 几何标尺与视觉纪律**：三栏顶栏齐平 `44px`，右栏默认 `312px`（与 `BOTS_RIGHT_PANE_WIDTH` 一致），底部输入条控件 `28px`，右栏设置表单与搜索框 `32px`，分段按钮满宽均分（`.bot-segmented.is-full`）；严禁双层焦点环、卡片套双边框、未定义 CSS Token、新增硬编码 hex 色值与装饰性 Emoji；390px/420px 窄屏浮层不得溢屏裁切。
4. **注释与简洁度**：代码能表达清晰就不写分段/how 注释，仅在并发锁、竞态边界或隐藏约束处留 1 行 `why` 注释。

## 必跑验证

- 局部快测：`npm run check:changed`（自动跑设计棘轮、边界检查、类型检查与关联单测）
- 专项检查：`npm run check:design`、`npm run test:browser`（含 Bots/Copilot 几何与 390/420 浮层回归）
- UI 评审打分卡：[docs/styleguide/ux-review-rubric.md](../../docs/styleguide/ux-review-rubric.md)
