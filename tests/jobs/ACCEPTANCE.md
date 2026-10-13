# 任务服务独立验收

日期：2026-10-12。结论：持久化队列里程碑的真实进程用例通过。不是生产容量或新图片批次验收。

有效批次为 trade-kit-independent-8Q3kkf，回执已归档至 `tests/persistence/artifacts/guarded-20261012/`。随机 nonce、PID、数据库身份和动态端口保障均启用，源码起止哈希相等。没有连接默认业务库。

| 用例 | 实际结果 |
| --- | --- |
| 4 次同内容并发 POST | 都返回 202 和同一 job ID；独立 SQL 确认 1 项任务 |
| Worker SIGKILL | 真实 PID 1028 在 running／attempts 1 后强制终止；租约记录保留 |
| 租约恢复 | 新 Worker 在测试租约 3 秒到期后领取；事件为 expired lease recovery；attempts 2 成功 |
| 完成幂等 | 数据库只有 1 个正式导出；旧租约不登记第二份结果 |
| 旧报价修订完成 | 结果归修订 1；活动报价修订 2、客户及 previewRevision 0 保留 |
| 匿名及跨空间查询／重试 | 分别返回 401、404 |
| 可控渲染失败 | 真实子进程连续失败 3 次，failed 保留，不自动循环重试 |
| 重试上限 | 第四次同报价 POST 返回 409 |
| 环境修复后显式 retry | 未改报价或指纹；同 job ID 成功；attempts 4、cycleAttempts 1 |
| 成功后 retry／重复导出 | 返回原 PDF，不生成重复正式文件 |
| PostgreSQL 与 API 重启 | job HTTP 状态和 attempts 与独立 SQL 查询一致 |
| 备份恢复 | 任务与事件表比较一致，恢复库实际 PDF 下载哈希一致 |

故障标记与延迟只注入专属目录的渲染器副本。测试修改没有进入生产渲染器。日志、SIGKILL PID、租约、事件和结果见 jobs-independent-results.json、jobs-worker.log、database-evidence.json。

30 份正常 PDF 的真实 Fastify＋Worker 链路另在源码快照 78UZaG 执行，见 docs/CHINESE-ACCEPTANCE.md。两个批次是不同源码时点，不合称同一最终全产品版本。

剩余限制：尚未专门运行真实浏览器双标签页旧轮询回调用例；已验证数据库旧修订完成不覆盖新报价。生产长期运行、多 Worker 容量、监控与租约极端网络故障未验收。新图片／select 批次应在新快照另验。
