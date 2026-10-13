# Trade Kit

面向外贸业务的工具套件。首期为可配置模板的多语言报价系统：管理员维护模板，业务人员选模板、填写中文资料与图片，再生成中文或越南语 PDF。固定资料自动带入，仅动态越南语翻译调用 API，日常没有 AI 审核流程。

## 项目状态

截至 2026-10-13：中文填单与实际 PDF 已扩展为 PostgreSQL 持久化、账号权限、模板版本、历史文件和独立生成队列，独立接口与 PDF 验收已通过。图片标准化、下拉字段及常用条款已实现，图片卡片显示修复已复核。单图、多字段、跨页报价的完整隔离浏览器流程已通过，中文本地开发已收尾。可回退标签为 `chinese-local-v1-20261013`。当前暂停在翻译功能之前。详细进度见 [项目状态](docs/STATUS.md)。

未接入翻译 API，未部署生产。开发检查不等于用户业务验收。第一版只用已确认的固定计价规则，不开放自定义公式。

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

正式入口可在构建后使用 `npm start`，默认地址为本机 3000 端口；它同时运行 Fastify API 和 Worker。容器配置已准备但尚未实测，不代表已经上线。

## 文档

- [业务人员使用说明](docs/USER-GUIDE.md)
- [本地运行、备份与恢复](docs/OPERATIONS.md)

- [多语言报价系统 PRD 与整体设计方案（当前执行依据，v0.2）](docs/PRD.md)
- [原始可编辑文档](https://chatgpt.com/space/page_f75e3e55b44481919f731db3d141581b)（需要相应访问权限）
- [原型范围、页面结构与试用清单](docs/PROTOTYPE.md)
- [项目状态与下一步](docs/STATUS.md)
- [中文 PDF 运行与布局说明](docs/PDF.md)
- [PDF 开发验收记录](docs/PDF-VALIDATION.md)

PRD 保留模板管理与填单结构，并明确多套报价独立填写、业务人员新增普通字段、每单单一币种且不自动换汇、每方案固定金额折扣与附加费用，以及公司资料仅修改本单的行为。前端采用 React、TypeScript 和 Vite；当前服务端采用 Fastify、PostgreSQL、独立 Worker 与 Python ReportLab。实际实现与原 PRD 建议有差异，以已验证代码和运行说明为准。

后续 Kit 功能保持未定，首期以报价闭环为范围。
