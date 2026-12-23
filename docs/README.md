# Trade Kit 文档导航

[一页规格](../SPEC.md)说明范围和数据归属。[现行需求](REQUIREMENTS.md)列出业务规则及历史依据。业务员按[使用说明](USER-GUIDE.md)操作，开发者从 [AGENTS.md](../AGENTS.md) 和[文件存放与实测](DEVELOPMENT.md)开始。

## 修改功能

| 工作 | 入口与职责 |
| --- | --- |
| 增加页面或外壳 | [应用路由](../src/App.tsx)加载业务页面，[应用外壳](../src/app/)管理侧栏、设置入口与持久化状态栏，[公共层](../src/shared/)提供跨功能 UI、上下文与客户端，[样式层](../src/styles/index.css)按层组织 CSS。 |
| 修改订单或金额 | [订单模块](../src/orders/)组织填写、阶段、预览与导出。[domain.ts](../src/domain.ts)定义类型、行金额、合计与问题列表，[documents.ts](../src/documents.ts)生成单据视图。核对[单据测试](../src/documents.test.ts)。 |
| 概览、产品、术语、知识库、设置与分享 | 各自独立在 [src/overview/](../src/overview/)、[src/products/](../src/products/)、[src/glossary/](../src/glossary/)、[src/kb/](../src/kb/)、[src/settings/](../src/settings/)、[src/share/](../src/share/)；优先依赖 `src/shared/` 与根核心域，禁止反向引用 `src/app/` 或形成跨模块运行时环（由 [check-boundaries.mjs](../scripts/check-boundaries.mjs) 校验）。 |
| 聊天工作台与 Bot 自动化 | 前端在 [src/chat/](../src/chat/) 与 [src/bots/](../src/bots/)，后端在 [server/chat/](../server/chat/)、[server/bots/](../server/bots/) 与 [server/kb/](../server/kb/)，桌面运行时、内置浏览器与 MCP 宿主在 [desktop/](../desktop/)。 |
| 增加模板 | [模板界面](../src/templates/)负责图库、编辑和样张，[公司模板](../src/company-templates.ts)管理默认值和版本，[服务端模板](../server/templates/)负责导入、预览与渲染。 |
| 修改客户和跟进 | [客户模块](../src/crm/)管理客户清单、7 阶段看板、跟进日志、归档与详情抽屉，直接持久化到工作区 PostgreSQL。 |
| 增加 API 与存储 | 在[注册表](../server/api-registry.ts)登记，公共 HTTP 防护在[guards.ts](../server/http/guards.ts)。入库前用[对象校验](../server/validation/)检查结构，事务、版本、快照与导出仓储在[存储模块](../server/storage/)并由[store.ts](../server/store.ts)统一暴露。 |
| 修改 PDF 或译文 | [渲染输入](../server/render-input.ts)和[翻译规则](../src/localization.ts)共用单据数据。渲染依赖变动时核对[缓存指纹](../server/render-service.ts)与[多语言标签](../server/pdf/order-labels.json)。 |

已批准的业务规则和规格链接收录到现行需求页。开发命令、命名和审查流程见[项目首页](../README.md)。

## 运行与接口

- [服务器部署与备份](SERVER-DEPLOYMENT.md) · [本机数据库](PERSISTENCE.md) · [PDF 环境](PDF.md)
- [工作区与修订](PERSISTENCE-API.md) · [图片](ASSETS-API.md) · [PDF 任务](JOBS-API.md) · [账号模式](TEAM-API.md)
- [平台翻译配置](PLATFORM-TRANSLATION.md) · [越南语与备用翻译](GEMINI-TRANSLATION.md) · [用量统计](TRANSLATION-BUDGET.md)
- [产品设计背景](../PRODUCT.md) · [界面设计](../DESIGN.md) · [UX 审查打分卡](styleguide/ux-review-rubric.md) · [实跑验证指南](verify.md) · [Windows 与测试踩坑](agents-md-refs/windows-and-testing.md)

## 参考与兼容留存

| 资料 | 用途 |
| --- | --- |
| [单证决策与固定越南文](TRADE-DOCUMENTS.md) · [外文合同固定条款出处](../specs/007-foreign-contracts/contract-clauses.md) | 追溯已确认的固定越南文、单据联动规则与外文合同条款出处。 |
| [本地运维手册](OPERATIONS.md) · [旧报价渲染约定](TEMPLATE-RENDERER.md) | 保留兼容行为与运维校验约定。当前部署按上方服务器说明执行。 |
| [旧版浏览器脚本](../tests/browser/legacy/) | 追溯早期页面回归脚本。 |

清理或归档前须先用 `git grep` 核实代码、测试、静态资源与 Markdown 链接依赖。
