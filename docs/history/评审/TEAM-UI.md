# 第二批前端接入记录

2026-10-12。前端内部核验已完成，等待主审。用户业务验收未完成。

账号界面已按 `TEAM-API.md` 接入首次管理员设置、登录、退出和成员新增。没有默认账号或预填密码。管理员维护模板/默认资料/成员；成员页面只提供报价入口，管理路由返回报价列表，服务端继续校验权限。

模板按 `TEMPLATE-RENDERER.md` 接入 `layout`、`layoutOptions`、模块顺序。旧模板缺少 layout 时不根据 ID 或名称推断。新增 standard 种子明确声明 layout=standard。

数据使用可选 `templateVersions`、`templateDrafts`。已发布 `(id,version)` 内容不可改。停用保留历史和本单快照。模板字段继续使用 `Extra` 的 value 作为默认值、required 作为必填，数组顺序作为显示顺序。

字段显示已按主审统一契约实现：`Extra.showInPdf?:boolean`，缺省 true。false 只关闭纸面显示，字段和值仍出现在填写页并完整保存。必填和纸面显示是独立属性。填单侧参考预览也过滤 showInPdf=false。

需要后端兼容：历史模板草稿 version=0 来自原前端。导入不得拒绝或更改原文件；建议只允许 draft=0，published>=1。新建草稿将采用 version=1。

## 5173 登录页核对

主审询问默认库为何显示 configured=true 后，已做只读核对。5173 监听 PID 3755，命令为原 `vite --host 127.0.0.1 --port 5173`；本前端临时服务使用 5198 或 5199，从未启动或抢占 5173。

默认 PostgreSQL trade_kit 库当前有一个 local 工作空间管理员，名称 Foreign Admin。这个名称不在本前端测试脚本中。本前端账号测试名称为隔离前端管理员；每次新建 frontend_<随机标识> 数据库，服务显式使用该 DATABASE_URL 和 frontend-isolated 工作空间。脚本证据见 src/frontend-real-check.mjs，成功回执数据库 frontend_539a9960716d45dc8615e808885cb483。

此次核对没有创建、删除或修改默认库成员。Foreign Admin 的来源尚未核实；不能推断为用户真实账号，也不能删除。本前端未导入主审备份中的三份用户草稿。

主审后续查明 Foreign Admin 来自独立 QA 的跨空间测试误写。主审已完整备份并可逆隔离该批记录，默认 local 恢复空库和 configured=false。此前来源未知的结论由此更新；本前端没有执行清理或修改默认库身份。
