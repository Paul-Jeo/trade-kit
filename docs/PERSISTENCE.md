# 本机 PostgreSQL 持久化

当前批次保存工作区快照、不可变报价修订、图片原字节和 PDF 历史。接口见 [PERSISTENCE-API.md](PERSISTENCE-API.md)。第一批不接翻译 API。第二批增加本机会话、角色检查与模板版本约束，见 [TEAM-API.md](TEAM-API.md)。生产 Worker 尚未实现。

## 启动

1. 安装 PostgreSQL 17。macOS 可执行 `brew install postgresql@17`。
2. 执行 `npm run db:start`。
3. 执行 `npm run dev`。

脚本只启动项目 `.local/postgres`，监听 `127.0.0.1:55432`。脚本不启动 Homebrew 默认集群。默认数据库为 `trade_kit`；默认工作空间为 `local`。用 `DATABASE_URL` 与 `QUOTE_WORKSPACE_ID` 配置其他数据库和工作空间。用 `QUOTE_PG_BIN` 指定 PostgreSQL 二进制目录。

默认集群使用本机 trust 认证。API 和数据库仅适用于本机试用，不应开放公网。数据库不可用时 API 返回 503，不回退到 JSON 或 localStorage。

首次读取返回空数据。前端应让用户明确导入浏览器草稿或创建新工作区。导入保留现有 Data、报价 ID、图片、模板快照和修订。服务端不读取浏览器数据，也不注入示例。

## 数据与文件

`server/migrations.sql` 使用幂等 DDL，并用数据库事务锁串行迁移。工作区保存、报价修订与图片写入同一事务。工作区冲突回滚整个事务。删除当前报价不删除历史修订和导出。

报价内容哈希排除 updated 与 previewRevision。相同 quoteId/revision 的业务内容变更会返回 409。前端应在修改内容时增加 quote.revision。第二批已对发布模板 `(id,version)` 实施内容不可变约束。报价修订保留完整模板快照。

PDF 完成后，服务端在同一事务中登记导出及全部文件字节。PDF 缓存键含报价、模板、渲染器代码、样式文件和图片内容。重启后可复用完成记录。磁盘文件缺失时从数据库恢复原始字节。第三批已改为独立 Worker 与持久租约队列。渲染中断后可重新领取；已完成历史不会覆盖。详见 JOBS-API.md。

旧磁盘文件沿用原 URL。旧清单没有 quoteId 时，系统不能核实归属，所以不加入报价历史。数据库仅为新生成的文件建立索引。

## 备份与恢复

数据库包含工作区、修订、原图、PDF、页面图和清单。第四批增加版本化标准预览图，详见 ASSETS-API.md。新导出的恢复不依赖 output 目录。旧导出仍须单独备份 `output/pdf/generated`。

1. 执行 `sh server/scripts/db.sh backup /absolute/path/trade-kit.dump`。
2. 执行 `sh server/scripts/db.sh restore /absolute/path/trade-kit.dump trade_kit_restore_check`。
3. 设置 `DATABASE_URL=postgresql://localhost:55432/trade_kit_restore_check`，启动服务并核对草稿及历史下载。

恢复脚本只创建新的 `trade_kit_restore_*` 数据库。目标已存在时脚本停止，不覆盖数据。恢复后切换连接地址由操作者决定。脚本不删除原库。

## 验证

`npm test` 包含真实 PostgreSQL 集成测试。测试创建临时 PostgreSQL 集群与随机名称的独立数据库，并在结束后清理。测试无需连接业务数据库；本机应已安装 PostgreSQL。

测试覆盖空库、草稿结构、图片格式、迁移重复执行、并发冲突、事务回滚、不可变修订、新连接读取、PDF 缓存、旧文件保留、磁盘删除后恢复及 pg_dump/pg_restore。测试还会重启临时 PostgreSQL 进程，核对草稿与历史 PDF 字节。


## 本批实现者检查记录

2026-10-12：`npm test` 16 项通过，含真实 PostgreSQL 临时集群集成测试。`npm run build` 与 `git diff --check` 通过。

数据库进程重启后，工作区回读与历史 PDF 原字节一致。pg_dump/pg_restore 恢复到新数据库后，状态、历史列表与文件字节一致。并发两个保存请求只允许一个成功；同修订不同内容拒绝后工作区版本不变。

这些是实现者检查，不替代独立验收、浏览器迁移验收或业务验收。测试不改用户草稿和旧 PDF。代码未提交，未部署生产。


## 第二批实现者检查记录

2026-10-12：真实 PostgreSQL 集成测试增加本机会话、角色检查、模板版本与报价级 PATCH，`npm test` 16 项通过。集成测试中的多个 HTTP 与数据库断言属于同一个测试，不另计成独立测试数量。

已核对匿名数据与下载拒绝、cookie 属性、登录/注销、过期会话、密码非明文保存、登录限流、成员设置越权、发布模板拒绝改写、版本升级、模板停用、旧快照保留、两份报价 PATCH 并发成功及同报价旧修订冲突。备份恢复包含身份与版本表。

共享前端接入过程中构建曾出现 Accounts 导出和文件大小写冲突。该次构建失败不归为服务端测试通过，最终整库构建应在前端冻结后重新执行。


## 第三批实现者检查记录

2026-10-12：服务端增加持久 PDF 队列、独立 Worker 和 Fastify 启动入口。检查包含强制终止 Worker、租约自动恢复、多 Worker、失租失败写入拒绝、人工重试周期、累计尝试与失败记录保留，以及真实 Fastify 登录、静态 SPA、API 404 与生成下载链路。

默认开发库的只读核对发现 `Foreign Admin`，创建时间 2026-10-12 20:25:28（Asia/Taipei），工作区 revision 1、1 份报价。该账号不是本批 `test-admin` 或 `test-member`。本批没有删除或修改该默认库账号及报价；身份来源由主审继续核对。


最终冻结前检查：2026-10-12，`npm test` 37 项全部通过；脚本覆盖 `src/*.test.ts` 与 `server/*.test.ts`。`npm run build` 包含前端与服务端 TypeScript 检查，构建通过；`git diff --check` 通过。首次 setup 的非法 Host 与跨站 Origin 均拒绝，空成员库保持未配置。

测试使用临时集群、随机端口和独立账号。主端口 5173 未由本批停止或重启。主审已说明默认库误写账号已作可逆隔离；本批不再改动默认库。后端冻结待综合主审，不能据此宣称用户草稿已迁移、业务已验收或生产已部署。


## 第四批实现者检查记录

2026-10-12：本批新增 Sharp 图片标准化及资产 API。原图 bytea 和 Data 原 data URL 保留，预览图独立存入 asset_previews。规范、原图/预览尺寸及字节 SHA-256、版本见 ASSETS-API.md。本批未修改 PDF 渲染器或既有 PDF 字节。

真实隔离检查覆盖 EXIF 旋转及镜像后的像素、PNG/WebP 透明度、等比缩放、不放大小图、10 MiB 边界、像素上限、损坏/动画/类型不匹配拒绝、旧资产补建预览、损坏旧原图取回、空间归属、数据库进程重启及 pg_dump/pg_restore 后两种字节一致。

同时接入 select/options 与 commonTerms 服务端结构及角色校验。无效选择可留在草稿，但生成 PDF 返回 400。成员不能改写常用条款；库内修改不影响报价 terms 快照。发布模板无效选项定义不能绕过服务端检查。

PDF 用户输入失败统一为 400；基础设施失败为不含路径的 503，诊断日志仅记录错误类型、代码和系统调用。旧无归属 PDF 仅限 QUOTE_LEGACY_WORKSPACE_ID（默认 local）管理员，实际两个工作空间 API 进程已核对 local 可读、外空间 403，原文件字节不变。

本批测试使用临时集群、随机端口及独立测试账号；默认库和主端口没有测试写入或重启。上述检查属于新批次，不能沿用上一批冻结作为本批验收。前端和独立 QA 的综合验收由主审另行确认。

第四批冻结前最后检查：`npm test` 56 项全部通过；`npm run build` 与 `git diff --check` 通过。测试包含前端新增选项、条款及标准预览单元测试，服务端图片/权限/错误码真实 HTTP 检查和此前完整持久化/Worker 回归。后端本批冻结，等待主审及独立验收；不代表已迁移真实草稿或用户业务验收。
