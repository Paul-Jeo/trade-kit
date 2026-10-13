# 持久化 API 契约

日期：2026-10-12。当前接口用于本机单工作空间。账号与权限契约见 [TEAM-API.md](TEAM-API.md)。工作空间由服务端 `QUOTE_WORKSPACE_ID` 固定，客户端不能指定。

2026-10-13 本地收尾更新：报价当前修订改为独立指针，接口结构不变；越南语导出及用量接口另见 [Gemini](GEMINI-TRANSLATION.md) 和 [用量上限](TRANSLATION-BUDGET.md)。

## 工作区

- `GET /api/state` → `{revision:number,data:Data|null}`。空数据库返回 `{revision:0,data:null}`。服务端不写入种子。
- `PUT /api/state`，JSON `{baseRevision:number,data:Data}` → `{revision,data}`。客户端应使用最近读取的工作区 revision。成功后工作区 revision 加一。
- 修订冲突返回 `409 {error,revision}`。服务端不覆盖任何内容。客户端保留本页草稿并重新读取后决定合并。
- `Data` 保持 `src/domain.ts` 现有形状。允许未填完草稿；结构、类型、列表长度、ID 唯一性、图片格式和请求大小仍须有效。工作区请求上限 80 MiB。
- 图片仍以 data URL 返回，避免旧前端、旧草稿与 PDF 请求发生兼容变化。数据库同时保存去重后的原图字节。PNG、JPEG、WebP 单张上限 10 MiB。

## 单份报价保存与兼容

- `GET /api/quotes/:id` 返回 `{quote,workspaceRevision}`，只读取该报价的当前修订。
- `PATCH /api/quotes/:id` 接收 `{baseRevision,quote}`。校验报价后锁定工作空间修订，检查本单修订，并在同一事务中保存历史、当前指针及工作空间新修订。不同报价不会用整份旧工作空间相互覆盖；同一报价冲突仍返回409。
- `quote_revisions` 保存不可变业务内容；`quote_heads` 指定当前修订，并单独保存 `updated`、`previewRevision`。仅修改这两个字段时，不改变历史内容或业务修订。
- `workspace_state.data` 保留全量保存时的工作空间快照和报价顺序，单份PATCH不重写其中全部报价及图片。`GET /api/state` 在同一个数据库快照中按当前指针组装完整Data。不要直接将该表原始JSON当作最新业务导出。
- 全量PUT仍校验工作空间修订，更新全部当前指针，并删除已移除报价的指针；历史修订和PDF保留。
- 迁移从已有工作空间快照及历史修订回填指针；已有指针不被旧快照覆盖。备份须包含全部数据库表，不能仅备份 `workspace_state`。

代码回退不等于数据库回退。启用当前指针后，旧版程序不能直接读取最新PATCH结果。回退应停止全部应用进程，并恢复与代码版本匹配的数据库备份；若需要保留升级后的新增数据，应先由维护者迁移当前API快照。不可只切换旧标签后继续写入。当前测试只在隔离库验证升级与恢复，不自动对业务库执行回退。

## PDF 与修订

- `POST /api/pdf` 保持 Quote 输入。缓存命中返回 200 PdfResult；未完成返回 202 任务记录，见 [JOBS-API.md](JOBS-API.md)。导出业务校验与旧接口一致。
- `GET /api/quotes/:id/exports` → `{exports:PdfResult[]}`，按 createdAt 倒序。新增字段：`createdAt`、`quoteId`、`workspaceId`、`contentHash`、`templateVersion`。旧字段继续返回。
- `GET /api/quotes/:id/revisions` → `{revisions:[{revision,contentHash,createdAt}]}`。
- 同 quoteId/revision 内容不一致返回 409；修改内容应增加 quote.revision。仅 updated、previewRevision 变化不视为内容变更。
- PDF 缓存键包含工作空间、quoteId、报价修订、内容、模板、语言 zh、渲染器代码与样式哈希。图片字节包含在内容哈希中。同一缓存键复用原文件。
- 原下载地址与文件名保持兼容。历史 PDF 不覆盖、不删除。新导出完成后，PDF、页面图、清单存入 PostgreSQL；磁盘文件缺失时按数据库原字节恢复。
- 旧文件缺少 quoteId 的清单仍可按原 URL 下载，不能猜测报价归属，因此不会混入指定报价历史。

## 错误与边界

格式错误 400；跨站写入 403；冲突 409；超限 413；类型错误 415；限流 429；数据库不可用 503。所有错误返回 `{error:string}`。

PUT 与 POST 限制同源浏览器请求。`QUOTE_PDF_ROOT` 可指定 PDF 磁盘目录，默认 `output/pdf/generated`。所有数据与下载接口均要求会话，API 只宜绑定 127.0.0.1。备份恢复使用服务端命令，不开放无认证恢复接口。

无 workspaceId 的旧 PDF 仅允许 QUOTE_LEGACY_WORKSPACE_ID（默认 local）的管理员读取。其他空间管理员同样拒绝；不改旧文件或清单。
