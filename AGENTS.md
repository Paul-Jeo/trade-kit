# Trade Kit · AGENTS

## 目录地图与唯一权威源（禁止自造平行实现）

- **产品与设计锚点**：[SPEC.md](SPEC.md) 定产品与数据边界，[PRODUCT.md](PRODUCT.md) 定用户定位，[DESIGN.md](DESIGN.md) 与 `calm-ui` 约束前端视觉与交互；业务细则见 [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)，全仓索引见 [docs/README.md](docs/README.md)。
- **同构核心域（`src/` 根部纯 TS）**：`src/domain.ts`（`totals` 唯一金额与数据结构口径）、`src/documents.ts`（`documentView` 驱动五份单据）、`src/companies.ts`、`src/company-templates.ts`、`src/localization.ts`、`src/crm-domain.ts`、`src/overview-domain.ts`、`src/bot-types.ts`、`src/chat-types.ts`、`src/kb-types.ts`；前后端与测试共用，严禁另算金额或自造副本类型。
- **前端分层（严格单向 `app → features → shared → core`）**：`src/App.tsx` 管路由，`src/app/` 放外壳，`src/shared/` 放公共层（基础组件唯一权威源 `src/shared/ui.tsx`，上下文与客户端在 `src/shared/`），`src/styles/` 按层管理 CSS Token 与主题；独立功能域为 `src/{orders,crm,templates,overview,products,glossary,settings,share,chat,bots,kb}/`。
- **服务端、桌面端与运维**：`server/` 管 API（唯一注册表 `server/api-registry.ts`、唯一存储入口 `server/store.ts`、PDF 渲染 `server/pdf/render.py`）；`desktop/` 管桌面端与内建技能；`scripts/` 放快测与边界脚本；`tests/` 放跨模块验收；`ops/` 管运维与部署。

## 精确命令

- 开发：`npm run dev`（专用本地库，环境安装见 [README.md](README.md)）。
- 局部快测：`npm run check:changed`（按 `git diff` 跑边界检查、受影响类型检查与单测）；边界专检：`npm run check:boundaries`；工程门禁：`npm run lint`。
- 构建与全量：`npm run build`；`LC_ALL=en_US.UTF-8 npm run verify`（PowerShell 先设 `$env:LC_ALL='en_US.UTF-8'`；单跑 `npm test` 亦须先构建并设 `LC_ALL`）。
- 专项与桌面端：`npm run test:browser`、`npm run test:ops`、`npm run desktop:test`、`npm run desktop:build`。

## 红线

1. **纯 Orca 流程**：按本机 `orca-flow` 三通道单层审查执行；未要求入库的计划与过程记录放 `~/.local/state/orca-flow/<RunID>/`，不写进仓库。
2. **冻结兼容保护**：旧多方案报价 PDF 逐字节不变，改 `render.py` 只动订单分支；禁改四组冻结测试（`legacy-pdf-freeze`、`vietnamese-freeze`、`company-upgrade`、`open-access`）、`tests/freeze/`、`src/fixtures/vi-contract-*.pdf`、`gemini-vi-v3` 策略/提示词/固定译文。
3. **边界与交互**：新功能配测试，未经允许不加依赖；`src/`（含测试）严禁引用 `tests/`；改渲染链路同步维护 `renderSources`；前端遵守 [DESIGN.md](DESIGN.md) 与 `calm-ui`，用白话、保草稿、失败可重试、正式导出不假成功。
4. **Git 与上线**：未获明确授权不提交、不推送、不切分支、不碰真实数据、不删范围外文件。非 Draft 且无 `no-auto-merge` 标签的 PR 在 CI 全绿后自动合并；`ops/deploy/update.sh` 跟踪 `main`，暂缓合并请用 Draft PR 或 `no-auto-merge`。

## 卫生与按需外链（触及对应主题时才读）

- 草稿、截图、日志统一放 `.local/` 或 `tmp/`，测试临时目录在 `finally` 自清；禁提交凭据、截图、日志与本地代理配置（`.claude/`、`.agents/`、`.specify/`、`.orca/` 等）；禁用 `git add .` / `-A` / `--no-verify`。中文汇报通道、改动摘要、验证版本、构建测试、审查裁决与未验证项。
- **Windows / 隔离测试 / PDF 踩坑**：[docs/agents-md-refs/windows-and-testing.md](docs/agents-md-refs/windows-and-testing.md)
- **端到端实跑验证指南**：[docs/verify.md](docs/verify.md)
