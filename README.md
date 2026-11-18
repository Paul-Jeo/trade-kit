# Trade Kit

面向外贸业务的工具套件。现在是“一张订单出五份单据”的外贸单证系统：打开网址不用登录，选自己的公司，填一张订单，生成报价单、形式发票 PI、销售合同、商业发票 CI、装箱单。单据可出中文、越南语、英语、西班牙语、德语、法语（合同只有中越对照）。固定资料自动带入，只有订单里的动态内容调用翻译服务。

## 项目状态

已部署在 https://paulzhou.xyz/（见 [服务器部署](docs/SERVER-DEPLOYMENT.md)），线上只有测试数据。一期（不用登录、公司资料、多语种）2026-11-17 上线并验收；2026-11-19 起开发暂停，二期没有开工。最新情况见 [项目状态](docs/STATUS.md)，还没做和没定的事见 [待定事项清单](docs/待定事项清单.md)。已有的验收以合成数据为主，不能等同于全部真实订单业务验收。

## 本地试用

需要 Node.js 24、PostgreSQL 17、Python PDF 依赖与字体。完整配置见 [运行说明](docs/OPERATIONS.md) 和 [PDF 说明](docs/PDF.md)。

```sh
npm ci
node --env-file-if-exists=.env ops/local.mjs
```

打开 http://127.0.0.1:5173/ 。首次进入由使用者建立管理员，系统没有默认密码。登录后可通过导入入口迁移原浏览器草稿；原草稿不会自动删除。填单后进入完整预览，系统自动生成实际 PDF，并保留历史文件。

```sh
npm test
npm run build
```

正式入口可在构建后使用 `npm start`，默认地址为本机 3000 端口；它同时运行 Fastify API、PDF Worker 和翻译 Worker。容器验证与限制以运行说明为准；服务器上的运行方式见服务器部署说明。

## 越南语翻译

平台密钥保存在私有仓库的 `server/private/gemini-config.json`，部署镜像携带该文件并由后端读取；网页不提供密钥读写入口。用户直接在报价预览选择越南语，点击生成译文，按需修改并生成 PDF。中文导出不调用模型。`npm run dev` / `npm start` 同时启动独立翻译与 PDF Worker。

默认不限制系统每日、每月调用次数，按UTC自然日/月保留用量统计。服务端可配置可选上限，Google自身额度仍然适用。缓存不消耗次数，失败或结果不确定请求仍计数；上限不是Google免费额度或费用保证。

[翻译配置与验收](docs/GEMINI-TRANSLATION.md)、[用量上限](docs/TRANSLATION-BUDGET.md)。

## 文档

全部文档按“现在还算数”和“历史记录”分好类，见 [文档目录](docs/README.md)。常用的几份：

- [项目状态](docs/STATUS.md)
- [单证功能拓展（需求与已确认的决定）](docs/TRADE-DOCUMENTS.md)
- [本地运行、备份与恢复](docs/OPERATIONS.md)
- [服务器部署与自动更新](docs/SERVER-DEPLOYMENT.md)
- [原始可编辑文档](https://chatgpt.com/space/page_f75e3e55b44481919f731db3d141581b)（需要相应访问权限）

[PRD](docs/PRD.md) 是报价单一期的需求，保留模板管理与填单结构，并明确多套报价独立填写、业务人员新增普通字段、每单单一币种且不自动换汇、每方案固定金额折扣与附加费用，以及公司资料仅修改本单的行为。前端采用 React、TypeScript 和 Vite；当前服务端采用 Fastify、PostgreSQL、独立 Worker 与 Python ReportLab。实际实现与原 PRD 建议有差异，以已验证代码和运行说明为准。

单证部分的需求见 `docs/TRADE-DOCUMENTS.md`；2026-11-13 起新需求用 Spec Kit 写在 `specs/`。
