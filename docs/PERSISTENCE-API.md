# 持久化 API 契约

日期：2026-10-12。当前接口用于本机单工作空间。账号与权限契约见 [TEAM-API.md](TEAM-API.md)。工作空间由服务端 `QUOTE_WORKSPACE_ID` 固定，客户端不能指定。

## 工作区

- `GET /api/state` → `{revision:number,data:Data|null}`。空数据库返回 `{revision:0,data:null}`。服务端不写入种子。
- `PUT /api/state`，JSON `{baseRevision:number,data:Data}` → `{revision,data}`。客户端应使用最近读取的工作区 revision。成功后工作区 revision 加一。
- 修订冲突返回 `409 {error,revision}`。服务端不覆盖任何内容。客户端保留本页草稿并重新读取后决定合并。
- `Data` 保持 `src/domain.ts` 现有形状。允许未填完草稿；结构、类型、列表长度、ID 唯一性、图片格式和请求大小仍须有效。工作区请求上限 80 MiB。
- 图片仍以 data URL 返回，避免旧前端、旧草稿与 PDF 请求发生兼容变化。数据库同时保存去重后的原图字节。PNG、JPEG、WebP 单张上限 10 MiB。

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
