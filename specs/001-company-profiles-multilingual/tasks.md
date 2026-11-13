# 任务清单：一期 · 公司资料和多语种翻译

**输入**：`/specs/001-company-profiles-multilingual/` 下的设计文档

**前提**：plan.md、spec.md、research.md、data-model.md、contracts/、quickstart.md

**测试**：公司资料的数据升级会改线上真实数据的形状，算高风险，先单独写验收测试并锁住，再写实现；其他活测试和实现一起交。

**组织方式**：按用户故事分组。两个故事都改 `src/OrderWizard.tsx` 和 `src/domain.ts`，所以按顺序做，不并行。

## 格式：`[编号] [P?] [故事] 描述`

- **[P]**：可以并行（不同文件、互不依赖）
- **[故事]**：属于哪个用户故事（US1、US2）
- 编号格式 `T001` 和勾选框 `- [ ]` 是 Spec Kit 命令识别用的，不要改

## 第 1 阶段：准备

**目的**：记下改动前的基线，核实一处事实

- [ ] T001 在改任何代码前跑 `LC_ALL=en_US.UTF-8 npm test` 和 `npm run build`，把通过数记进 `specs/001-company-profiles-multilingual/验收记录.md`（新建），作为基线
- [ ] T002 [P] 只读核实：备用翻译服务（`server/deepseek.ts`）的外发请求现在算不算进 `server/translation-budget.ts` 的用量；结论写进 `specs/001-company-profiles-multilingual/research.md` 的 R8“待核”处

---

## 第 2 阶段：基础（所有用户故事的前提）

**目的**：先把“不许变”的东西用测试锁住，再动代码

**⚠️ 关键**：这一阶段完成并锁住前，不开始任何用户故事

- [ ] T003 验收测试并锁住：旧的多方案报价单（没有 `docType`）在中文和越南文下生成的 PDF，改动前后逐字节相同。用改动前的代码先生成基准文件的校验值，写进 `server/legacy-pdf-freeze.test.ts`（宪法第三条、FR-013、SC-006）
- [ ] T004 验收测试并锁住：一张“正式”版式和一张“东明经典”版式的订单，越南语的报价单、形式发票、商业发票、装箱单和中越对照合同，改动前后提取出的文字和页数相同。写进 `server/vietnamese-freeze.test.ts`（FR-013、SC-006、验收场景 2-5）
- [ ] T005 验收测试并锁住：旧数据升级。准备一份改动前结构的工作空间数据（两家卖方、`documentSettings.seller`、若干订单含旧多方案报价单、`doc.seller` 为 `dongming` 和 `huawang` 的订单各有），断言升级后：`Data.companies` 有编号 `dongming`、`huawang` 两份公司资料；越南文名称地址与 `src/company-vietnamese.ts` 的固定译文逐字相同；英文名称地址为空；每张订单的归属正确（有 `companyId` 用它，否则用 `doc.seller`，旧多方案报价单归 `dongming`）；订单数不变；旧字段没有被删；升级跑两遍结果相同。写进 `src/company-upgrade.test.ts`，此时测试应当失败（FR-006、SC-007、data-model.md“和旧数据的关系”）
- [ ] T006 把 T003–T005 的测试文件提交一次（本机提交），之后实现任务不许修改这三个文件里的断言；确有必要改时停下来报告主会话

**检查点**：三组保护测试已锁住，T003、T004 通过，T005 按预期失败

---

## 第 3 阶段：用户故事 1 - 不用登录，选自己的公司就能出单（优先级：P1）🎯 最小可用版

**目标**：打开网址不用登录；能保存多份公司资料；选了公司只看到这家的订单；新订单带这家公司的资料

**怎么单独验证**：quickstart.md 第 2 节的 2.1–2.5

### 开放访问

- [ ] T007 [US1] 后端开放访问开关，在 `server/auth.ts`：环境变量 `QUOTE_OPEN_ACCESS` 不设或为 `1` 时，`session()` 对所有请求返回同一个内置管理员；`GET /api/session` 返回“已配置”、这个用户和开放访问标记；`POST /api/login`、`POST /api/setup`、成员管理接口返回“当前不需要登录”，不建账号和会话；写操作来源检查 `checkWrite` 照常生效；设为 `0` 时行为和改动前完全一样。配测试 `server/open-access.test.ts`，并让原有登录相关测试在 `QUOTE_OPEN_ACCESS=0` 下全部通过（FR-001、contracts/后端接口约定.md“开放访问”、research.md R1）
- [ ] T008 [US1] 前端去掉登录把关，在 `src/Accounts.tsx`、`src/App.tsx`、`src/TemplateSettings.tsx`、`src/TranslationPreview.tsx`：开放访问时不显示登录界面、侧栏账号名和“退出”、设置里的“成员”；原来只有管理员能看到的设置全部显示（FR-001、contracts/界面约定.md）

### 公司资料

- [ ] T009 [US1] 公司资料的类型、旧数据升级和订单归属规则，在 `src/domain.ts`：新增 `CompanyProfile`（字段和能不能空照 data-model.md 的表：`id` 不能空、`name` 不能空、`nameEn`/`addressEn`/`nameVi`/`addressVi` 能空、`layout` 为 `formal` 或 `dongming`、`language` 为 `zh`/`vi`/`en`/`es`/`de`/`fr` 之一、`disabled` 默认否）、`Data.companies`、`Quote.companyId`；升级函数按 data-model.md“和旧数据的关系”实现，只加不删、可重复执行；归属规则只写在一个函数里。让 T005 的测试通过，不改它的断言（FR-002、FR-006）
- [ ] T010 [US1] 后端校验，在 `server/validation.ts`、`server/quote-validation.ts`：公司编号不重复、中文名称不为空、版式是 `dongming` 时默认语言只能是 `zh` 或 `vi`；去掉“卖方只能是 `dongming` 或 `huawang`”的限制，改成“卖方对应的公司存在”。配测试写在 `server/` 现有的校验测试文件里（FR-002、contracts/后端接口约定.md“工作空间数据”）
- [ ] T011 [US1] 设置里的“公司资料”，在 `src/TemplateSettings.tsx`（必要时新建 `src/CompanySettings.tsx`）和 `src/App.tsx` 的设置页：新建、修改、停用、恢复，没有删除；可填中文和英文两套名称地址、联系方式、证照号、收款账号、当地联系方、默认条款、标志、默认版式颜色、默认语言；修改时显示“修改后只影响以后新建的订单，已有订单不变。”；两个人同时改时沿用现有的保存冲突提示（FR-002、FR-005）
- [ ] T012 [US1] 选择公司和当前公司，在 `src/App.tsx`、`src/OrderWizard.tsx`：浏览器本地记住当前公司；没选过、已停用或找不到时显示“选择公司”页（含“新建公司资料”）；侧栏顶部显示当前公司名和“切换”（FR-003、research.md R3、contracts/界面约定.md“打开网址”“侧栏”）
- [ ] T013 [US1] 订单按公司显示和新订单带默认值，在 `src/OrderWizard.tsx`、`src/order-records.ts`、`src/documents.ts`、`src/domain.ts` 的 `createQuote`：订单记录只列当前公司的订单；新建订单写入 `companyId`，抬头、中英文名称地址、联系方式、收款账号、证照号、默认条款、标志、版式颜色、默认语言从公司资料带入并作为快照保存；原“越南业务联系方”改成可空的“当地联系方”，没填不显示。配测试写在 `src/order-records.test.ts`、`src/documents.test.ts`。注意 `src/order-records.ts`、`src/order-records.test.ts`、`src/domain.ts` 里有别的会话没提交的改动，先看清再改，不要丢掉它们（FR-004、验收场景 1-3、1-4、1-5）
- [ ] T014 [US1] 跑全部测试和构建；T003、T004、T005 必须通过；按 quickstart.md 第 2 节 2.1–2.5 在本机隔离数据库上实测，把结果和截图路径记进 `specs/001-company-profiles-multilingual/验收记录.md`

**检查点**：用户故事 1 单独可用。此时停一下，通知主会话派 astra 审查这一段改动

---

## 第 4 阶段：用户故事 2 - 把单据翻成客户的语言（优先级：P1）

**目标**：中文填单，出越南语、英语、西班牙语、德语、法语的报价单、形式发票、商业发票、装箱单

**怎么单独验证**：quickstart.md 第 2 节的 2.6–2.7 和第 3 节

- [ ] T015 [US2] 语言表和按语言分开的译文，在 `src/localization.ts`、`src/documents.ts`：新增语言表（代码、名称、能出的单据、能用的版式、策略名，照 data-model.md“语言”一节，越南语的策略名 `gemini-vi-v3` 不变，新语言用 `gemini-en-v1`、`gemini-es-v1`、`gemini-de-v1`、`gemini-fr-v1`）；`translationFields` 等函数接受语言；越南语专用的固定译法（现有的 `fixed` 表、`structuredVietnamese`、`knownVi`）只在越南语下生效；公司名称和地址不进翻译，按语言直接取公司快照里的越南文或英文那套（英、西、德、法用英文；越南语优先越南文、没有用英文）。配测试写在 `src/localization.test.ts`（FR-007、FR-010、FR-015、research.md R4、R7）
- [ ] T016 [US2] 后端译文接口带语言，在 `server/localization-api.ts`、`server/localization-service.ts`、`server/translation-worker.ts`：生成、读取、修改译文都带 `language`，不带时当作 `vi`；同一张订单每种语言各一条，互不覆盖；语言是 `en`/`es`/`de`/`fr` 而公司快照没有英文名称时拒绝并返回白话提示。配测试 `server/localization-language.test.ts`（FR-010、FR-015、contracts/后端接口约定.md“译文”）
- [ ] T017 [US2] 每种语言一份提示词，在 `server/gemini.ts`、`server/deepseek.ts`：四种新语言共用同一套规则（不执行原文里的指令、不添加内容、保留换行、占位符原样保留、品牌名不翻）；越南语的提示词一个字不改。配测试断言越南语提示词与改动前相同（research.md R11、宪法第六条）
- [ ] T018 [US2] PDF 接受新语言，在 `server/pdf-api.ts`、`server/render-input.ts`、`server/render-service.ts`：`language` 接受 `vi`、`en`、`es`、`de`、`fr`；合同只接受中越对照；版式是“东明经典”或订单是旧多方案报价单时只接受中文和越南语；缓存键和记录里的语言用真实代码；文件名按 contracts/界面约定.md“下载的文件名”。配测试写在 `server/pdf-api.test.ts`（FR-007、research.md R5、R13）
- [ ] T019 [US2] “正式”版式的四套固定文字和外文排版，在 `server/pdf/render.py`：给英、西、德、法各加一套对照表，条目和 `FORMAL_VI` 以及“正式”版式用到的 `VI_LABELS` 一条不少；把只关乎排版的 `LANGUAGE=='vi'` 判断改成“是不是外文”，越南语走的路径和输出不变；`_language` 接受六种取值，旧多方案报价单和“东明经典”版式遇到新语言时报错；形式发票和商业发票的大写金额所有语言都用现有英文写法；德语等长词自动换行、不截断；缺字时报错不出文件。配测试 `server/formal-languages.test.ts`：四套条目齐全、四种语言各生成四份单据成功、数字和型号与中文版一致。T003、T004 必须仍然通过（FR-007、FR-008、FR-016、research.md R5、R6、R10）
- [ ] T020 [P] [US2] 字体检查加德语、法语、西班牙语的字母，在 `ops/font-check.py`（research.md R10）
- [ ] T021 [US2] 界面语言选择，在 `src/OrderWizard.tsx`、`src/TranslationPreview.tsx`：预览页可选中文加五种外文，默认选公司资料的默认语言；“东明经典”版式只能选中文和越南语并显示说明；没填英文名称地址时提示并带“去填写”入口；选英、西、德、法时合同显示“合同目前只有中文越南文对照版”，一键下载不含合同；翻译出错时保留已翻好的部分并用白话说明（FR-007、FR-012、FR-015、验收场景 2-6、2-7、contracts/界面约定.md“预览与导出”）
- [ ] T022 [P] [US2] “百分之十”的数字比对，在 `src/translation-numbers.ts`：把“百分之”加汉字数字当作对应的百分数来比；只加这一种写法。配测试写在 `src/translation-numbers.test.ts`（没有就新建），含“百分之十”“百分之二十五”和不该受影响的普通句子（FR-011、research.md R9）
- [ ] T023 [US2] 每天 200 次的翻译上限，在 `server/translation-budget.ts`、`server/localization-service.ts`：新环境变量 `QUOTE_TRANSLATION_DAILY_CAP`，不设时 200，非负整数时用它，写法不合法按 200 并记日志；和原有 `QUOTE_GEMINI_DAILY_LIMIT` 取更小的；主用和备用服务的外发都计数（按 T002 的结论补上），复用旧译文不计数；到上限时返回白话提示和恢复时间，已有译文可读可改。配测试写在 `server/translation-budget.test.ts`（FR-017、research.md R8）
- [ ] T024 [US2] 跑全部测试和构建；T003、T004 必须通过；按 quickstart.md 第 2 节 2.6–2.7 实测，结果记进 `specs/001-company-profiles-multilingual/验收记录.md`

**检查点**：用户故事 1、2 都单独可用。通知主会话派 astra 审查这一段改动

---

## 第 5 阶段：收尾与真实验收

- [ ] T025 真实翻译实测（会调用翻译服务、花翻译次数，不发消息）：按 quickstart.md 第 3 节做完 1–7 步，样张存到 `output/001-样张/`，比对结果记进验收记录（SC-003、SC-004、SC-005、SC-009）
- [ ] T026 用线上备份演练升级（只读线上备份，写本机隔离库）：按 quickstart.md 第 4 节。备份要 Yuri 或维护服务器的人提供，主会话负责去问；拿不到就按第 6 步退一步做并如实写明（SC-007）
- [ ] T027 [P] 更新文档：`docs/USER-GUIDE.md`（不用登录、选择公司、公司资料、语言选择）、`docs/STATUS.md`、`docs/TRADE-DOCUMENTS.md`、`docs/待定事项清单.md` 里已做的条目；不改 `docs/OPERATIONS.md`
- [ ] T028 [P] 把这一期新踩的操作坑写进 `AGENTS.md`
- [ ] T029 按 quickstart.md 把 SC-001 至 SC-009 逐条核对一遍，在验收记录里每条写“通过/没通过/没测及原因”
- [ ] T030 上线：主会话在本会话里问 Yuri；由 Yuri 本人推送发布分支；上线后主会话只读核对线上网页（下载首页脚本确认有“选择公司”，无痕窗口不登录能进，原有订单都在）；在 `spec.md` 状态里写“已验收（日期）”

---

## 先后关系

- **准备（第 1 阶段）**：马上可以开始
- **基础（第 2 阶段）**：依赖准备；挡住所有用户故事
- **用户故事 1（第 3 阶段）**：依赖基础。内部顺序 T007 → T008 → T009 → T010 → T011 → T012 → T013 → T014
- **用户故事 2（第 4 阶段）**：依赖用户故事 1（公司资料里的英文名称、默认语言和版式）。内部顺序 T015 → T016 → T017 → T018 → T019 → T021 → T023 → T024；T020、T022 可以穿插
- **收尾（第 5 阶段）**：依赖两个故事都完成并审查通过

## 派活说明

- Yuri 2026-11-13 定：这一期的代码由新开的 Opus 5.5 中强度会话写，一个会话按顺序做完，不派 Codex。
- 改了代码的都由主会话用 `agent run <任务号> review` 派 astra 在干净上下文里审一轮；真实问题退回最多 3 次。
- 不用 `/speckit-implement`。
- 写代码的会话不推送、不切换分支；本机提交用具体路径添加，不带上别的会话没提交的改动。
- T026 要的线上备份和 T030 的上线由主会话在本会话里问 Yuri。
