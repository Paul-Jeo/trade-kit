# 中文报价系统本地运行与容器准备

更新：2026-10-13。本文对应持久化、团队、翻译与 PDF 任务接口。公开地址、域名、HTTPS、云资源和部署凭据尚未提供。本文没有执行云部署。

当前已有 `server/api.ts` 的 Fastify 入口，并与 Vite 共用业务 middleware。`npm start` 同时启动正式 API、dist 静态站、PDF Worker 和翻译 Worker。完整生产服务尚未验收。Vite dev 和 Vite preview 仍是开发工具，不作为生产服务。

## 本机启动

本机需要 Node.js 24、PostgreSQL 17、项目依赖，以及包含 `server/pdf/requirements.txt` 依赖的 Python。已有 macOS 默认字体可以供本机渲染读取；读取成功不证明可把字体重新分发到服务器。

在项目根目录执行一次依赖安装：

```sh
npm ci
```

默认本机数据库使用项目 `.local/postgres`，仅监听 `127.0.0.1:55432`。现有 `db:start` 使用本机 trust 认证，不能作为公网数据库配置。PostgreSQL 二进制默认位置是 `/opt/homebrew/opt/postgresql@17/bin`，其他安装位置通过 `QUOTE_PG_BIN` 配置。

准备完成后，一条命令启动数据库、开发 API 和 Worker：

```sh
node --env-file-if-exists=.env ops/local.mjs
```

默认访问 `http://127.0.0.1:5173`。`ops/local.mjs` 在数据库地址为默认本机地址时调用 `npm run db:start`，再调用 `npm run dev`。使用显式外部数据库时，脚本跳过本机数据库启动。脚本不安装依赖，也不替换外部数据库。

按 Ctrl+C 停止开发进程，数据库保持运行。如果其他会话不再使用数据库，执行 `npm run db:stop`。

首次进入页面时建立管理员。系统没有默认账号或默认密码。不要通过清空数据库解决登录或迁移冲突。

如需本机测试正式入口，先停止同端口服务，再执行：

```sh
npm run build
npm start
```

正式入口默认监听 `127.0.0.1:3000`。分别运行时使用 `npm run api`、`npm run worker` 和 `npm run translation:worker`。只启动 API 不会消费 PDF 队列或翻译队列。`npm start` 同时启动三者，不要重复启动 Worker。

## 配置责任与边界

| 配置 | 用途与条件 |
| --- | --- |
| `DATABASE_URL` | 业务进程的数据库连接。默认 `postgresql://localhost:55432/trade_kit`，不打印完整连接串。 |
| `QUOTE_DATABASE_URL_FILE` | ops 脚本及容器入口读取连接串文件。容器入口再把值传给业务进程；业务进程本身不直接解释此变量。 |
| `QUOTE_WORKSPACE_ID` | API、Worker 和只读检查应使用同一个值，默认 `local`。 |
| `QUOTE_LEGACY_WORKSPACE_ID` | 没有归属标识的旧 PDF 仅允许此空间管理员读取，默认 `local`；应明确原始归属，不可让多个空间共享访问。 |
| `QUOTE_PG_BIN` | 备份工具的 PostgreSQL 二进制目录。未设置时使用 PATH。`db:start` 有自己的 Homebrew 默认目录。 |
| `QUOTE_PYTHON` | 项目 PDF 渲染 Python。容器固定为 `/opt/quote-python/bin/python3`。 |
| `QUOTE_FONT_ZH`、`QUOTE_FONT_ZH_BOLD` | 已获授权的中文普通、粗体字体文件。 |
| `QUOTE_FONT_LATIN`、`QUOTE_FONT_LATIN_BOLD` | 已获授权的拉丁普通、粗体字体文件。 |
| `QUOTE_PDF_ROOT` | PDF 与页面图缓存目录。API 和 Worker 应共享同一持久卷及路径。 |
| `QUOTE_RENDERER_DEPENDENCY_ID` | 部署环境变更标记。API 与 Worker 应一致。 |
| `PORT`、`QUOTE_API_HOST` | 正式 API 监听。容器内部为 `0.0.0.0:3000`，主机发布仍限制为回环地址。 |
| `QUOTE_SECURE_COOKIE` | 本机 HTTP 为 `0`；HTTPS 代理与浏览器认证验收后设为 `1`。 |
| `GEMINI_API_KEY` | 非空时优先于配置文件。密钥始终由平台运维管理，网页不能读取或修改。容器环境变量可见于 Docker 元数据，宜使用受限共享配置或 secret 文件。 |
| `GEMINI_API_KEY_FILE` | 仅容器入口读取。适用于操作者自定义的只读 secret 挂载；文件非空时注入 `GEMINI_API_KEY`。 |
| `QUOTE_GEMINI_CONFIG` | 本机默认 `server/private/gemini-config.json`。镜像携带仓库配置时，容器入口将该变量设为 `/app/server/private/gemini-config.json`；旧 Compose 配置卷保留但不作为默认密钥来源。 |
| `QUOTE_GEMINI_DAILY_LIMIT`、`QUOTE_GEMINI_MONTHLY_LIMIT` | 工作空间每天/月外发批次数上限，默认 unlimited，不设系统上限。UTC 自然日/月；0 停止外发。空字符串、负数及非数字不能静默替换为默认值。 |
| `QUOTE_OPS_BACKLOG_SECONDS` | 只读队列检查的积压阈值，默认 300 秒，不是性能承诺。 |

连接串、密码、会话及备份不能写入源码或镜像。本机 `.env` 和容器 secret 文件由操作者单独管理。修改变量后应同时重启 API、PDF Worker 和翻译 Worker。

## 只读运行检查

```sh
node --env-file-if-exists=.env ops/check.mjs
node --env-file-if-exists=.env ops/check.mjs --db-only
node --env-file-if-exists=.env ops/check.mjs --http-only --url http://127.0.0.1:3000
```

检查器使用 `HEAD /` 检查前端 HTTP 可达，不发送 cookie、登录请求或报价正文。当前 `/api/session` 路径会调用自动迁移，因此检查器不把该接口当作无副作用探针。

数据库检查直接创建 `pg.Client`，使用 `BEGIN READ ONLY` 与 5 秒语句超时。检查器不导入会迁移的 Store，不创建表、不领取任务、不重试、不读取或输出客户字段、任务原文、失败详情及密码。

数据库结果包括只读事务状态、服务器版本和基础表是否存在。检查器分别汇总当前工作空间的 PDF 队列和翻译队列：queued、running、failed、succeeded、过期租约、超阈值排队数和最老排队秒数。翻译告警使用 `TRANSLATION_` 前缀。

`translationBudget` 直接读取持久额度表，不调用会创建额度记录的应用接口。已跨 UTC 日/月的历史计数在输出中按 0 展示，原记录不变。达到上限或上限为 0 时输出 `TRANSLATION_BUDGET_BLOCKED`。`localizations.usage` 汇总只代表已记录请求和 token；失败或结果不确定的请求可能仅出现在额度计数中。两者不能相互替代，也不代表 Google 账单。

`storage` 汇总当前工作空间的原图、预览和 PDF 文件字节。`stored_payload_bytes` 汇总翻译任务的报价快照、译文和用量字段存储大小。以上指标不包含索引、数据库空闲空间、其他工作空间或磁盘 PDF 缓存，不代表整盘容量。

| 退出码 | 含义 |
| --- | --- |
| `0` | 所选检查通过，未发现汇总告警。 |
| `1` | HTTP 或数据库不可用，或基础 schema 未初始化。 |
| `2` | 有失败任务、排队积压或过期租约。历史失败任务也会计入，不应直接视为当前服务不可用。 |
| `3` | 参数或阈值配置无效。 |

HTTP 可达不证明已登录 API 正常。空队列不证明空闲 Worker 存活。首次空库未初始化时，检查器报告失败并停止，不替应用初始化。Worker 与 API 的启动、退出日志，以及一份虚构报价的完整生成测试，仍需单独核对。

## 安全备份与恢复演练

警告：备份包含客户资料、成员密码哈希、会话、原图及 PDF 字节。操作者应使用私有目录，并按公司的要求加密保存。恢复只接受可信来源的归档；PostgreSQL 归档可以包含可执行的数据库定义。[PostgreSQL 恢复文档](https://www.postgresql.org/docs/17/app-pgrestore.html)

备份命令使用 custom 格式，适合由 `pg_restore` 还原。数据库备份使用一致性快照；旧磁盘文件另行复制不属于同一数据库快照。[PostgreSQL 备份文档](https://www.postgresql.org/docs/17/app-pgdump.html)

1. 在源码目录以外准备私有的备份父目录。
2. 如果需要备份旧磁盘导出，先暂停制单写入和 Worker，避免旧文件复制期间变化。
3. 指定一个不存在的目录，执行备份：

```sh
node --env-file-if-exists=.env ops/backup.mjs backup \
  --out /absolute/private/backups/new-unique-backup \
  --legacy-root output/pdf/generated
```

备份脚本通过独占创建新目录来拒绝覆盖。备份包含所配置数据库的全部数据，不限于只读检查选择的工作空间。输出包括 `database.dump`、SHA-256 清单、可选的 `legacy-pdf` 副本和完成标记。失败时保留未完成目录；缺少完成标记的备份不能恢复。不指定 `--legacy-root` 时，旧未索引 PDF 不包含在备份中。

4. 使用有建库权限的维护连接，恢复到新库：

```sh
node --env-file-if-exists=.env ops/backup.mjs restore \
  --from /absolute/private/backups/new-unique-backup \
  --database trade_kit_restore_unique_check
```

恢复脚本先核对完成标记、custom 格式、SHA-256 和归档目录，再检查目标库不存在。`createdb` 也会拒绝并发创建的同名库。脚本没有 `--clean`、DROP 或替换源库操作。实际恢复使用单个事务并在错误时停止。失败可能留下新建的空库，操作者应检查；脚本不会自动删除。

备份省略原角色所有权与 ACL。默认恢复后的对象属于维护连接用户。如需恢复为既有应用角色，设置 `QUOTE_RESTORE_ROLE=trade_kit`；维护用户应有建库和切换到该角色的权限。容器应用角色没有建库权限，不能拿应用连接直接做恢复。

5. 保留源库及原服务配置，给新库配置单独的运行端口、`DATABASE_URL` 和空的 `QUOTE_PDF_ROOT`。
6. 如果存在旧磁盘导出，把 `legacy-pdf` 复制到新服务的空 PDF 目录。不要覆盖源服务目录。
7. 先不启动任何 Worker，核对草稿、方案字段、图片、成员角色、模板版本、历史修订和历史下载。
8. 核对 `localizations` 的译文、人工修改、版本、状态、租约和用量，以及 `translation_budgets` 的日期和计数。数据库归档包含这两张表，但不包含 Gemini 密钥配置卷。
9. 核对 `quote_heads` 与所指的 `quote_revisions` 一致。使用新库的 `Store.state()` 或状态 API 验证当前修订；`workspace_state.data` 可保留旧报价快照，不能仅用该 JSON 判断最新版本。同时核对 `quote_heads.metadata` 中的 `updated` 和 `previewRevision`；修订历史可保留旧元数据。重新迁移后，已有指针和已更新元数据不应回退。
10. 比较源库与新库的记录数量，并对代表性历史 PDF 比较下载字节 SHA-256。仅数量相同不能证明内容相同。
11. 在隔离新库中启动 PDF Worker 和翻译 Worker。禁止真实 Gemini 外发。核对 PDF 任务恢复，以及翻译过期 running 转 failed 后保留已有译文；翻译任务不能因重启静默重发。
12. 记录检查结果后，再由操作者决定是否切换应用连接。脚本不会自动切换，不会删除源库。

新库恢复会复制会话。隔离演练地址不应向真实用户开放。本任务已在动态端口的独立临时集群中，用合成数据完成 ops 脚本备份和新库恢复。当前业务库没有执行备份或恢复；合成演练不能替代真实业务的恢复验收。

## 容器准备

`Dockerfile` 构建 dist，运行镜像安装 Node.js 24、Python 虚拟环境、PostgreSQL 17 客户端和现有 PDF 依赖。客户端通过 PostgreSQL 官方 Debian 仓库安装，避免默认客户端低于服务器版本。[PostgreSQL Debian 安装文档](https://www.postgresql.org/download/linux/debian/)

API 运行 `server/api.ts`，PDF Worker 运行 `server/worker.ts`，翻译 Worker 运行 `server/translation-worker.ts`。镜像不包含 macOS 系统字体、业务数据库、PDF、`.env` 或 secret。

运行镜像复制完整 `src`，保留共享报价校验的相邻模块导入。API 只公开 dist，源码不映射为静态下载。新增运行时依赖后，仍应重新核对依赖安装与导入闭包，并实际构建容器。

`compose.yaml` 声明 API、PDF Worker、翻译 Worker、PostgreSQL，以及数据库、PDF 和 Gemini 配置持久卷。API 只发布到主机 `127.0.0.1:3000`；数据库和 Worker 不发布主机端口。API 与 PDF Worker 共用镜像、字体路径、渲染环境标记和 PDF 卷。翻译 Worker 使用独立命令，不发布主机端口。512 MiB/1 GiB 限额是初始演练配置，未经容量测试。

PostgreSQL 管理员密码与应用密码分别提供。空卷初始化时，`ops/init-app-role.sql` 创建 `trade_kit` 应用角色；该角色不是 superuser，不能创建数据库或角色。已存在的数据卷不会重新执行初始化脚本，也不会因修改 secret 自动轮换密码。

Docker Compose 通过 secret 文件挂载传递连接串；操作者应把文件放在源码目录外，并限制主机读取权限。[Docker Compose secret 文档](https://docs.docker.com/compose/how-tos/use-secrets/)

操作者应准备下列外部文件：

| 文件 | 内容 |
| --- | --- |
| `$QUOTE_SECRETS_DIR/database-admin-password` | PostgreSQL 独立管理员密码。 |
| `$QUOTE_SECRETS_DIR/database-password` | 应用角色 `trade_kit` 的独立密码。 |
| `$QUOTE_SECRETS_DIR/database-url` | `postgresql://trade_kit:<URL 编码的应用密码>@postgres:5432/trade_kit`。应与应用密码一致。 |
| `$QUOTE_FONT_DIR/zh.ttf`、`zh-bold.ttf` | 已授权部署及 PDF 嵌入的中文普通、粗体字体。 |
| `$QUOTE_FONT_DIR/latin.ttf`、`latin-bold.ttf` | 已授权部署及 PDF 嵌入的拉丁普通、粗体字体。 |

文件名是挂载约定，不能把未获授权的系统字体改名后打包。容器入口会拒绝缺失的 secret 或字体，不回退到本机 trust 数据库。API 与 Worker 的字体路径应完全一致。

先设置真实外部目录，再做静态检查：

```sh
export QUOTE_SECRETS_DIR=/absolute/private/secrets
export QUOTE_FONT_DIR=/absolute/licensed/fonts
docker compose config --quiet
```

字体授权、文件读取和字形检查完成后，操作者可在本机执行容器演练：

```sh
docker compose build
docker compose up -d
docker compose ps
docker compose exec api node ops/check.mjs --url http://127.0.0.1:3000
docker compose exec worker /opt/quote-python/bin/python3 ops/font-check.py --require-env
```

当前首次管理员接口仅允许服务端回环访问。容器中的空库不能通过主机浏览器直接完成首次配置。操作者可在外部私有目录准备 `first-admin.json`，内容使用自己选择的 `{name,password}`，密码至少 10 字。以下命令从 stdin 读取文件，在 API 容器内部通过回环调用既有接口，不打印密码或会话：

```sh
docker compose exec -T api node --input-type=module -e '
let input=""; for await (const part of process.stdin) input+=part;
const response=await fetch("http://127.0.0.1:3000/api/setup", {
  method:"POST", headers:{"Content-Type":"application/json"}, body:input
});
if (!response.ok) { console.error("首次配置失败，HTTP "+response.status); process.exit(1); }
console.log("管理员已创建，请在浏览器登录。");
' < "$QUOTE_SECRETS_DIR/first-admin.json"
```

该命令仅供首次人工配置，不随容器自动执行。已有管理员时接口拒绝重复创建。首次配置完成后，操作者应删除临时输入文件或移入自己的凭据保管系统。

停止容器时使用 `docker compose down`，保留持久卷。不要使用 `down -v` 清理业务环境。镜像 tag 与 Python 依赖仍为版本范围；正式发布应记录镜像 digest、实际依赖版本、字体哈希和渲染指纹，再复验 PDF 与缓存行为。

## 字体迁移验收

```sh
"${QUOTE_PYTHON:-$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3}" ops/font-check.py
```

检查器只读取字体，验证中文样例和拉丁数字的 glyph 存在，并输出文件哈希。`licenseVerified=false` 与 `sampleOnly=true` 始终保留。样例字形通过不证明任意客户文字完整，也不证明字体授权。

迁移后的环境应重新运行现有 PDF 8 组专项检查，并逐页查看中文、标点、型号、Latin Bold 总额、图片、长字段和条款分页。若字体家族改变，Latin Bold 检查的家族识别可能需补充实际字体证据，不能直接删除断言。越南语及业务双语复核仍是后续缺口。

## 2026-10-12 历史验证记录与外部阻塞

下述内容保留历史时点。2026-10-13 的补测结果见 [本地运维收尾记录](LOCAL-OPS-CLOSEOUT.md)；Colima 已启动，容器进程及共享配置已实测。容器 PDF 字体仍未通过。

已验证：11 项运维安全测试和 1 项实际备份恢复集成测试通过；帮助命令不启动服务；HTTP-only 仅发 HEAD；数据库只读事务成功；备份拒绝覆盖；恢复拒绝非法目标和校验损坏归档；失败工具输出不泄漏测试密码或客户文本。测试没有创建或恢复业务数据库。

本机只读检查通过：PostgreSQL `17.11 (Homebrew)` 可达，事务 `readOnlyTransaction=true`，基础 schema 存在。最后检查的默认 `local` 工作空间尚无工作区状态，队列汇总为 0。脚本没有读取其他空间的业务汇总，没有创建管理员。该结果只对应检查时点，不证明队列后续状态或 Worker 存活。

Compose 使用占位外部目录完成静态 `config --quiet` 检查。缺失外部目录变量时，配置明确失败。Docker 守护进程未运行，因此镜像构建、容器启动、secret 读取权限、持久卷权限、初始角色脚本和容器 PDF 尚未实测。本机字体样例检查通过；未验证系统字体的服务器分发授权。

证据文件位于 `ops/operations-test.log`、`ops/read-only-check.json`、`ops/font-local-check.json`、`ops/font-require-env-check.json` 和 `ops/acceptance.json`。实际备份恢复回执为 `ops/backup-restore-acceptance.json`，测试日志为 `ops/backup-restore-test.log`。`font-require-env-check.json` 的失败是缺少显式挂载字体时的预期拒绝分支，不是字体迁移通过。`acceptance.json` 记录运维文件冻结哈希。后端自己的 pg_dump/pg_restore 测试不计为本任务 ops 脚本实测。

剩余外部输入：用户选择的部署区域、云资源、公开地址、域名、HTTPS 代理、数据库与首次管理员凭据、已授权的服务器字体。容器试运行、真实业务恢复验收、迁移字形、代理与浏览器认证、容量测试通过前，不能宣称生产上线完成。

### ops 脚本实际备份恢复记录

执行命令：

```sh
node --test ops/backup-restore.test.mjs
```

测试由 `ops/backup-restore.test.mjs` 建立全新的临时 PostgreSQL 集群，并通过子进程实际执行 `ops/backup.mjs` 的 backup 和 restore。不是直接调用后端 Store，也没有把后端测试计作本脚本通过。

| 项目 | 实际结果 |
| --- | --- |
| 来源库 | `trade_kit_ops_source_c852f383efbb` |
| 目标库 | `trade_kit_restore_ops_c852f383efbb` |
| 监听端口 | `127.0.0.1:55215`，动态选择 |
| 数据 | 合成工作区快照、2 行 Unicode/二进制探针、完整 schema，以及一份合成旧文件副本 |
| 备份 | exit 0；完成标记存在；归档 SHA-256 匹配；合成旧文件字节一致 |
| 恢复 | exit 0；12 个 public 表；快照相等；2 行探针及字节完全相等 |
| 保护 | 源库未变；重复恢复到已有目标库被拒绝，目标探针未变 |
| 只读告警 | 在恢复库中造合成排队积压；检查使用只读事务，exit 2、QUEUE_BACKLOG |
| 清理 | 临时集群已停止，临时目录及备份已删除；只保留安全回执 |

该测试没有连接默认 `trade_kit/local`，没有创建应用管理员。没有实际验证容器 secret、字体、角色初始化或浏览器历史下载；这些项目仍需对应验收。


## Gemini 配置与只读根目录

容器根目录保持只读。`gemini_config` 持久卷挂载到 `/app/config`。镜像内目录属于 `node`，权限为 `0700`；管理员配置文件权限为 `0600`。入口设置 `umask 077`。API 写入的密钥文件由翻译 Worker 读取；两者重启后继续使用该文件。已有卷的权限不会随重建镜像自动修复，应先检查已有卷。

默认 `GEMINI_API_KEY` 为空，容器读取镜像内的仓库配置文件，方式见 [平台密钥配置](PLATFORM-TRANSLATION.md)。网页不提供密钥读写入口。操作者可以用下列覆盖文件传入只读 secret；密钥内容应保存在源码目录外，不能写入 YAML。

```yaml
services:
  api:
    secrets:
      - database_url
      - gemini_api_key
    environment:
      GEMINI_API_KEY_FILE: /run/secrets/gemini_api_key
  translation-worker:
    secrets:
      - database_url
      - gemini_api_key
    environment:
      GEMINI_API_KEY_FILE: /run/secrets/gemini_api_key
secrets:
  gemini_api_key:
    file: ${QUOTE_SECRETS_DIR}/gemini-api-key
```

`GEMINI_API_KEY_FILE` 仅由容器入口解释。本机业务进程不直接读取该变量。操作者应检查容器内 `node` 用户能否读取文件。配置可用 `docker compose config --quiet` 检查；完整配置输出和 `docker inspect` 可能显示环境密钥，不应写入公开日志。

数据库备份不包含 Gemini 文件、环境变量或 secret。操作者应单独保存密钥配置或重建所需凭据，限制读取权限并加密归档。恢复演练宜把外发上限设为 0，并使用内部网络；不应从业务配置自动接入真实 Gemini。

## 手动运维与调度示例

本轮没有安装或启用定时任务。操作者确认备份位置和凭据后，可手动执行下列命令。备份目录应不存在，且应位于源码目录外。

```sh
node --env-file-if-exists=.env ops/check.mjs --db-only
node --env-file-if-exists=.env ops/backup.mjs backup \
  --out /absolute/private/backups/trade-kit-UNIQUE-TIMESTAMP
```

如需后续调度，操作者可把以上命令写入自己的调度脚本。脚本应使用明确的工作目录、独立凭据文件和新备份目录；检查退出码 2 表示汇总告警，不能当成备份失败。调度启用、保留期、加密和恢复切换均延期。


## 提交前 EOF 空白同步（2026-10-13）

最终镜像 ID 为 `sha256:1c22599c8ebbed5b56a60dc979c3816f458fd8dc84592269cbe390d3dcb92a15`。主审删除 `server/quote-validation.ts` 的一个 EOF 空行后，第 2 组仅增量重建镜像并核对源码，没有重跑功能或容器演练。最终运行源码的 119 个文件与工作区逐文件哈希一致。

实际运维演练使用镜像 `sha256:d26acf55bda138bc7de08b574f7f0284bb7d8cb1ec4d72eb3747afdd029a3230`。该镜像与最终镜像的运行源码唯一差异为上述文件的 EOF 空白；其余 118 个文件哈希不变。最终重建回执为 `ops/_checks/final-image-rebuild.json`，原演练回执仍为 `ops/_checks/container-rehearsal.json`。源码清单和两轮证据的对应关系见 `docs/LOCAL-OPS-CLOSEOUT.md`。中文字体检查失败，完整容器 PDF 未验收的结论保持不变。
