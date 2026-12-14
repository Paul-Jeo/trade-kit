# Trade Kit · 外贸单证 — 给代码代理的说明

本项目由 Claude 协调和验收，代码代理（Codex 等）按任务说明写代码。只做任务说明里的事，不顺手改别的。

## 项目

- 前端：React + TypeScript + Vite，外壳和路由在 `src/App.tsx`。订单、客户、模板分别在 `src/orders/`、`src/crm/`、`src/templates/`，通用组件在 `src/ui.tsx`，样式主要在 `src/workbench.css`。详见[模块导航](docs/README.md)。
- 后端：Node（`server/`），PostgreSQL 保存数据；PDF 由 `server/pdf/render.py`（Python ReportLab）生成，PDF 任务由 worker 处理。
- 业务模型：一张订单（`Quote`，`docType: 'order'`）驱动五份单据：报价单、形式发票 PI、销售合同、商业发票 CI、装箱单。`src/documents.ts` 的 `documentView(order, type)` 生成每份单据的视图，金额共用 `src/domain.ts` 的 `totals`。需求和对应规格见[现行需求](docs/REQUIREMENTS.md)。

## 命令

- 测试：`LC_ALL=en_US.UTF-8 npm test`（必须带 `LC_ALL`，否则测试里的 PostgreSQL 启动失败）。
- 构建与类型检查：`npm run build`。
- 渲染单个 PDF：`python3 server/pdf/render.py out.pdf < data.json`。
- 如果沙箱不允许启动数据库或端口，测试跑不了就如实说明，不要改测试去绕过。

## 一期踩过的坑（2026-11-17）

- 先 `npm run build` 再跑测试：有一条测试检查构建出来的页面，没有 `dist/` 时会失败。
- 一期的四组保护测试（`server/legacy-pdf-freeze.test.ts`、`server/vietnamese-freeze.test.ts`、`src/company-upgrade.test.ts`、`server/open-access.test.ts`）和 `tests/freeze/` 的基准文件不许改断言；越南语单据文字比对依赖字体，换了字体的电脑会显示“跳过”。
- 本机起测试数据库时，PostgreSQL 的套接字路径不能超过 103 个字符；临时目录很深时用 `-k ''` 只开端口。端口先查有没有被占。
- 界面实测要连自己起的数据库和端口；不想花翻译次数时，翻译进程用 `node --import <假响应脚本>` 拦下对外请求，不要连真实翻译服务。
- 本机的 Playwright 没装自带浏览器，用 `chromium.launch({channel: 'chrome'})` 调本机 Chrome。
- 订单的版式是订单快照（`template.layout`，有 `companyId` 的订单才算）；一期之前的旧订单按 `documentSettings.layout` 解析，这个旧设置不要再改。
- 越南语的译文策略名 `gemini-vi-v3`、提示词和固定译文一字不改；新语言各用自己的策略名，查译文时一定带上语言。

## 模板管理一期踩过的坑（2026-11-19）

- 本机测试启动 PostgreSQL 时，如果报 `could not create shared memory segment: No space left on device`，先检查中断测试留下的共享内存段。本机遇到过残段占满系统上限（`kern.sysv.shmmni=32`）。用 `ipcs -m` 查看共享内存段。确认段属于自己、`NATTCH` 为 0 且来自已停止的测试数据库后，用 `ipcrm -m <段 ID>` 逐个清理，再重跑测试。
- 自 2026-12-08 起，上线脚本拉取 `main`（见 [ops/deploy/update.sh 第 8 行](ops/deploy/update.sh#L8)）。功能分支完成后合入 `main` 才会触发上线；只推送 `feature/trade-documents` 或原 `codex/bilingual-local-v1` 不会触发上线。

## 四期踩过的坑（2026-11-25）

- `src/` 里的任何文件（包括 `*.test.ts`）都不能引用 `tests/` 下的文件：`tsconfig.json` 会类型检查整个 `src/`，而 `.dockerignore` 排除了 `tests/`，服务器构建镜像时 `npm run build` 会失败，自动更新保留旧版本、不报警。测试数据放在 `src/*.fixture.ts`。推送前可以按镜像条件自查：只拷 `package*.json index.html tsconfig.json vite.config.ts public src server` 到临时目录再 `npm run build`。

## 前端交互硬约束

- 前端页面与组件改造默认遵循 `calm-ui`（`experience.md`、`b2b-forms.md`、`motion.md`）。
- 金额、数量与合计列右对齐并启用等宽数字（`tabular-nums`）；低频选项收进带当前值摘要的折叠区，主界面只留高频核心项。
- 表单编辑实时重算并保持草稿防丢；PDF 渲染、翻译或外部接口超时/失败时必须优雅降级（保留已填内容与原文、给白话提示与重试），不白屏、不抛原始错误。
- 正式生成/导出单据、不可逆提交等操作严禁做假成功（乐观更新）；可逆轻操作做乐观更新时必须配失败回滚与防连点乱序。

## 规矩

1. 界面文字给不懂技术的外贸业务员看：用短句白话。不要出现"接口、请求、同步、副本、修订、字段、校验、JSON"等技术词，也不要显示原始错误信息。
2. 旧的多方案报价单（`docType` 为空）的 PDF 输出必须逐字节不变。改 `render.py` 时，只在订单单据的分支里改。
3. 沿用周围代码的写法：命名、缩写风格、注释密度与现有文件一致。不引入新依赖，除非任务说明允许。
4. 新功能要配测试（`src/*.test.ts` 或 `server/*.test.ts`），改动不能让现有测试失败。
5. 不要提交（git commit）、不要推送、不要切换分支，不要删除任务说明以外的文件。
6. 完成后用中文简要汇报：改了哪些文件、做了什么、测试和构建结果、还有什么没做或不确定。
