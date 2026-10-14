# Trade Kit

面向外贸业务的工具套件。首期为可配置模板的多语言报价系统：管理员维护模板，业务人员选模板、填写中文资料与图片，再生成中文或越南语 PDF。固定资料自动带入，仅动态越南语翻译调用 API，日常没有 AI 审核流程。

## 项目状态

截至 2026-10-13，已实现中文填单、PostgreSQL 保存、账号权限、模板版本、历史 PDF、独立 PDF/翻译任务和 Gemini 越南语导出。公司越南语名称与地址使用确认后的固定译文，条款保留分点，译文可修改和复用。第一版只用固定计价，不开放自定义公式。

本地报价版已完成核心功能与整合验收，版本与推送状态见当前状态；实际部署以后进行。固定译文管理界面与未来工具扩展验证已确认延期。详见 [当前状态](docs/STATUS.md)、[执行单](docs/LOCAL-RELEASE-PLAN.md) 和 [独立验收](docs/LOCAL-RELEASE-ACCEPTANCE.md)。已有真实 Gemini 合成报价联调和中越 PDF 目检记录，不能等同于全部真实订单业务验收。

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

正式入口可在构建后使用 `npm start`，默认地址为本机 3000 端口；它同时运行 Fastify API、PDF Worker 和翻译 Worker。容器验证与限制以运行说明和本轮验收为准，不代表已经上线。

## 越南语翻译

平台密钥保存在私有仓库的 `server/private/gemini-config.json`，部署镜像携带该文件并由后端读取；网页不提供密钥读写入口。用户直接在报价预览选择越南语，点击生成译文，按需修改并生成 PDF。中文导出不调用模型。`npm run dev` / `npm start` 同时启动独立翻译与 PDF Worker。

默认不限制系统每日、每月调用次数，按UTC自然日/月保留用量统计。服务端可配置可选上限，Google自身额度仍然适用。缓存不消耗次数，失败或结果不确定请求仍计数；上限不是Google免费额度或费用保证。

[翻译配置与验收](docs/GEMINI-TRANSLATION.md)、[用量上限](docs/TRANSLATION-BUDGET.md)。

## 文档

- [业务人员使用说明](docs/USER-GUIDE.md)
- [本地运行、备份与恢复](docs/OPERATIONS.md)

- [多语言报价系统 PRD 与整体设计方案（当前执行依据，v0.4）](docs/PRD.md)
- [原始可编辑文档](https://chatgpt.com/space/page_f75e3e55b44481919f731db3d141581b)（需要相应访问权限）
- [原型范围、页面结构与试用清单](docs/PROTOTYPE.md)
- [项目状态与下一步](docs/STATUS.md)
- [中文 PDF 运行与布局说明](docs/PDF.md)
- [PDF 开发验收记录](docs/PDF-VALIDATION.md)

PRD 保留模板管理与填单结构，并明确多套报价独立填写、业务人员新增普通字段、每单单一币种且不自动换汇、每方案固定金额折扣与附加费用，以及公司资料仅修改本单的行为。前端采用 React、TypeScript 和 Vite；当前服务端采用 Fastify、PostgreSQL、独立 Worker 与 Python ReportLab。实际实现与原 PRD 建议有差异，以已验证代码和运行说明为准。

后续 Kit 功能保持未定，首期以报价闭环为范围。
