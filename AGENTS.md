# Trade Kit · AGENTS

## 目录地图与唯一权威源（禁止自造平行实现）

- **产品与设计锚点**：[SPEC.md](SPEC.md) 定范围与数据边界，[PRODUCT.md](PRODUCT.md) 定定位，[DESIGN.md](DESIGN.md) 与 `calm-ui` 约视觉交互；业务细则见 [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)，全仓导航见 [docs/README.md](docs/README.md)。
- **同构核心域（`src/` 根部纯 TS）**：`domain.ts`（`totals` 唯一金额口径）、`documents.ts`（`documentView` 五联单）、`companies.ts`、`company-templates.ts`、`localization.ts`、`crm-domain.ts`、`overview-domain.ts`、`bot-types.ts`、`chat-types.ts`、`kb-types.ts`；前后端共用，禁自造副本。
- **前端分层（严格单向 `app → features → shared → core`）**：`src/App.tsx` 路由，`src/app/` 外壳，`src/shared/` 公共层（基础组件唯一真源 `src/shared/ui.tsx`），`src/styles/` 主题 Token；功能域 `src/{orders,crm,templates,overview,products,glossary,settings,share,chat,bots,kb}/`。
- **服务端与桌面端**：`server/` 管 API（`api-registry.ts`、`store.ts`、`pdf/render.py`）；`desktop/` 管桌面端与内建技能；`scripts/` 放快测与门禁；`tests/` 放验收；`ops/` 管运维。

## 精确命令

- 开发：`npm run dev`（专用本地库，环境安装见 [README.md](README.md)）。
- 局部快测：`npm run check:changed`（按 `git diff` 跑设计棘轮、边界检查、类型检查与单测）；专检：`npm run check:boundaries`、`npm run check:design`、`npm run lint`。
- 构建与全量：`npm run build`；`LC_ALL=en_US.UTF-8 npm run verify`（PowerShell 先设 `$env:LC_ALL='en_US.UTF-8'`；单跑 `npm test` 亦须先构建并设 `LC_ALL`）。
- 专项与桌面端：`npm run test:browser`、`npm run test:ops`、`npm run desktop:test`、`npm run desktop:build`。

## 红线

1. **纯 Orca 流程**：按本机 `orca-flow` 三通道单层审查执行；未要求入库的计划与过程记录放 `~/.local/state/orca-flow/<RunID>/`，不写进仓库。
2. **冻结兼容保护**：旧多方案报价 PDF 逐字节不变，改 `render.py` 只动订单分支；禁改四组冻结测试（`legacy-pdf-freeze`、`vietnamese-freeze`、`company-upgrade`、`open-access`）、`tests/freeze/`、`src/fixtures/vi-contract-*.pdf`、`gemini-vi-v3` 策略/提示词/固定译文。
3. **边界与交互**：新功能配测试，未经允许不加依赖；`src/`（含测试）严禁引用 `tests/`；改渲染链路同步维护 `renderSources`；前端遵守 [DESIGN.md](DESIGN.md) 与 `calm-ui`，用白话、保草稿、失败可重试、正式导出不假成功。
4. **Git 与上线**：未获明确授权不提交、不推送、不切分支、不碰真实数据、不删范围外文件。Commit 标题下写 2–3 句因果正文；开 PR 必按 [.github/pull_request_template.md](.github/pull_request_template.md) 写齐 `Why / What changed / Risk & Rollback / Verification` 4 节（CI 自动校验）。Ready PR 在 CI 全绿后自动合并进 `main`（`ops/deploy/update.sh` 跟踪上线）；暂缓合并请开 Draft PR。

## 卫生与按需外链（触及对应主题时才读）

- 草稿、截图、日志放 `.local/` 或 `tmp/`，测试临时目录自清；禁提交凭据、截图、日志与代理配置（`.claude/`、`.agents/`、`.specify/`、`.orca/` 等）；禁用 `git add .` / `-A` / `--no-verify`。中文汇报通道、改动、验证、审查与未验项。
- **Windows / 隔离测试 / PDF 踩坑**：[docs/agents-md-refs/windows-and-testing.md](docs/agents-md-refs/windows-and-testing.md)
- **端到端实跑验证指南**：[docs/verify.md](docs/verify.md)
- **UI 审查打分卡**：[docs/styleguide/ux-review-rubric.md](docs/styleguide/ux-review-rubric.md)
- **核心目录局部规范（触及必读）**：[desktop/AGENTS.md](desktop/AGENTS.md) · [server/bots/AGENTS.md](server/bots/AGENTS.md) · [src/bots/AGENTS.md](src/bots/AGENTS.md) · [src/chat/AGENTS.md](src/chat/AGENTS.md) · [server/pdf/AGENTS.md](server/pdf/AGENTS.md)
