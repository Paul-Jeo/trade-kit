<h1 align="center">
  <a href="https://github.com/Paul-Jeo/trade-kit"><img src="./desktop/assets/icon.svg" alt="Vela" width="60" valign="middle" /></a>&nbsp; Vela (trade-kit)
</h1>

<p align="center">
  <strong>ACRM — 为全球外贸而生的 AI-Native 全流程智能体操作系统</strong><br />
  <sub>从「内容选题 → 投流诊断 → 主动获客 → 多渠道译聊 → AI-Native CRM → 六语五联单」，让 Agent 跑通外贸 0→1→100 完整商业闭环</sub>
</p>

<p align="center">
  <a href="https://github.com/Paul-Jeo/Vela/releases/latest"><img src="https://img.shields.io/github/v/release/Paul-Jeo/Vela?style=flat&amp;color=2563eb&amp;label=Vela%20Release" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/Category-ACRM%20(Agent--Driven%20CRM)-7c3aed?style=flat" alt="Category: ACRM" />
  <img src="https://img.shields.io/badge/Foundation-AI--Native-0ea5e9?style=flat" alt="Foundation: AI-Native" />
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Web-334155?style=flat" alt="macOS | Windows | Web" />
</p>

<p align="center">
  <a href="https://github.com/Paul-Jeo/Vela/releases/latest"><ins>下载桌面安装包</ins></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/Paul-Jeo/Vela"><ins>开放 Skills 与发行仓 →</ins></a>
  &nbsp;·&nbsp;
  <a href="SPEC.md"><ins>一页规格</ins></a>
  &nbsp;·&nbsp;
  <a href="docs/README.md"><ins>模块导航</ins></a>
  &nbsp;·&nbsp;
  <a href="docs/DEVELOPMENT.md"><ins>开发手册</ins></a>
</p>

---

## 为什么是 ACRM？为什么「传统 SaaS 派做 AI」走不到终局？

今天市面上的外贸 AI 工具，绝大多数仍然是 **传统 SaaS 厂商在旧表单壳子上外挂 AI 按钮**——底座还是固定的表单与割裂的菜单，AI 只能帮你写段开发信、翻段话术，既进不去你的浏览器后台诊断投流，也打不通从流量获客到成单交付的整条链路。

**Vela 从第一行代码起就是 AI-Native 底座。**
我们定义并落地 **ACRM（Agent-Driven CRM）** 新范式：底层不是死板的 SaaS 表单，而是 **多 Agent 运行时 + 可控智能体浏览器（Vela Browser）+ 开放外贸 Skills + 本地业务数据引擎**。因此，从今天的「找客 / 译聊 / CRM / 五联单」，到明天的「浏览器自动化分析投流、追踪社媒做爆款选题、多渠道自主协同」，所有能力都长在同一棵 AI-Native 树上，共享同一份真实商机数据。

| 对比维度 | 传统外贸 SaaS | SaaS 派做 AI（外挂 Copilot） | **Vela · ACRM（AI-Native 底座）** |
| :--- | :--- | :--- | :--- |
| **架构基因** | 人填表、人点按钮、人搬运数据 | 旧 SaaS 表单 + 大模型聊天侧栏 / 写信按钮 | **Agent-First 运行时**：原生宿主多模型 Agent + 智能体浏览器 + MCP + Skills |
| **全流程边界** | 只管 CRM 或只管单证，上下游彻底割裂 | 单点生成文案，业务员仍要在 5 个软件间复制粘贴 | **0→1→100 端到端闭环**：规划并贯通「选题 → 投流 → 获客 → 译聊 → CRM → 五联单」 |
| **跨平台延展力** | 等官方接 API，永远慢半拍且受限 | 被锁在固定 SaaS 菜单里，无法跨站执行 | **浏览器自动化 + 开放 Skill 积木**：天然可延伸至 Meta/Google 投流分析、社媒选题、查船期等跨站动作 |
| **结果交付方式** | 手工逐项录入与核对 | 吐一段文本，靠人手动粘回表单 | **结果直达业务页**：自动落进客户档案（一键撤销）、订单草稿与原聊天框，仅外发与导出由人拍板 |
| **模型与数据主权** | 数据锁在云端 SaaS | 强绑平台高价 AI 套餐，按席位/字数收费 | **Bring Your Own Agent + 本地优先**：直连你自己的 Codex / Antigravity / Claude Code / DeepSeek / GLM / Kimi |

---

## 0 → 1 → 100 端到端外贸全流程蓝图

外贸从来不是割裂的「投流」「聊天」「建档」或「做报价单」，而是一条首尾相接的增长飞轮：

```text
[00 社媒爆款选题] ──▶ [01 自动化投流诊断] ──▶ [02 主动获客与背调] ──▶ [03 多渠道实时译聊] ──▶ [04 零录入 CRM] ──▶ [05 一单五联与交付]
  (Roadmap)               (Roadmap)                  (Live)                  (Live)                (Live)             (Live + Roadmap)
       ▲                                                                                                                      │
       └──────────────────────── ↻ 真实高意向客户画像 & 成单数据反向喂给前端选题与投流 ─────────────────────────────────────────┘
```

本仓库为 **Vela 核心源码仓**（React + TypeScript + Vite 前端、Fastify + PostgreSQL 17 后端、Electron 桌面端与独立 PDF/翻译工作进程）。以下清晰区分 **已上线（Live）** 与 **规划演进（Roadmap）**：

### 00 · 内容洞察与爆款选题 `Roadmap`
- **海外社媒趋势巡检**：借助 Vela Browser 自动化追踪 Facebook / TikTok / YouTube / LinkedIn 行业标杆账号与高互动评论区，提取买家真实痛点。
- **从成交反推选题库**：结合 CRM 中高频询盘问题与产品核心卖点，自动产出差异化选题、多语种短视频脚本与社媒内容日历。
- **工厂/品牌知识库对齐**：紧扣企业真实产能、授权认证与实拍素材，告别假大空的通用 AI 文案。

### 01 · 浏览器自动化投流诊断与归因 `Roadmap`
- **无 API 束缚的投流巡检**：依托 Vela Browser 持久登录态直读 Meta Ads / Google Ads 广告后台，自动输出多市场消耗、CPL、CTR 与版位诊断报告。
- **打通「投流 ↔ CRM」数据断层**：将后端 CRM 的客户真实分级（A/B 级真经销商 vs 廉价冷表）反哺至前端广告系列，精准识别真正带来大单的素材与受众。
- **策略建议 + 人工拍板**：Agent 输出预算调整、止损与新素材测试方案，涉及真金白银的后台改动坚持由人确认。

### 02 · 主动获客与四维证据背调 `Live`
- **市场研究与找客 7 互斥分桶**：独立获客域不污染正式 CRM，精准区分目标买家、同行并支持误杀捞回与 Maps 抽屉核验。
- **四维企业背调**：围绕企业身份、产品匹配、直接进口信号、联系渠道逐条取证（`已核 / 待核 / 冲突 / 未查到`），单条证据撤销自动级联重算。
- **8 类硬门禁开发信**：保留 AI 原稿与人工编辑 Diff，**零自动群发**；手工触达后自动按工作日排定 **+3 / +7 跟进提醒**，全局同步永久禁联（DNC）。

### 03 · 全球多渠道译聊与常驻 AI 协同 `Live`
- **内置智能体浏览器（Vela Browser）**：同屏直连 **WhatsApp、Meta Business、Zalo**（规划扩展 Email / LinkedIn / TikTok DM），持久登录态、双向实时翻译、客户时区感知与未回超时提醒。
- **全局右侧常驻 AI Bot**：任意页面带着当前业务上下文随时调动 AI 同事——查历史、给回复策略、直接填输入框。
- **沉默客户智能唤醒**：自动识别沉默高意向商机，按原语境生成激活草稿并**直接载入原单聊框**供核对发送。

### 04 · 零手工录入的 AI-Native CRM `Live`
- **增量读聊自动建档**：按水位线扫描授权会话，提炼规格、目的港、采购周期、商机阶段与 A/B/C/D 客户档位，每条结论锚定原话证据。
- **结果直达 + 一键撤销**：支持定时整理与概览「一键同步刷新」，直接落盘客户档案并留轻量快照，彻底告别审批弹窗中转。
- **经营全景看板**：7 阶段销售漏斗、待关注订单与客户推进节奏一屏掌控。

### 05 · 一单驱动六语种五联单与交付复盘 `Live + Roadmap`
- **聊天一键直出五联单（Live）**：单聊里一键生成/更新草稿，一份订单同源驱动 **报价单 / PI / 销售合同 / 商业发票 / 装箱单**，统一高精度计算零矛盾。
- **6 语种正式版式与按需 PDF（Live）**：支持 **中 / 越 / 英 / 西 / 德 / 法** 正式版式、多公司抬头与电子印章；手动点译省额度、按需预览下载 PDF、支持客户只读分享链接。
- **履约追踪与增长反哺（Roadmap）**：延伸至订舱物流节点追踪与复购提醒，并将成单客户画像自动回流至前端选题与投流。

---

## 演进路线图（Roadmap）

| 阶段 | 状态 | 核心里程碑 |
| :--- | :--- | :--- |
| **v1.0 – v1.1** | **已落地（Live）** | AI-Native 桌面端底座、BYOA 多 Agent 宿主、主动获客（7 分桶/四维背调/8 门禁）、WhatsApp/Meta/Zalo 译聊、直写可撤销 CRM、六语五联单引擎 |
| **v1.2** | **下一步（Next）** | **浏览器自动化投流诊断**：Vela Browser 直读 Meta / Google 广告后台，打通前端投流素材与后端 CRM 商机质量归因 |
| **v1.3** | **规划中（Planned）** | **社媒爆款选题引擎 & 多渠道扩展**：行业对标账号巡检、选题与脚本生成工作流，扩展 Email / LinkedIn / TikTok DM 渠道 |
| **v2.0** | **终局愿景（Vision）** | **多 Agent 自治外贸增长飞轮**：「选题官 + 投手 + 拓客官 + 销冠 + 单证官」协同运转，成单数据持续反哺获客，人只聚焦高价值谈判与拍板 |

---

## 快速体验与相关文档

- **终端用户直接下载桌面安装包（Windows / macOS）**：前往 [Paul-Jeo/Vela Releases](https://github.com/Paul-Jeo/Vela/releases/latest)（内嵌本地数据库与浏览器环境，开箱即用）。
- **核心规范与文档**：[一页规格](SPEC.md) · [现行需求](docs/REQUIREMENTS.md) · [使用说明](docs/USER-GUIDE.md) · [模块导航](docs/README.md) · [部署与恢复](docs/SERVER-DEPLOYMENT.md)

---

## 面向开发者与贡献者

### 开始一项改动

先读根目录 [SPEC.md](SPEC.md) 锁定范围、状态归属与不变量，再按 [AGENTS.md](AGENTS.md) 与本机 `orca-flow` 执行。[开发手册](docs/DEVELOPMENT.md)列出目录边界、保护测试与实跑步骤。

### 本地运行

准备 Node.js 24、PostgreSQL 17、Python 3 和中英文字体。模板预览还需要 Chrome 或 Chromium，处理 Excel 和 Word 需要 LibreOffice。配置见 [PDF 说明](docs/PDF.md)。

```sh
npm ci
python3 -m venv .local/venv
.local/venv/bin/python -m pip install -r server/pdf/requirements.txt
export QUOTE_PYTHON="$PWD/.local/venv/bin/python"
export QUOTE_PG_BIN="$(pg_config --bindir)"
node --env-file-if-exists=.env ops/local.mjs
```

以上命令在有 POSIX shell 的环境下使用。默认数据库由本地脚本在 `127.0.0.1:55432` 启动。已有专用开发库时，设置 `DATABASE_URL` 后运行 `npm run dev`。打开终端显示的本机地址，默认是 <http://127.0.0.1:5173/>。

默认免登录，首次打开先选公司。只有设置 `QUOTE_OPEN_ACCESS=0` 启用账号模式时，才需要在本机建立首位管理员，详见 [账号模式说明](docs/TEAM-API.md)。

### 开发与检查

- 组件用 `PascalCase.tsx`，Hook 用 `useXxx.ts`，其他业务模块用 `kebab-case.ts`。按业务归入对应目录，测试用 `*.test.ts`。
- 使用 UTF-8、LF 和两空格缩进，Python 用四空格。新增 TypeScript 代码用单引号和分号。类型使用 `import type` 或内联 `type`，直接导入实现模块。Node 加载的相对路径带文件扩展名。
- `npm run lint` 检查文档链接、导入边界和 PDF 缓存依赖。`npm run typecheck` 检查应用类型。本机日常开发优先使用 `npm run check:changed` 做变更定向快检，全量回归由云端并行 CI 执行；显式全量检查使用 `npm run verify`。

```sh
LC_ALL=en_US.UTF-8 npm run verify
```

PowerShell 中先执行 `$env:LC_ALL = 'en_US.UTF-8'`，再执行 `npm run verify`。运维测试在 Linux 上单独运行 `npm run test:ops`，浏览器回归运行 `npm run test:browser`。

### 代码审查与发布

[GitHub Actions](.github/workflows/ci.yml) 对 PR、主分支推送与手动触发运行 7 路并行门禁。提交者在 [PR 模板](.github/pull_request_template.md) 写明对应需求、验证结果、跳过项与回退方式。

服务器更新脚本跟踪 `main`。涉及数据库或容器配置时按 [部署说明](docs/SERVER-DEPLOYMENT.md) 处理。
