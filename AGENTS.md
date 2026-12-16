# Trade Kit · AGENTS

## 目录地图

- 规格与文档：[SPEC.md](SPEC.md) 定产品与架构边界，[现行需求](docs/REQUIREMENTS.md) 记业务规则，[开发实测](docs/DEVELOPMENT.md) 记环境与验证，[模块导航](docs/README.md) 索引全仓。
- 同构核心域：`src/domain.ts`（`totals` 唯一金额口径）、`src/documents.ts`（`documentView` 驱动五份单据）、`src/companies.ts`、`src/company-templates.ts`、`src/localization.ts` 等共享纯 TS 模块留在 `src/` 根部供前后端与测试共用。
- 前端分层：`src/App.tsx` 管路由，`src/app/` 放外壳，`src/shared/` 放公共 UI、上下文与客户端，`src/orders/`、`src/crm/`、`src/templates/`、`src/overview/`、`src/products/`、`src/glossary/`、`src/settings/`、`src/share/` 为独立功能域，`src/styles/` 按层管理 CSS。依赖严格单向：`app → features → shared → 根核心域`。
- 服务端：`server/` 管 API、鉴权、PostgreSQL 存储、模板、翻译与 PDF 任务（`server/pdf/render.py`）。`src/`、`server/` 就近放单测，`tests/` 放跨模块验收，`ops/` 管运维。

## 命令

- 开发：`npm run dev`（专用本地库，安装见 [README.md](README.md)）。
- 快测：`node --experimental-strip-types --test src/documents.test.ts`；工程检查：`npm run lint`；构建含类型检查：`npm run build`。
- 全量：`LC_ALL=en_US.UTF-8 npm run verify`（lint → build → test；PowerShell 先设 `$env:LC_ALL='en_US.UTF-8'`）。单跑 `npm test` 也须先构建并设 `LC_ALL`。
- 专项：`npm run test:ops`、`npm run test:browser`（隔离库、独立端口、本机 Chrome、假翻译；跳过或受限须说明，禁改断言绕过）。

## 红线

1. **纯 Orca 流程**：按本机 `orca-flow` 单主控分流执行；未要求入库的计划与过程记录放 `~/.local/state/orca-flow/<RunID>/`，不写进业务仓库。
2. **兼容保护**：旧多方案报价 PDF 逐字节不变，改 `render.py` 只动订单分支；保护四组冻结测试、`tests/freeze/`、旧单版式、`gemini-vi-v3` 策略/提示词/固定译文。
3. **代码与交互**：新功能配测试，未经允许不加依赖；`src/`（含测试）不引 `tests/`；改渲染链路同步维护 `renderSources`；前端遵守 [DESIGN.md](DESIGN.md) 与 `calm-ui`，用白话、保草稿、失败可重试、正式导出不假成功。
4. **Git 与上线**：未获明确授权不提交、不推送、不切分支、不碰真实数据，不删范围外文件。非 Draft 且未标 `no-auto-merge` 的 PR 在 CI 全绿后由 GitHub Actions 自动合并；`ops/deploy/update.sh` 跟踪 `main`，需暂缓合并或上线时改开 Draft PR 或加 `no-auto-merge` 标签。

## 卫生与交付

草稿、截图、日志放 `.local/` 或 `tmp/`，测试临时目录自清。禁提交凭据、本地代理配置（`.claude/`、`.agents/`、`.specify/`、`.orca/` 等）与临时产物；禁用 `git add .` / `-A` / `--no-verify`。中文汇报路径档位、改动摘要、验证版本、构建测试、审查结论与未验证项。
