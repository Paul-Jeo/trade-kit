# Trade Kit · AGENTS

## 唯一权威源（禁平行实现）

- [范围与数据边界](SPEC.md) · [产品定位](PRODUCT.md) · [视觉交互](DESIGN.md) 与 `calm-ui` · [业务细则](docs/REQUIREMENTS.md) · [导航](docs/README.md)
- **同构核心域**（`src/` 根部纯 TS，前后端共用）：`domain.ts`（`totals` 唯一金额口径）、`documents.ts`（`documentView` 五联单）、`companies.ts`、`company-templates.ts`、`localization.ts`、`crm-domain.ts`、`overview-domain.ts`、`bot-types.ts`、`bot-orchestration-types.ts`、`chat-types.ts`、`kb-types.ts`、`prospect-types.ts`、`prospect-rules.ts`。
- **前端严格单向 `app → features → shared → core`**：`src/App.tsx` 路由，`src/app/` 外壳，`src/shared/` 公共层（基础组件仅用 `src/shared/ui.tsx`），`src/styles/` 主题 Token；功能域 `src/{orders,crm,itineraries,templates,overview,products,glossary,settings,share,chat,bots,kb,prospecting,trade-guide}/`。
- `server/` API（`api-registry.ts`、`store.ts`、`pdf/render.py`），`desktop/` 桌面端与内建技能，`scripts/` 快测与门禁，`tests/` 验收，`ops/` 运维。

## 精确命令

- 开发：`npm run dev`（专用本地库，[安装](README.md)）。
- 本机开发与交审默认跑 `npm run check:changed`、改动相关的定向单测、`npm run build` 和 `npm run lint`。**严禁本机盲跑全仓 `npm test`**，全仓与跨平台回归交给云端并行 CI。
- 专检：`npm run check:boundaries`、`npm run check:design`。全量入口保留 `LC_ALL=en_US.UTF-8 npm run verify`（PowerShell 先设 `$env:LC_ALL='en_US.UTF-8'`）。
- 专项与桌面端：`npm run test:browser`、`npm run test:ops`、`npm run desktop:test`、`npm run desktop:build`。

## 红线

1. **纯 Orca 流程**：按本机 `orca-flow` 三通道单层审查执行；未要求入库的计划与过程记录放 `~/.local/state/orca-flow/<RunID>/`，不写进仓库。
2. **冻结兼容保护**：旧多方案报价 PDF 逐字节不变，改 `render.py` 只动订单分支；禁改四组冻结测试（`legacy-pdf-freeze`、`vietnamese-freeze`、`company-upgrade`、`open-access`）、`tests/freeze/`、`src/fixtures/vi-contract-*.pdf`、`gemini-vi-v3` 策略/提示词/固定译文。
3. **边界与交互**：新功能配测试，未经允许不加依赖；`src/`（含测试）严禁引用 `tests/`；改渲染链路同步维护 `renderSources`；前端遵守 [DESIGN.md](DESIGN.md) 与 `calm-ui`，用白话、保草稿、失败可重试、正式导出不假成功。
4. **Git 与上线**：未获明确授权不提交、不推送、不切分支、不碰真实数据、不删范围外文件。Commit 标题下写 2–3 句因果正文；开 PR 必按 [.github/pull_request_template.md](.github/pull_request_template.md) 写齐 `Why / What changed / Risk & Rollback / Verification` 4 节（CI 自动校验）。Ready PR 在 CI 全绿后自动合并进 `main`（`ops/deploy/update.sh` 跟踪上线）；暂缓合并请开 Draft PR。

## 卫生与按需阅读

- 草稿、截图、日志放 `.local/` 或 `tmp/`，测试临时目录自清；禁提交凭据、截图、日志与代理配置（`.claude/`、`.agents/`、`.specify/`、`.orca/` 等）；禁用 `git add .` / `-A` / `--no-verify`。中文汇报通道、改动、验证、审查与未验项。
- [Windows / 隔离测试 / PDF](docs/agents-md-refs/windows-and-testing.md) · [端到端验证](docs/verify.md) · [UI 审查](docs/styleguide/ux-review-rubric.md)
- **局部规范（触及必读）**：[desktop/AGENTS.md](desktop/AGENTS.md) · [server/bots/AGENTS.md](server/bots/AGENTS.md) · [src/bots/AGENTS.md](src/bots/AGENTS.md) · [src/chat/AGENTS.md](src/chat/AGENTS.md) · [server/pdf/AGENTS.md](server/pdf/AGENTS.md) · [server/prospecting/AGENTS.md](server/prospecting/AGENTS.md) · [src/prospecting/AGENTS.md](src/prospecting/AGENTS.md)
