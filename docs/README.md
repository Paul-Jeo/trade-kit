# 文档目录

整理日期：2026-11-13。“算数”表示现在仍以它为准；“部分过时”表示能用但有段落和现状不符；“历史”只记录当时的情况，不代表现状。

先看这三份：[项目状态](STATUS.md)、[单证功能拓展](TRADE-DOCUMENTS.md)、[待定事项清单](待定事项清单.md)。

## 现状与需求

| 文档 | 讲什么 | 现在 |
| --- | --- | --- |
| [STATUS.md](STATUS.md) | 项目现在做到哪、线上运行哪一版、测试情况 | 算数（2026-11-13） |
| [TRADE-DOCUMENTS.md](TRADE-DOCUMENTS.md) | 五份单证和订单联动的需求与已确认的决定、固定越南文 | 算数：单证部分的需求依据 |
| [PRD.md](PRD.md) | 报价单一期的需求与整体设计（v0.4） | 部分过时：多方案报价单已被订单向导取代，单证需求不在里面 |
| [待定事项清单.md](待定事项清单.md) | 所有文档里的延期、待定、下一步，以及现在是否已做 | 算数（2026-11-13） |

## 使用说明

| 文档 | 讲什么 | 现在 |
| --- | --- | --- |
| [USER-GUIDE.md](USER-GUIDE.md) | 业务员使用说明：登录、四步订单向导、五份单据、越南文、订单记录、设置 | 算数（2026-11-13 按现在的界面重写） |
| [PDF.md](PDF.md) | PDF 怎么生成、文件名、字体、排版规则和开发运行 | 算数（2026-11-13 更新）；后半部分修订记录是旧报价单阶段的 |

## 运行与部署

| 文档 | 讲什么 | 现在 |
| --- | --- | --- |
| [SERVER-DEPLOYMENT.md](SERVER-DEPLOYMENT.md) | 服务器位置、自动更新、账号和翻译密钥的放法 | 算数（2026-10-14 部署时写）；线上现在运行的版本见 STATUS |
| [OPERATIONS.md](OPERATIONS.md) | 本地运行、容器、备份与恢复命令 | 算数，但“未部署”一类说法停在 2026-10-13。有校验值记录，不要改动 |
| [PERSISTENCE.md](PERSISTENCE.md) | 本机 PostgreSQL 启动和保存方式 | 算数（内容按批次写成，部分措辞是当时的） |
| [PLATFORM-TRANSLATION.md](PLATFORM-TRANSLATION.md) | 翻译密钥放在私有仓库、由后端读取 | 算数 |
| [GEMINI-TRANSLATION.md](GEMINI-TRANSLATION.md) | 越南语翻译的用法、重试和 DeepSeek 备用 | 算数（2026-10-23 更新） |
| [TRANSLATION-BUDGET.md](TRANSLATION-BUDGET.md) | 翻译用量统计和可选上限 | 算数 |

## 加功能时从哪里改

| 需求 | 入口和共用规则 |
| --- | --- |
| 新增页面 | 在 [App.tsx](../src/App.tsx) 注册路由，在 [OrderSidebar.tsx](../src/app/OrderSidebar.tsx) 加入口。 |
| 修改订单或单证 | [订单步骤](../src/orders/) 负责录入。[documents.ts](../src/documents.ts) 的 `documentView` 决定每份单证包含的商品，[domain.ts](../src/domain.ts) 的 `totals` 计算金额。用 [订单测试](../src/order-workspace.test.ts) 核对仅报价与已成交两种结果。 |
| 调整模板预览 | 图库和编辑器共用 [TemplatePreview.tsx](../src/templates/TemplatePreview.tsx)。订单单证的多语言标签在 [order-labels.json](../server/pdf/order-labels.json)。 |
| 扩展客户资料 | [客户模块](../src/crm/) 中，`records.ts` 定义飞书列映射，`merge.ts` 合并导入记录，`drafts.ts` 处理编辑冲突，`writeback.ts` 确认回写结果。 |
| 加服务端接口 | 在 [api-registry.ts](../server/api-registry.ts) 注册一次，开发、预览和正式服务共用。检查规则按业务对象放在 [validation](../server/validation/) 里。 |

## 程序之间的约定

| 文档 | 讲什么 | 现在 |
| --- | --- | --- |
| [PERSISTENCE-API.md](PERSISTENCE-API.md) | 保存、修订、导入的约定 | 算数（2026-10-12 写，后续单证复用同一套） |
| [TEAM-API.md](TEAM-API.md) | 账号、成员、权限的约定 | 算数 |
| [JOBS-API.md](JOBS-API.md) | PDF 生成任务的约定 | 算数 |
| [ASSETS-API.md](ASSETS-API.md) | 图片原图与预览图的约定 | 算数 |
| [TEMPLATE-RENDERER.md](TEMPLATE-RENDERER.md) | PDF 渲染器读取的模板设置 | 算数，限旧报价单；订单单据的版式见 `TRADE-DOCUMENTS.md` 和 `design/formal/` |

## 留在原位的历史记录

这三份是历史记录，但被测试或校验清单按路径引用，所以没有移进 `history/`。

| 文档 | 讲什么 | 现在 |
| --- | --- | --- |
| [CHINESE-ACCEPTANCE.md](CHINESE-ACCEPTANCE.md) | 中文里程碑独立验收（2026-10-12） | 历史；`tests/jobs/ACCEPTANCE.md` 引用 |
| [INTEGRATION-REVIEW.md](INTEGRATION-REVIEW.md) | 本机中文版本主审记录（2026-10-12） | 历史；`tests/release/` 引用 |
| [LOCAL-OPS-CLOSEOUT.md](LOCAL-OPS-CLOSEOUT.md) | 本地运维收尾记录（2026-10-13） | 历史；`ops/_checks/ops-freeze-manifest.json` 记了校验值，不要改动 |

## 历史记录（`history/`）

都是当时的记录，里面的“待定”“下一步”已收进[待定事项清单](待定事项清单.md)。

### 快照

| 文档 | 讲什么 |
| --- | --- |
| [STATUS-20261013.md](history/STATUS-20261013.md) | 2026-11-13 整理前的项目状态（停在 2026-10-13） |
| [STATUS-BEFORE-LOCAL-CLOSEOUT-20261013.md](history/STATUS-BEFORE-LOCAL-CLOSEOUT-20261013.md) | 本地收尾前的项目状态 |
| [USER-GUIDE-20261013.md](history/USER-GUIDE-20261013.md) | 重写前的旧使用说明（旧的多方案报价单） |

### 计划（`history/计划/`）

| 文档 | 讲什么 |
| --- | --- |
| [PROTOTYPE.md](history/计划/PROTOTYPE.md) | 第一版交互原型的范围和试用清单 |
| [DELIVERY-PLAN.md](history/计划/DELIVERY-PLAN.md) | 中文版本持续交付安排（2026-10-12） |
| [LOCAL-RELEASE-PLAN.md](history/计划/LOCAL-RELEASE-PLAN.md) | 本地报价版收尾执行单（2026-10-13） |
| [回退与恢复.md](history/计划/回退与恢复.md) | 2026-10-16 工作台改版的回退办法 |

### 评审与实现记录（`history/评审/`）

| 文档 | 讲什么 |
| --- | --- |
| [CHINESE-GAP-MATRIX.md](history/评审/CHINESE-GAP-MATRIX.md) | 中文版本需求逐条对照 |
| [PDF-REVIEW-2026-10-12.md](history/评审/PDF-REVIEW-2026-10-12.md) | 实际 PDF 与参考稿对照审核 |
| [IMAGE-UI.md](history/评审/IMAGE-UI.md) | 图片预览前端接入记录 |
| [PERSISTENCE-UI.md](history/评审/PERSISTENCE-UI.md) | 草稿保存与历史 PDF 前端记录 |
| [TEAM-UI.md](history/评审/TEAM-UI.md) | 账号权限前端接入记录 |
| [TEMPLATE-UI.md](history/评审/TEMPLATE-UI.md) | 模板配置前端记录 |
| [LOCAL-RELEASE-REVIEW.md](history/评审/LOCAL-RELEASE-REVIEW.md) | 本地中越报价版主审收尾 |
| [视觉与交互复评.md](history/评审/视觉与交互复评.md) | 2026-10-15 视觉与交互复评 |

### 验收（`history/验收/`）

| 文档 | 讲什么 |
| --- | --- |
| [PDF-VALIDATION.md](history/验收/PDF-VALIDATION.md) | 中文 PDF 开发验收 |
| [PDF-REVIEW-ACCEPTANCE.md](history/验收/PDF-REVIEW-ACCEPTANCE.md) | PDF 改进专项验收 |
| [PDF-CONTINUOUS-TABLE.md](history/验收/PDF-CONTINUOUS-TABLE.md) | 连续产品表专项验收 |
| [PERSISTENCE-ACCEPTANCE.md](history/验收/PERSISTENCE-ACCEPTANCE.md) | 保存功能独立验收 |
| [TEAM-ACCEPTANCE.md](history/验收/TEAM-ACCEPTANCE.md) | 账号权限与模板版本验收 |
| [LOCAL-FINAL-ACCEPTANCE.md](history/验收/LOCAL-FINAL-ACCEPTANCE.md) | 中文本地开发收尾验收 |
| [LOCAL-FINAL-REGRESSION.md](history/验收/LOCAL-FINAL-REGRESSION.md) | 中文版本本地回归检查 |
| [LOCAL-RELEASE-ACCEPTANCE.md](history/验收/LOCAL-RELEASE-ACCEPTANCE.md) | 本地收尾独立验收（含并发保存） |
| [QA-20261013-002.md](history/验收/QA-20261013-002.md) | 虚构测试报价的试填与内部验收 |
| [报价工作台改版验收.md](history/验收/报价工作台改版验收.md) | 2026-10-15 工作台改版 |
| [完整填写界面验收.md](history/验收/完整填写界面验收.md) | 完整填写界面 |
| [报价填写区与PDF对应验收.md](history/验收/报价填写区与PDF对应验收.md) | 填写区与 PDF 对应 |
| [翻译与PDF修复验收.md](history/验收/翻译与PDF修复验收.md) | 自动翻译与 PDF 修复 |
| [前端文案清理与推送验收.md](history/验收/前端文案清理与推送验收.md) | 界面文字清理 |

## 其他

- `templates/越南合同模板.docx`：销售合同的原始模板，合同条款逐字取自它。
- 设计稿在仓库根目录 `design/`，不在这里。
- 2026-11-13 起的新需求写在 `specs/`（Spec Kit 管理）。
