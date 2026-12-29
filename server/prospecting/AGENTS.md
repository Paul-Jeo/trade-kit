# 主动获客

- 类型和确定性规则只维护在 `src/prospect-types.ts` 和 `src/prospect-rules.ts`。前端用 `src/shared/prospecting-client.ts`。API 仅接受登录工作台的内部访问标记，按服务端工作区与成员隔离，拒绝展示、`/share/*` 与 `openAccess`。
- 研究与找客仅写 `prospect_*`。只读共享客户身份与禁联标记，禁止读取账号私有事件。禁联键采用 `identityKeys` 的前缀和归一化格式，按工作区生效。成员级事务锁覆盖查重、分桶、捞回和撤销，禁止在事务内访问外网。
- 公开网页仅经 `public-web.ts` 读取，每跳验证地址并固定连接。Skill/Workflow 经 `Providers.workflow` 导入 `agent_web`、`google_maps`、`customs_public`、`manual_import`，资料按未核实处理。地图链接校验官方地址，禁止直接抓取地图或社媒。
- Gmail/MCP 通过 `Providers.mailSender` 和 `mailSync` 接入。仅发送已定稿且通过实时硬门禁的开发信。发送、同步均在事务外调用，回执、日志与跟进在事务内写入。
- 使用隔离 PG17、离线提供方运行 `node --test src/prospect-rules.test.ts server/prospecting/prospecting.test.ts`。不得借用真实凭据或业务库。
