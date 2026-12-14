# Trade Kit 文档导航

[一页规格](../SPEC.md)说明范围和数据归属。[现行需求](REQUIREMENTS.md)列出业务规则及历史依据。业务员按[使用说明](USER-GUIDE.md)操作，开发者从 [AGENTS.md](../AGENTS.md) 和[文件存放与实测](DEVELOPMENT.md)开始。

## 修改功能

| 工作 | 入口与职责 |
| --- | --- |
| 增加页面或外壳 | [应用路由](../src/App.tsx)加载业务页面，[应用外壳](../src/app/)管理侧栏、设置入口与持久化状态栏，[公共层](../src/shared/)提供跨功能 UI、上下文与客户端，[样式层](../src/styles/index.css)按层组织 CSS。 |
| 修改订单或金额 | [订单模块](../src/orders/)组织填写、阶段、预览与导出。[domain.ts](../src/domain.ts)定义类型、行金额、合计与问题列表，[documents.ts](../src/documents.ts)生成单据视图。核对[单据测试](../src/documents.test.ts)。 |
| 概览、产品、术语、设置与分享 | 各自独立在 [src/overview/](../src/overview/)、[src/products/](../src/products/)、[src/glossary/](../src/glossary/)、[src/settings/](../src/settings/)、[src/share/](../src/share/)，仅单向依赖 `src/shared/` 与根核心域。 |
| 增加模板 | [模板界面](../src/templates/)负责图库、编辑和样张，[公司模板](../src/company-templates.ts)管理默认值和版本，[服务端模板](../server/templates/)负责导入、预览与渲染。 |
| 修改客户和跟进 | [客户模块](../src/crm/)管理草稿、导入和回写，[飞书模块](../server/feishu/)封装 OpenAPI/CLI 适配、缓存与同步路由。 |
| 增加 API 与存储 | 在[注册表](../server/api-registry.ts)登记，公共 HTTP 防护在[guards.ts](../server/http/guards.ts)。入库前用[对象校验](../server/validation/)检查结构，事务、版本、快照与导出仓储在[存储模块](../server/storage/)并由[store.ts](../server/store.ts)统一暴露。 |
| 修改 PDF 或译文 | [渲染输入](../server/render-input.ts)和[翻译规则](../src/localization.ts)共用单据数据。渲染依赖变动时核对[缓存指纹](../server/render-service.ts)与[多语言标签](../server/pdf/order-labels.json)。 |

已批准的业务规则和规格链接收录到现行需求页。开发命令、命名和审查流程见[项目首页](../README.md)。

## 运行与接口

- [服务器部署与备份](SERVER-DEPLOYMENT.md) · [本机数据库](PERSISTENCE.md) · [PDF 环境](PDF.md)
- [工作区与修订](PERSISTENCE-API.md) · [图片](ASSETS-API.md) · [PDF 任务](JOBS-API.md) · [账号模式](TEAM-API.md)
- [平台翻译配置](PLATFORM-TRANSLATION.md) · [越南语与备用翻译](GEMINI-TRANSLATION.md) · [用量统计](TRANSLATION-BUDGET.md)
- [产品设计背景](../PRODUCT.md) · [界面设计](../DESIGN.md) · [正式单据版式](../design/formal/project/README.md) · [合同原件](templates/越南合同模板.docx)

## 历史归档

历史记录中的完成状态、分支和部署结论只适用于记录当日。被既有规格、验收记录或校验清单引用的材料原位归档，保留文件路径和原始证据。

| 资料 | 保留原因 |
| --- | --- |
| [早期报价 PRD](PRD.md) · [单证决策与固定越南文](TRADE-DOCUMENTS.md) · [原始可编辑文档](https://chatgpt.com/space/page_f75e3e55b44481919f731db3d141581b) | 追溯早期设计、旧版报价和已确认的固定用语。 |
| [状态快照](STATUS.md) · [待定事项清单](待定事项清单.md) | 保留规格引用的日期、事项编号和出处。 |
| [中文验收](CHINESE-ACCEPTANCE.md) · [集成评审](INTEGRATION-REVIEW.md) | 分别由[任务验收](../tests/jobs/ACCEPTANCE.md)和[发布验收](../tests/release/next/ACCEPTANCE.md)引用。 |
| [本地运维手册](OPERATIONS.md) · [运维收尾](LOCAL-OPS-CLOSEOUT.md) · [旧报价渲染约定](TEMPLATE-RENDERER.md) | 保留当时的命令、校验值和兼容行为。当前部署按上方服务器说明执行。 |
| [早期快照](history/) · [计划](history/计划/) · [评审](history/评审/) · [验收](history/验收/) | 按时期和用途查阅。 |
| [旧版浏览器脚本](../tests/browser/legacy/) | 早期评审中提到的 `src/*-check.mjs` 已按原文件名移到此处，供追溯旧版页面行为。 |

归档前先按文件名查找引用，范围包括隐藏的规格配置、脚本、测试和验收清单。检查相对链接、章节锚点与校验值。可移动的材料放入 `history/` 并修正链接，有路径或字节约束的材料在本页标明用途。
