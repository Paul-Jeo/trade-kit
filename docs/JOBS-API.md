# PDF 任务 API 契约

日期：2026-10-12。API 与 Worker 共用 PostgreSQL。所有接口要求有效会话及当前工作空间归属。

- `POST /api/pdf` 输入保持 Quote。完成缓存命中：200 PdfResult。新任务或已有未完成任务：202 `{jobId,status:'queued'|'running'}`。
- `GET /api/jobs/:id` → `{jobId,status,attempts,createdAt,updatedAt,result?,error?}`。成功 status 为 succeeded，包含 PdfResult；失败为 failed，包含 error。无归属记录返回 404。
- 前端收到 202 后每秒轮询 GET。成功展示 result；失败展示 error，并提供用户重试。浏览器刷新可继续查询同一 jobId。
- 同一缓存键只创建一个任务。缓存键包含工作空间、报价 ID、修订、完整内容及图片、模板、语言、渲染器代码、样式、字体文件及配置、Python/渲染依赖版本。

## Worker 与重试

执行 `npm run dev` 同时启动本机 Vite 和独立 PDF Worker。开发数据库先运行 `npm run db:start`。也可执行 `npm run worker` 单独启动 Worker；其他进程启动 API 时应另启 Worker。环境变量通过进程环境或项目 `.env` 读取。

Worker 每次处理一个任务。多个 Worker 使用事务 `FOR UPDATE SKIP LOCKED` 抢占不同任务。任务租约默认 90 秒，Worker 每 5 秒续约；租约过期后可重新领取。每个重试周期最多 3 次尝试，包括崩溃恢复的领取。累计 attempts 不清零。

生成失败后 status 为 failed，不自动循环重试。用户再次 POST 相同报价，可在次数未达 3 时重排该任务。达到 3 次后返回 409，用户可在修复环境后显式重试，不必修改业务报价。失败任务不会覆盖历史文件。

Worker 领取时核对渲染器指纹。指纹已变则任务失败，用户重新 POST 后以新指纹创建新任务。渲染前后也核对指纹。旧 Worker 失去租约后不能登记文件或更新完成状态。任务完成与导出文件登记在同一个事务提交。

`QUOTE_JOB_LEASE_SECONDS` 默认 90（测试可缩至 3）；`QUOTE_JOB_HEARTBEAT_MS` 默认 5000，实际间隔不超过租约的三分之一；`QUOTE_JOB_POLL_MS` 默认 500。`QUOTE_RENDERER_DEPENDENCY_ID` 可额外标记运行环境变更。`QUOTE_PYTHON`、`QUOTE_FONT_*`、`QUOTE_PDF_ROOT` 与数据库变量沿用现有设置。

## 边界

这是一套本机中文 PDF 队列。当前没有翻译任务、生产监控平台或云部署。磁盘中断残片不作为成功文件；只有已完成数据库记录可进入历史。正常退出会终止渲染子进程；强制终止时租约负责恢复。备份包含任务和导出，恢复后过期的 running 任务可由 Worker 重新领取。


## 显式重试

`POST /api/jobs/:id/retry`，JSON `{}`。失败任务开始新的重试周期，cycleAttempts 清零，累计 attempts 与事件记录保留。当前 queued/running 返回同一任务，不重复排队。已成功任务返回 200 原 PdfResult；其他返回 202 `{jobId,status}`。

重试校验会话、工作空间及来源，每位成员每分钟最多 10 次。渲染指纹变化时建立新的幂等任务，并返回新 jobId；原失败任务保留。环境修复后可以使用原报价修订重试，不改报价内容、不覆盖已成功文件。状态查询增加 cycleAttempts。

## 正式 API 启动入口

执行 `npm run build` 后，`npm start` 同时启动 Fastify API、dist 静态站点与独立 Worker。分别部署时使用 `npm run api` 和 `npm run worker`。开发模式继续使用 `npm run dev`。

API 默认监听 `127.0.0.1:3000`；PORT 设置端口，QUOTE_API_HOST 显式设置生产监听地址。API 只提供 dist 静态文件，不映射 output、.env 或数据库目录。Fastify 与 Vite 共用相同 middleware 工厂；认证、保存、任务和文件检查不复制。未注册 API 返回 JSON 404。

进程日志只输出监听地址及 Worker 错误，不打印请求密码、cookie 或报价正文。HTTPS 部署应启用 QUOTE_SECURE_COOKIE=1。生产部署还需运维配置与独立验收，启动入口不代表已上线。

失去租约的 Worker 不能写入失败状态；过期 running 保留给下一 Worker 自动领取。
