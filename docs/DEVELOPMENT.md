# 开发、存放位置与实测

[一页规格](../SPEC.md) · [执行规则](../AGENTS.md) · [模块导航](README.md) · [安装环境](../README.md)

## 文件放在哪里

| 内容 | 位置与保留方式 |
| --- | --- |
| 产品边界、入口、界面 | 根目录 `SPEC.md`、`AGENTS.md`、`README.md`。`PRODUCT.md` 提供设计背景，`DESIGN.md` 约束前端。 |
| 已确认需求与验证 | [现行需求](REQUIREMENTS.md)维护现行业务规则；[实跑验证指南](verify.md)提供端到端自证配方。过程计划与调度记录留在本机，不入库。 |
| 操作手册与踩坑外链 | 运行及接口文档在 `docs/`，跨平台与测试踩坑在 `docs/agents-md-refs/`。总览见[文档目录](README.md)。 |
| 正式素材与测试基准 | `public/`、`design/`、`src/fixtures/`、`tests/freeze/` 和分期 `fixtures/` 按原用途维护。不要整类忽略 PNG、PDF 或 JSON。 |
| 主控和审查记录 | `~/.local/state/orca-flow/<Run ID>/` 存进度、任务书、补丁及实跑结果。每个目标单独存放。 |
| 本机配置和草稿 | 使用工作区 `.env`、`.local/` 和 `tmp/`。只共享 [.env.example](../.env.example)。依赖、虚拟环境、构建产物和本地代理配置（`.claude/`、`.agents/`、`.specify/`、`.orca/` 等）不入库。 |
| 截图、日志和临时样本 | 新证据放 `.local/<任务>/`，临时文件用 `tmp/` 或系统临时目录。测试应在退出时清理自己的文件。需要保留的旧散件按原路径放 `.local/archive/<期号>/`。 |
| 数据和导出 | 开发库默认在 `.local/postgres/`。旧单可能依赖 `output/pdf/generated/`，不能把整个 `output/` 当作可清理缓存。已有交付包、浏览器证据和运维回执保留原位。详见[持久化](PERSISTENCE.md)。 |

### 私有配置与镜像

`server/private/` 已于 v1.0 剥离 Git 跟踪并在 `.gitignore` 与 `.dockerignore` 中排除，不再随代码或镜像层分发；生产环境统一通过运行时配置卷（[compose.yaml](../compose.yaml)）或环境变量注入（见[平台翻译配置](PLATFORM-TRANSLATION.md)）。不要将任何私有密钥打印、复制到前端、写入日志或在测试中使用。

[Git 忽略规则](../.gitignore)用于本地工作区。[容器忽略规则](../.dockerignore)只放行 Docker 所需的根文件及 `public/`、`src/`、`server/`、`ops/` 中的必要输入。新文件进入镜像前同时核对 Dockerfile 和忽略规则。`src/` 下连测试也不能引用 `tests/`，共用样本放 `src/*.fixture.ts`。

## 本地检查

1. 按[首页](../README.md)准备环境。使用完整 Git 历史、独立的临时 PostgreSQL 和空闲端口。不要继承业务库连接或真实翻译凭据。测试配置指向隔离目录，使用假响应。
2. 局部快测优先运行 `npm run check:changed`（按 `git diff` 自动跑边界检查、受影响类型检查与单测）。完整检查按以下顺序执行。失败时先看第一项错误，不能跳过失败项后宣称通过。

```sh
unset DATABASE_URL QUOTE_DATABASE_URL_FILE QUOTE_TRANSLATION_API_KEY QUOTE_TRANSLATION_BASE_URL QUOTE_TRANSLATION_MODEL QUOTE_CHAT_OPENAI_API_KEY QUOTE_CHAT_OPENAI_BASE_URL QUOTE_CHAT_OPENAI_MODEL GEMINI_API_KEY GEMINI_API_KEY_FILE DEEPSEEK_API_KEY
export LC_ALL=en_US.UTF-8
export QUOTE_TRANSLATION_API_CONFIG="$PWD/.local/test/no-translation.json"
export QUOTE_CHAT_OPENAI_CONFIG="$PWD/.local/test/no-chat-openai.json"
export QUOTE_GEMINI_CONFIG="$PWD/.local/test/no-gemini.json"
export QUOTE_DEEPSEEK_CONFIG="$PWD/.local/test/no-deepseek.json"
npm run verify
npm run test:ops
npm run test:browser
docker build --target build .
```

`npm run verify` 依次运行工程检查、类型检查与构建、测试类型检查和测试。运维测试需要 Bash 和 POSIX 文件权限，完整验收使用 Linux。它会重写 `ops/backup-restore-acceptance.json`，先保留需要的旧回执。Chrome 检查使用模拟数据。

CI 的独立容器检查在检出时排除 `server/private/`，只构建第一阶段，不推送镜像。正式运行镜像仍需平台配置，不能把 CI 的排除规则用于生产检出。本地无 Docker 时，可在空目录只放 `package.json`、`package-lock.json`、`index.html`、`tsconfig.json`、`vite.config.ts`、`public/`、`src/` 和不含私有配置的 `server/`，运行 `npm ci` 与 `npm run build`。单独注明未验证 Docker 引擎。

### 常见环境问题

- PowerShell 环境变量用 `$env:LC_ALL='en_US.UTF-8'` 等写法。Windows 跑含 Excel 模板渲染的全量 `npm run verify` 时，需配置 `QUOTE_SOFFICE`（LibreOffice 路径）并将 `TEMP`/`TMP` 指向不含中文的短 ASCII 路径，避免 LibreOffice 触及路径长度或编码限制。测试报告中字体不匹配而跳过的比对要单列。单份 PDF 在支持重定向的 shell 下用 `python3 server/pdf/render.py out.pdf < data.json`。
- PostgreSQL 的 Unix 套接字路径不超过 103 字符。用短临时路径，必要时隔离测试库用 `-k ''` 只监听本机端口。Linux 测试账号需要 PostgreSQL 锁目录写权限。
- 若报告共享内存不足，先用 `ipcs -m` 查看。只对确认属于自己、`NATTCH` 为 0 且来自已停止测试库的残段逐个处理，禁止批量清理。
- 用本机 Chrome，Playwright 可用 `chromium.launch({channel: 'chrome'})`。翻译进程需要时用 `node --import <假响应脚本>` 拦截外部访问。

## 业务实测

按改动范围复现下表。用独立端口和空白临时库启动，确认服务及最新构建可用。结束后只停止本次进程、清理本次临时目录，核对 `git status --short`。

| 路径 | 期待的真实结果 |
| --- | --- |
| 报价与成交 | [样例](../src/documents.test.ts)中 100 瓶单价 1 已成交、500 瓶单价 0.9 仅报价，运费 30、折扣 10。报价单 600 瓶合计 570，PI 100 瓶合计 120。取消仅报价，两份均为 600 瓶合计 570。核对保存重开、预览与实际下载。 |
| 旧单和快照 | 有 `companyId` 的订单保留 `template.layout` 快照，早期订单沿用 `documentSettings.layout`。变更公司或模板后重开，核对旧单和原 PDF。 |
| 编辑失败与重试 | 模拟缺项、保存冲突、翻译超时或 PDF 失败。输入和原文保留，重试后核对文件或保存结果，重复点击不产生额外提交。 |
| 展示与分享 | 使用合成客户资料。分享后再改订单，核对分享仍是原始只读内容，内部备注、评级和跟进不可见。 |

下列保护断言和 [冻结基准](../tests/freeze/) 不得改动：[旧报价 PDF](../server/legacy-pdf-freeze.test.ts)、[越南语](../server/vietnamese-freeze.test.ts)、[公司升级](../src/company-upgrade.test.ts)、[免登录](../server/open-access.test.ts)。越南语 `gemini-vi-v3` 的提示词、策略名和固定译文不能修改。新增语言用独立策略，查译文带上语言。

## 交互约束

遵循 [DESIGN.md](../DESIGN.md) 和 `calm-ui` 的 `experience.md`、`b2b-forms.md`、`motion.md`。金额、数量、合计右对齐，使用 `tabular-nums`。高频项直接显示，低频项折叠并显示当前值摘要。编辑时实时重算并保存草稿。

界面用短句白话，避免“接口、请求、同步、副本、修订、字段、校验、JSON”等词。失败时说明如何重试，保留已填内容，不白屏、不暴露原始错误。生成、正式导出和不可逆提交以真实成功为准。可撤回的轻操作若提前更新界面，必须能失败回滚并防止连点乱序。
