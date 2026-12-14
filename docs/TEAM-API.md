# 本地团队 API 契约

以下账号流程适用于设置 `QUOTE_OPEN_ACCESS=0` 的工作空间。默认免登录，服务端使用内置管理员身份，账号管理入口关闭。访问规则见 [auth.ts](../server/auth.ts)。

- `GET /api/session` → `{configured:boolean,user:{id,name,role:'admin'|'member'}|null}`。
- `POST /api/setup` JSON `{name,password}`：只允许空成员库、loopback socket 与本机 Host（localhost、127.0.0.1、[::1]）建立首个管理员，返回 `{user}` 并设置 cookie。
- `POST /api/login` JSON `{name,password}` → `{user}` 并设置 cookie。
- `POST /api/logout` → `{ok:true}`，删除服务端会话并清 cookie。
- 管理员 `GET /api/members` → `{members:[{id,name,role,createdAt}]}`。
- 管理员 `POST /api/members` JSON `{name,password,role:'admin'|'member'}` → `{user}`。

名称 1–80 字；密码 10–200 字。没有默认账号或密码。密码采用 scrypt；数据库保存会话令牌哈希。cookie 为 HttpOnly、SameSite=Strict，7 天有效。生产 HTTPS 可通过 `QUOTE_SECURE_COOKIE=1` 启用 Secure；本机开发不启用。

无会话返回 401；角色不足返回 403；重名或重复首次配置返回 409；登录失败返回 401；超出限流返回 429。错误为 `{error}`。写入请求限制同源、JSON 类型及请求大小。登录与首次配置按来源地址限流，不相信客户端提交的角色。

## 工作区与模板

`Data` 向后兼容增加可选 `templateVersions:Template[]` 和 `templateDrafts:Template[]`。省略时旧 Data 继续可导入。`templates` 仍为当前模板列表；status 支持 `draft`、`published`、`inactive`。`templateVersions` 按 `(id,version)` 唯一；`templateDrafts` 按 id 唯一。

管理员可以修改公司、模板草稿、当前模板列表及发布新版本。成员只能修改 quotes；整份 PUT 中管理员配置应保持服务器现值，否则返回 403。成员初次空库导入不允许。

发布模板内容不可变。首次保存 published/inactive 模板或报价中 published 模板快照时登记版本。相同 `(id,version)` 再次提交不同内容返回 409。状态变为 inactive 只影响新单选择，不改历史快照。修改已发布内容应创建 version + 1，草稿另存 templateDrafts。版本保存包含完整布局与字段；status 不作为版本内容。

报价引用的模板快照应与发布版本一致。管理员初次导入旧草稿时可登记既有模板快照；成员不能发布新模板或改写模板快照。工作区版本锁仍为迁移期接口；本批不将整份 PUT 描述为报价级并发。

## 旧 PDF

已索引文件按会话工作空间核对归属。旧磁盘清单无工作空间标识时，只允许原始 legacy 工作空间管理员下载（QUOTE_LEGACY_WORKSPACE_ID 默认 local）；成员返回 403。旧文件仍保留，不能通过猜测 UUID 绕过登录。旧清单不自动加入指定报价历史。

## 当前限制

本批不提供公众注册、跨工作空间切换、邮件找回、成员删除、正式任务队列或公网部署。账号测试使用临时数据库和独立测试密码。SQLite、JSON 文件与浏览器存储不作为身份数据库。

## 报价级并发接口

- `GET /api/quotes/:id` → `{quote,workspaceRevision}`，不存在返回 404。
- `PATCH /api/quotes/:id` JSON `{baseRevision:number,quote:Quote}` → `{quote,workspaceRevision}`。baseRevision 是该报价当前修订，不是工作区版本。
- PATCH 只替换指定报价，保留数据库内其他报价和配置。两份不同报价可以使用各自 baseRevision 保存；同一报价旧修订返回 409。
- quote.id 应与路径一致；业务内容变化时 quote.revision 应大于 baseRevision。新建报价和整体迁移仍使用 PUT state。
- PATCH 的事务会增加工作区版本。混用 PUT 时，客户端应重新 GET state，不能继续使用旧工作区版本。


## 旧草稿模板冲突

旧草稿可能包含相同 id/version 的不同历史快照。首次导入发现冲突时，整个保存事务回滚，返回 409，数据库保持原值。前端应保留原浏览器字符串及可下载 JSON 副本，不能在收到 409 时清空草稿。

恢复时应复制旧 JSON，再为每种不同的模板内容分配新 version，并同步该副本内对应报价的 template.version。原 JSON 应保留。已有数据库的发布版本不能替换；已保存报价修订不能改写。此处不自动改号，避免悄悄改变旧快照的版本归属。前端迁移副本与冲突恢复仍须独立验收。

Extra 增加可选 `showInPdf:boolean`，缺省 true。false 仅关闭 PDF 显示，数据仍保存；其他类型拒绝。

公网部署前应先通过本机入口配置管理员。首次配置不相信 X-Forwarded-For 或其他代理头。


## 下拉字段与常用条款

字段模型见 IMAGE-UI.md。Extra 与自定义产品列允许 select，options 为至多 100 项 `{code,label}`，code 为非空字符串且唯一。未填写的 value 可保存；草稿可暂留无效 code，PDF 生成时拒绝非空无效 code 或缺少显示名，不用 label 反推 code。options 快照随修订保存。

Data 可选 commonTerms（至多 500 项 `{id,name,text}`）。管理员可修改，成员仅可读取和复制到报价。成员整份 PUT 若改写常用条款返回 403。报价 PATCH 只改报价，不能更新常用条款。库内条款更新不追溯修改 Scheme.terms。

发布模板的 select 定义应有非空选项、非空显示名称，非空默认 code 应存在；不满足时服务端拒绝发布状态保存。草稿可继续保留未完成配置。
