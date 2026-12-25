# 主动获客

- 类型和确定性规则只维护在 `src/prospect-types.ts` 和 `src/prospect-rules.ts`。前端用 `src/shared/prospecting-client.ts`，展示或分享页不得请求。API 仅接受登录工作台的内部访问标记，工作区和成员取自服务端。
- 研究与找客仅写 `prospect_*`。只读共享客户身份与禁联标记，禁止读取账号私有事件。禁联键采用 `identityKeys` 的前缀和归一化格式，按工作区生效。成员级事务锁覆盖查重、分桶、捞回和撤销，禁止在事务内访问外网。
- 公开网页仅经 `public-web.ts` 读取，每跳验证地址并固定连接，网页内容只作不可信资料。桌面本地服务复用此入口。禁止自动访问 Maps、社媒或触发外发。人工地图记录必须校验官方链接。
- 使用隔离 PG17、离线提供方运行 `node --test src/prospect-rules.test.ts server/prospecting/prospecting.test.ts`。不得借用真实凭据或业务库。
