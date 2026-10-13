# 草稿保存与历史 PDF 前端

2026-10-12。第一批前端已实现。浏览器内部核验使用隔离上下文和模拟接口，未读写用户原草稿；真实数据库和真实 PDF 的整体验收由主审另行记录。

## 已实现

- 首次读取 `GET /api/state`。读取前不写入种子。空库显示导入本浏览器草稿或使用示例两个入口。
- 原 `trade-kit-flow-prototype-v1` 只读，不删除。导入完整复制报价、模板、图片和未完成字段。不同原 ID 的同内容报价仍分别保留。同 ID 不同内容新增独立副本。再次导入同一冲突来源使用稳定迁移 ID，不新增副本。
- 旧草稿与已有服务端内容合并时，公司默认资料保留服务端版本。本单资料仍随各报价保存。弹窗提前说明规则。
- 保存状态以服务端结果为准。防抖 350 ms；同一实例串行保存。保存过程中继续输入时，后续请求使用新服务端修订，旧响应不能替换新输入。
- 每次编辑先写 `trade-kit-pending-v1`。网络失败保留副本；刷新后，相同修订恢复待保存状态，服务端修订更新时恢复本页副本并暂停保存。浏览器无法写副本时提示下载备份。
- 409 暂停写入。用户可下载本页备份、保留不同内容为独立副本，或使用已保存内容。使用已保存内容前，原本页内容另存浏览器恢复备份，不静默覆盖。
- 进入当前 PDF 预览前等待保存。直接打开预览地址同样等待保存。保存失败或冲突时不发生成请求。
- 报价记录提供独立历史页。历史列表查询服务端，查看、下载指定文件，刷新后仍可查找。历史页不会发 PDF 生成请求。

## 核验

- `node --experimental-strip-types --test src/persistence.test.ts src/pdf-client.test.ts`：11 项通过。其中保存迁移测试 9 项，原 PDF 请求测试 2 项。
- `npm run build`：第一批通过。
- `node src/persistence-browser-check.mjs`：通过。启动隔离端口 5199 后运行，模拟空库、重复导入、保存失败、409、独立副本恢复和历史刷新。结束状态 3 份测试报价；历史查看与失败预览均未生成 PDF。
- 截图：`src/test-artifacts/persistence-empty.png`、`persistence-import.png`、`persistence-failed.png`、`persistence-conflict.png`、`pdf-history.png`。冲突页已目检，符合原工作台风格。

## 主审修正

- 原生 fetch 在类成员调用时出现 Illegal invocation，已使用闭包调用原函数。
- 不同稳定 ID 的同内容草稿不能按内容去重，已修正并新增回归测试。

## 当前边界

- 数据库重启、真实图片字节、真实 PDF 文件不可变性及下载哈希仍需整体验收。本前端模拟检查不代替这些结果。
- 第二批账号与模板功能开发中。接口以对应契约为准。

## 后续接入与最终核验

- 已有报价编辑使用 PATCH /api/quotes/:id，baseRevision 为最近确认的报价修订。新建、整体迁移和模板设置仍使用 PUT state。
- PATCH 成功后重新 GET state。未修改的其他报价使用服务器新值；本页后续输入保留。若另一份本地待保存报价同时被修改，暂停并要求恢复。不会只推进工作区版本后提交旧列表。
- 显式恢复对已删除的历史报价同样分配稳定副本 ID。模板冲突同时重映射对应报价快照，保持原内容和样式。重复恢复不会无限新增。
- 损坏的嵌套产品/字段 JSON 不能进入导入确认。未完成业务字段仍允许；原 JSON 可下载。
- 真实隔离数据库检查通过删除历史身份恢复、模板冲突迁移、两编辑器保存不同报价、同单旧修订 409。详见 src/test-artifacts/real-check.json。
- 当前前端与原业务测试合计 32 项通过；包含 domain、persistence、templates、pdf-client。完整构建通过。新增测试未改 package.json，单独运行命令：`node --experimental-strip-types --test src/domain.test.ts src/persistence.test.ts src/templates.test.ts src/pdf-client.test.ts`。

## PDF 持久队列界面

202 返回任务，不作为 PDF 成功。前端每秒查询进度，明确显示排队与生成；只在 succeeded 后显示和标记预览。刷新再次提交同一快照，由服务端幂等复用任务。改新修订后，旧任务回调不会替换当前画面。

失败停止轮询。点击重试后调用显式 retry 接口；返回新 jobId 时切换查询，200 缓存结果直接显示。成功历史文件不会被重新写入。src/pdf-client.test.ts 覆盖 202、共享请求、失败停止、新任务重试和直接缓存响应。

src/pdf-queue-browser-check.mjs 在隔离浏览器模拟排队、刷新、改新修订、旧任务晚到、失败及重试。结果 ok=true，3 次幂等入口请求、1 次显式重试，当前修订及 previewRevision 均为 2。截图 pdf-queued.png、pdf-running.png、pdf-job-failed.png、pdf-job-retried.png。这是前端状态核验，Worker 重启与文件字节由队列后端验收负责。
