# server/bots/ · 局部规范

触及 Bot 权限、核心工具执行、审批队列（Needs You）、自动回复调度或沉默激活时必读。全局规则见 [AGENTS.md](../../AGENTS.md)。

## 关键入口

- 路由与鉴权校验：[api.ts](api.ts)（注册于 [server/api-registry.ts](../api-registry.ts)）、[validation.ts](validation.ts)、[store.ts](store.ts)。
- 工具调度与十一模块写入：[core.ts](core.ts)（工具配额、证据与单轮上限）、[receipts.ts](receipts.ts)（工具回执幂等）、[crm-tools.ts](crm-tools.ts)、[workspace-tools.ts](workspace-tools.ts)、[chat-tools.ts](chat-tools.ts)、[kb-tools.ts](kb-tools.ts)、[overview-tools.ts](overview-tools.ts)、[settings-tools.ts](settings-tools.ts)。
- 决策、收件箱与自动发送：[decisions.ts](decisions.ts)、[inbox.ts](inbox.ts)、[tasks.ts](tasks.ts)、[scheduler.ts](scheduler.ts)、[silent.ts](silent.ts)。
- 共享契约（唯一真源）：[src/bot-types.ts](../../src/bot-types.ts)、[src/bot-grants.ts](../../src/bot-grants.ts)、[src/bot-tools.ts](../../src/bot-tools.ts)。

## 模块红线

1. **默认完全访问，保留显式关闭与 V2 范围**：所有读写必须经过版本化授权（`BotCoreGrants` / `scopeVersion`）与 `accountScope` 核验；严禁绕过 `receipts.ts` 幂等回执或放宽单轮调用/字节上限。
2. **事务与防重发**：涉及数据库迁移（`server/migrations.sql`）必须幂等可重入；自动回复发信占位锁与队列防饥饿语义改动必须补回归单测。
3. **Node ESM 扩展名**：本目录下 `.ts` 文件的本地导入必须带 `.ts` 扩展名，禁止引用 `tests/`。

## 必跑验证

- 局部快测：`npm run check:changed` 或 `node --experimental-strip-types --test server/bots/bots.test.ts server/bots/v103-tools.test.ts server/bots/prefill.test.ts`
- 类型检查：`npm run build`
