# Trade Kit

Trade Kit 帮助外贸团队管理客户和产品，把一张订单生成报价单、形式发票、销售合同、商业发票和装箱单。前端使用 React、TypeScript 和 Vite，后端使用 Fastify 和 PostgreSQL，PDF 与翻译由独立进程处理。

[一页规格](SPEC.md) · [现行需求](docs/REQUIREMENTS.md) · [使用说明](docs/USER-GUIDE.md) · [模块导航](docs/README.md) · [部署与恢复](docs/SERVER-DEPLOYMENT.md)

## 开始一项改动

先读根目录 [SPEC.md](SPEC.md) 锁定范围、状态归属与不变量，再按 [AGENTS.md](AGENTS.md) 与本机 `orca-flow`（小改直通 / 排障先红后绿 / 常规功能 / 架构重档）执行。过程计划与审查记录保存在本机 Run 目录。[开发手册](docs/DEVELOPMENT.md)列出存放位置、保护测试与实跑步骤。

## 本地运行

准备 Node.js 24、PostgreSQL 17、Python 3 和中英文字体。模板预览还需要 Chrome 或 Chromium，处理 Excel 和 Word 需要 LibreOffice。配置见 [PDF 说明](docs/PDF.md)。

```sh
npm ci
python3 -m venv .local/venv
.local/venv/bin/python -m pip install -r server/pdf/requirements.txt
export QUOTE_PYTHON="$PWD/.local/venv/bin/python"
export QUOTE_PG_BIN="$(pg_config --bindir)"
node --env-file-if-exists=.env ops/local.mjs
```

以上命令在有 POSIX shell 的环境下使用。默认数据库由本地脚本在 `127.0.0.1:55432` 启动。已有专用开发库时，设置 `DATABASE_URL` 后运行 `npm run dev`。打开终端显示的本机地址，默认是 <http://127.0.0.1:5173/>。

默认免登录，首次打开先选公司。所有能访问该服务的人都能查看和修改共享工作区的资料。只有设置 `QUOTE_OPEN_ACCESS=0` 启用账号模式时，才需要在本机建立首位管理员。[账号模式说明](docs/TEAM-API.md)

## 开发与检查

- 组件用 `PascalCase.tsx`，Hook 用 `useXxx.ts`，其他业务模块用 `kebab-case.ts`。按业务归入对应目录，测试用 `*.test.ts`。
- 使用 UTF-8、LF 和两空格缩进，Python 用四空格。新增 TypeScript 代码用单引号和分号。类型使用 `import type` 或内联 `type`，直接导入实现模块。Node 加载的相对路径带文件扩展名。
- `npm run lint` 检查文档链接、导入边界和 PDF 缓存依赖。`npm run typecheck` 检查应用类型。`npm run verify` 依次检查工程规则、构建、检查测试类型并执行测试。
- 测试自行创建临时数据库，需要完整 Git 历史、PostgreSQL 工具和上述 PDF 环境。字体不匹配时，测试报告会标明跳过的基准比对。

```sh
LC_ALL=en_US.UTF-8 npm run verify
```

PowerShell 中先执行 `$env:LC_ALL = 'en_US.UTF-8'`，再执行 `npm run verify`。Linux 上要确保测试账号能在 PostgreSQL 套接字目录创建锁文件。

运维测试在 Linux 上单独运行 `npm run test:ops`，其中两项依赖 Bash 和 POSIX 权限。构建后运行 `npm run test:browser`，用本机 Chrome 和模拟数据检查单据预览、语言切换、缓存、横屏产品切换、试算复制回执和跟进草稿保留。可用 `PERSISTENCE_PLAYWRIGHT` 指向 Playwright 的入口文件。

## 代码审查与发布

[GitHub Actions](.github/workflows/ci.yml) 检查 PR、主分支推送和手动触发的运行。同一 PR 有新提交时取消旧检查。容器构建阶段独立验证打包范围。提交者在 [PR 模板](.github/pull_request_template.md) 写明对应需求、验证结果、跳过项与回退方式。

服务器更新脚本跟踪 `main`。合入可能触发生产更新，须分别确认合并及上线授权。涉及数据库或容器配置时按[部署说明](docs/SERVER-DEPLOYMENT.md)处理。
