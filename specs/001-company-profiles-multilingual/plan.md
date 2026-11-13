# 实施计划：一期 · 公司资料和多语种翻译

**分支**：`feature/trade-documents`（沿用，不另建分支） | **日期**：2026-11-13 | **规格**：[spec.md](spec.md)

**输入**：`/specs/001-company-profiles-multilingual/spec.md`

**说明**：同一文件夹下另有 [research.md](research.md)（调研与决策）、[data-model.md](data-model.md)（数据长什么样）、[contracts/](contracts/)（对外接口约定）、[quickstart.md](quickstart.md)（怎么跑、怎么实测）。

## 摘要

这一期让系统不用登录就能用，多家公司各存各的资料、各看各的订单，并把单据从“中文加越南文”扩到再加英语、西班牙语、德语、法语。

选定的做法：后端加一个默认打开的“开放访问”开关，登录代码留着不删；公司资料和订单所属公司都放进现有的整块数据里，原有两家卖方沿用原来的代号，旧订单不用改写；每种新语言用一个新的译文策略名，越南语的不动；新语言只在“正式”版式的订单单据里提供。整期不改数据库的表、不改 `compose.yaml`，所以推送后线上能自动更新。

## 技术背景

**语言和版本**：TypeScript（前端 React + Vite，后端 Node.js 24）；Python 3（ReportLab 生成 PDF）。

**主要依赖**：现有的，不引入新依赖。翻译服务主用 Google Gemini 3.1 Flash-Lite，备用 DeepSeek。

**数据存在哪**：PostgreSQL 17。工作空间数据、订单、译文都是现有的表，这一期不改表（research.md R2、R4）。“当前公司”存在浏览器本地（R3）。

**怎么测试**：`LC_ALL=en_US.UTF-8 npm test`（`src/*.test.ts`、`server/*.test.ts`、`ops/*.test.mjs`），`npm run build`。测试只连自己起的数据库。真实翻译和 PDF 目检按 quickstart.md 第 3 节。

**运行在哪**：开发和验收在本机 Mac；线上是一台服务器，自动拉取发布分支更新。

**项目类型**：网页应用（前端 + 后端 + PDF 和翻译两个后台进程）。

**性能和规模**：几家公司、每家每天几张到几十张订单。每天最多向翻译服务发 200 批请求。

**限制**：
- 旧的多方案报价单 PDF 逐字节不变；越南语单据内容不变（宪法第三条、SC-006）。
- 不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`，否则线上自动更新暂停。
- 不改 `docs/OPERATIONS.md`（有校验值）。
- 这台电脑连不上服务器；推送发布分支由 Yuri 本人执行。
- 新语言只支持拉丁字母，只在“正式”版式提供（research.md R5）。

没有剩下的 NEEDS CLARIFICATION。有一处实现时要先核实的事实：备用翻译服务的请求现在算不算用量（research.md R8）。

## 宪法检查

*设计前、设计后各查了一遍，结论相同。*

| 条目 | 结论 | 说明 |
|---|---|---|
| 一、遵守知识库通用规矩 | 通过 | 见下方“对照协作规则” |
| 二、界面文字说白话 | 通过 | 所有新文字写在 contracts/界面约定.md，没有技术词 |
| 三、旧报价单 PDF 逐字节不变 | 通过，需测试把关 | `render.py` 只改“正式”版式的订单分支；任务里先加逐字节比对测试再动代码 |
| 四、一张订单驱动全部单据 | 通过 | 公司资料沿用快照做法；语言只影响显示，不另存产品和金额 |
| 五、金额只由程序算，翻译不改数字 | 通过 | 沿用数字检查；“百分之十”只是让比对认得这种写法 |
| 六、已确认的固定译文不交给模型 | 通过 | 越南语固定译文和提示词一字不改；公司名称地址不进翻译 |
| 七、沿用现有写法，新功能配测试 | 通过 | 不引入新依赖；每个工作包带测试 |
| 八、测试只连自己起的数据库 | 通过 | 演练用隔离库，见 quickstart.md 第 4 节 |
| 平台约束：推送等于上线、改表暂停更新 | 通过 | 不改表；推送由 Yuri 做 |
| 要先问 Yuri 的事 | 通过 | 推送上线、拿线上备份，都列在“真实运行与验收”里 |

**对照协作规则**

- 按风险分级派活：一条写入线；公司资料升级会改线上真实数据的形状，算高风险，先写验收测试并锁住。
- 写真实数据三步：这一期没有“往外部系统写业务数据”；线上数据的升级用备份演练代替 dry-run，上线后只读核对。
- 批准只认 Yuri 本人在本会话的回复：推送上线在本会话问。
- 完成标准按实测：规格的 SC-001 至 SC-009 都是实测项。
- 隐私：项目文件里不写真实客户名，测试数据用虚构公司；机械客户甲的样本不进仓库。
- 检查交给没写的一方：一致性检查和代码审查都派给 astra。
- **和协作规则不一样的一处**：协作规则默认代码派给 Codex。Yuri 2026-11-13 在本会话明确要求“其他工作新开对话，用 Opus 5.5 中强度”，所以这一期的代码由新开的 Opus 5.5 会话写；审查仍由 astra 在干净上下文里做。

## 项目结构

### 本期文档

```text
specs/001-company-profiles-multilingual/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── 界面约定.md
│   └── 后端接口约定.md
├── checklists/requirements.md
└── tasks.md
```

### 代码位置

```text
src/
├── domain.ts              # 公司资料类型、旧数据升级、订单归属规则
├── documents.ts           # 新订单从公司资料带默认值；语言表
├── localization.ts        # 按语言分策略名；公司名称地址不进翻译
├── translation-numbers.ts # “百分之十”的数字比对
├── company-vietnamese.ts  # 已确认的越南文公司名（迁入公司资料时读它）
├── App.tsx                # 去掉登录把关、账号菜单；选择公司
├── Accounts.tsx           # 开放访问时不显示登录
├── OrderWizard.tsx        # 当前公司、订单筛选、语言选择、合同提示
├── TranslationPreview.tsx # 多语言译文对照
├── TemplateSettings.tsx   # 设置里新增公司资料
└── *.test.ts

server/
├── auth.ts                # 开放访问开关
├── validation.ts          # 公司资料校验；去掉卖方只能两个值的限制
├── state-api.ts
├── localization-api.ts    # 请求带语言
├── localization-service.ts
├── gemini.ts / deepseek.ts# 每种语言一份提示词，越南语的不动
├── translation-budget.ts  # 每天 200 次的上限
├── pdf-api.ts             # 接受新语言；合同和版式的限制
├── render-input.ts / render-service.ts
├── pdf/render.py          # “正式”版式的四套固定文字；外文排版判断
└── *.test.ts

ops/font-check.py          # 加德、法、西语字母的检查
docs/USER-GUIDE.md、docs/STATUS.md、docs/TRADE-DOCUMENTS.md  # 收尾时更新
```

**结构决定**：全部改在现有文件里，不新建目录，符合宪法第七条“沿用现有写法”。新增的固定文字跟现有的越南文对照表放在一起，方便逐条对照。

## 派活安排

Yuri 定：代码由新开的 Opus 5.5 中强度会话写（一个会话、按顺序做完）。审查由主会话用 `agent run <任务号> review` 派给 astra。

| 工作包 | 风险级别 | 谁写 | 谁审 | 先写测试吗 |
|---|---|---|---|---|
| A. 保护网：旧报价单 PDF 逐字节比对、越南语单据内容比对、旧数据升级的验收测试 | 高 | Opus 5.5 会话 | astra（review） | 这一包本身就是测试，写完锁住 |
| B. 开放访问：后端开关、前端去掉登录和成员 | 普通 | Opus 5.5 会话 | astra | 否，测试和实现一起交 |
| C. 公司资料：数据升级、设置里的管理、选择公司、订单按公司显示、新订单带默认值 | 高（会改线上真实数据的形状） | Opus 5.5 会话 | astra | 是，用 A 包锁住的测试 |
| D. 多语种：语言表、译文按语言分开、提示词、PDF 四套固定文字、界面语言选择、合同和版式限制、文件名 | 普通（`render.py` 部分受 A 包保护） | Opus 5.5 会话 | astra | 否 |
| E. “百分之十”和每天 200 次上限 | 普通 | Opus 5.5 会话 | astra | 否 |
| F. 文档收尾：使用说明、状态、单证文档 | 低 | Opus 5.5 会话 | 不审 | 否 |

顺序：A → B → C → D → E → F。B、C、D 都改 `OrderWizard.tsx` 和 `domain.ts`，不并行。

## 真实运行与验收

由主会话或写代码的会话在本机做，步骤见 quickstart.md：

- **演练 1（只读线上备份，写本机隔离库）**：用线上备份演练升级，证明 SC-007。需要 Yuri 或维护服务器的人把备份拿到本机；拿不到就按 quickstart.md 第 4 节第 6 步退一步做，并如实写明。
- **实测 1（本机假数据）**：quickstart.md 第 2 节，证明 SC-001、SC-002、SC-008。
- **实测 2（真实翻译，花翻译次数）**：quickstart.md 第 3 节，证明 SC-003、SC-004、SC-005、SC-009；样张交给 Yuri。
- **实测 3（自动测试）**：证明 SC-006。
- **上线**：先问 Yuri；由他本人推送；上线后主会话只读核对线上网页。

## 复杂度说明

没有违反宪法的地方，不填。
