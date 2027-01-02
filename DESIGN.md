# DESIGN.md — 外贸成交与单证中枢（Vela）视觉宪法（方案 B · Linear 极简克制版）

> 本文件与 `AGENTS.md`、`PRODUCT.md` 并列，是项目前端视觉与信息架构的**唯一真源**。所有前端改动开工前必读，重大界面改动须按 [docs/styleguide/ux-review-rubric.md](docs/styleguide/ux-review-rubric.md)、`calm-ui` 与 `web-design-guidelines` 完成自查。

---

## 0. 最高原则

**避免不必要的次要标签和描述，让布局自己来说明。**

- 靠字阶、字重、对齐、`1px` 细线与 `8px` 网格留白建立秩序，不靠大块彩色胶囊、解释性副标题、操作教程旁白、套娃卡片或渐变装饰。
- 97% 画面保持黑白灰单色中性，只保留 1 个主强调色（浅色 `#2563eb` / 深色 `#60a5fa`），0 渐变、0 嵌套卡片、0 装饰性 Emoji。

---

## 1. 美学定位与参考基因

- **定位**：克制、高密、高信任感的外贸工作台与单证中枢（高频处理多渠道沟通、客户跟进与行程纪要、主动获客、五联单证与多公司模板，并支持 `/share/:token` 只读分享）。
- **参考基因**：
  - **Linear**（极简黑白灰高对比层级、`48px` 页头基准线、`32×32` 紧凑线框图标按钮、主导航当前项用蓝底白色线性图标，二级菜单保留线性图标。标题图标居左，功能动作居右、`6px` 语义色点替代彩底胶囊、静默克制的表单与底栏）；
  - **Stripe / Vercel**（高精度 `tabular-nums` 右对齐金额排版、`1px` 细线分隔、正式纸质单据严肃感）；
  - **Orca / Paseo**（极简高对比单色无字母纯图形 **Vela 双弧风帆** 标志，裸标呈现、无渐变、深浅色自动反相）。

---

## 2. 色彩预算（Linear 97% 单色中性 × 唯一主强调色）

全站 **97% 画面保持中性白、冷灰与深炭黑**，品牌蓝用于每屏至多一个实心主按钮、键盘焦点、当前选中项和未读点，真实风险与状态优先使用 **`6px` 语义色点 + 清晰文字** 表达，仅在必要处保留低饱和语义软底。

| 角色 | Token | 浅色值（默认） | 深色值 | 严格使用边界 |
| :--- | :--- | :--- | :--- | :--- |
| 画布 / 侧栏底色 | `--bg` / `--side-bg` | `#fafafa` / `#fafafa` | `#0d1016` / `#11141a` | 整体画布、左侧导航轨 |
| 内容主面 | `--surface` | `#ffffff` | `#141820` | 主工作区面板、表格、设置横带、弹窗、纸张 |
| 次级底面 / 行悬停 | `--surface-2` / `--surface-hover` | `#f4f4f5` / `#f5f5f7` | `#1b202b` / `#1d222e` | 表头底、分段控件底、行悬停、气泡底 |
| 纸张外衬底 | `--paper-stage` | `#f2f3f5` | `#090b0f` | 居中文档纸面、资料库（产品库/术语/企业知识库）、设置中心、订单表单、报价分享与预览桌布底 |
| 轻悬浮 / 强悬浮 | `--fill` / `--fill-2` | `rgba(17,17,19,.04)` / `.075` | `rgba(255,255,255,.05)` / `.09` | 侧栏悬停、轻按钮悬停 |
| 导航激活底与字 | `--nav-active-bg` / `--nav-active-ink` | `--brand-soft` / `--brand-hover` | `--brand-soft` / `--brand-hover` | 主、次导航当前行，主图标使用 `--brand-btn-bg` 与 `--brand-btn-fg` |
| 细分割线 / 强边框 | `--sep` / `--sep-strong` | `#eaeaea` / `#d4d4d8` | `#222733` / `#343c4d` | 所有 `1px` 结构分隔线、输入框与次按钮描边 |
| 主文字 | `--ink` | `#111113` | `#f4f5f7` | 客户名、金额、正文、标题（对比度 ≥ 14:1） |
| 次文字 | `--ink-2` | `#52525b` | `#adb6c4` | 导航项、次级标签、正文辅助（对比度 ≥ 7.0:1） |
| 弱文字 | `--muted` | `#666670` | `#848e9f` | 时间、表头、占位提示（**严禁浅于 4.5:1**） |
| 唯一主强调色 | `--brand` / `--brand-btn-bg` | `#2563eb` / `#2563eb` | `#60a5fa` / `#2563eb` | 每屏最多 1 个实心主按钮、焦点环、激活图标、未读点 |
| 风险红 | `--danger` | `#dc2626` | `#f87171` | 仅限超单价上限、冲突、逾期失联、删除/丢弃警告 |
| 预警琥珀 | `--warn` | `#b45309` | `#fbbf24` | 仅限待处理/到期提醒、缺项核对 |
| 达标绿 | `--ok` | `#15803d` | `#4ade80` | 仅限已成交、已核实、已连接、已保存状态 |

分段按钮保持 `--surface` 底色，用 1px 品牌蓝边框和蓝字标出选中项。筛选项另铺 `--brand-soft`。页签用蓝字和 2px 蓝色底线。选中与键盘聚焦分别可辨，切换时尺寸不变。

**按场景分层色彩策略**：
- **报价单证 / 设置 / 全局导航骨架**：维持 97% Linear 单色黑白灰 + 唯一蓝主强调色，零无意义装饰色块；
- **商机看板 / CRM 表格 / 聊天右栏客户区**：针对高频多维业务扫描，统一复用 [src/styles/theme/semantic-palette.css](src/styles/theme/semantic-palette.css) 的 9 套深浅成对低饱和语义柔彩胶囊（`--tone-*-bg` / `--tone-*-ink` / `--tone-*-bar` / `--tone-*-track` / `--tone-*-border`）与唯一语义解析器 `resolveSemanticTagTone`，保证跨页**同标签同色**（急办：必回 `rose` / 今日到期与超期 `amber` / 沉默 `violet`；档位：A `amber` / B `sky` / C `emerald`；渠道：WhatsApp `emerald` / Meta `sky` / Zalo `teal`；体量与角色：大单 `orange` / 中单 `amber` / 经销商 `indigo` / 零售商 `violet`；6 阶段轨道：S1 `sky` / S2 `indigo` / S3 `violet` / S4 `orange` / S5 `rose` / 已成交 `emerald`）。

**全局色彩禁令**：
- 禁止渐变背景或渐变文字 Logo；
- 禁止卡片套卡片与无业务语义的装饰性色块；
- 禁止在非色板 CSS 文件中硬编码新 hex 色值，所有色值必须走 [src/styles/theme/tokens.css](src/styles/theme/tokens.css) 与 [src/styles/theme/semantic-palette.css](src/styles/theme/semantic-palette.css)（深浅色成对维护）；
- 禁止 `✦ / ✨ / 🚀` 等装饰性 Emoji，内部功能图标统一采用 `1.5px` 线性 SVG 系统。

---

## 3. 字体、4 档字阶与 8px 间距网格

- **无衬线正文字体**：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`
- **单据编号 / 代码字体**：`ui-monospace, "SF Mono", Menlo, Consolas, monospace`
- **全站字阶**（常规 4 档 + 1 项经批准 KPI 特例）：
  1. `28px`（`--fs-28`，`600` / `-0.03em`）：**严格仅用于** BI 经营分析与获客概览核心 KPI 主数字及回复率，其余正文、标题与卡片仍严格守 `20/16/14/12px`
  2. `20px`（`--fs-20`，`600` / `-0.02em`）：仪表盘次级核心指标大数字、关键页主标题
  3. `16px`（`--fs-16`，`600` / `-0.02em`）：标准页面页头标题、分组标题
  4. `14px`（`--fs-14`，`400–600`）：正文、导航主项、表格主数据、表单与对话正文
  5. `12px`（`--fs-12`，`400–600`）：表头、次级按钮、时间戳、树形子项、计数与状态点文字
- **金融与外贸数字铁律**：所有金额、瓦数、数量、汇率、合计列与计数角标必须 **右对齐 + `font-variant-numeric: tabular-nums`**。
- **严格 `8px` 间距网格**：页面与区块间距一律取 `8 / 16 / 24 / 32px`（`--sp-1` 到 `--sp-4`），微调对齐仅在控件内部（如 `2px / 4px`）使用。

---

## 4. 图标系统、空/错误态线稿与控件几何

1. **统一 `1.5px` 线性 SVG 图标系统（[src/shared/LinearIcons.tsx](src/shared/LinearIcons.tsx)）**：
   - 全套图标基于 `24×24` 视口、`stroke="currentColor"`、`strokeWidth="1.5"`、`strokeLinecap="round"`、`strokeLinejoin="round"`，深浅色自动反相。
   - **一级导航图标（`16×16`）**：概览网格、多渠道对话、雷达获客、客户群体、行程坐标日历、会议纪要本、五联单证、AI 节点、资料库书籍、外贸知识库指南针、设置齿轮。
   - **二级渠道与工具栏微图标（`14×14` / `16×16`）**：邮件、电话、WhatsApp、Zalo、Meta、双语翻译、左/右停靠、停靠切换、6 点竖向拖拽手柄（`10×16`）、搜索、复制、保存、关闭、展开。
   - **三级空态 / 错误态线稿徽章（`56×56`）**：收件托盘（`EmptyTrayEmblem`）、行程路线日历（`EmptyCalendarEmblem`）、极简告警圆环（`ErrorEmblem`），仅在关键锚点点缀 1 枚单色圆点，统一接入 [src/shared/ui.tsx](src/shared/ui.tsx) 的 `Empty` 与 [src/shared/ErrorBoundary.tsx](src/shared/ErrorBoundary.tsx)。
   - **外部第三方渠道品牌 Logo 白名单（[src/shared/PlatformBrandLogos.tsx](src/shared/PlatformBrandLogos.tsx)）**：仅限聊天左侧 Orbit 账号轨与渠道授权入口允许渲染官方品牌彩色 SVG 标识——WhatsApp（`#25D366`）、Zalo（`#0068FF`）、Meta（`#0081FB`），单默认主账号居中裸标呈现（不加 `主` 字角标），多账号或自定义别名仅在右下角展示 1–2 字微角标，与右上未读角标、左下在线状态点四角零重叠；站内其余所有功能图标严格保持 `1.5px` 单色线性。
2. **双平面上限与阴影纪律**：
   - 全站最多 **2 层平面**（`--bg` / `--side-bg` 画布底 + `--surface` 主工作面）。严禁卡片套卡片；同平面内用 `1px solid var(--sep)` 分割线与 `16–24px` 留白分组。
   - 阴影仅留给弹窗、悬浮菜单（`--shadow-pop`）、居中文档/表单纸面（`--paper-shadow`）与正式纸张预览（`--shadow-paper`）。
3. **统一基准尺寸**：
   - 页头与侧栏顶条基准线：`48px`（`--head-h`）；桌面 Electron 无边框顶栏 `36px`；
   - 常规按钮、输入框、筛选条与 `32×32` 紧凑线框图标次按钮（`IconBtn compact`）：`32px`（`--ctrl-h`）；
   - 侧栏展开宽 `216px`（`--sidebar-w`），折叠图标轨宽 `54px`（`--sidebar-collapsed-w`）；
   - 全局停靠 Bot 侧栏默认宽 `312px`（双击拖拽条复位 `312px`，拖拽范围 `260–520px`），采用 `1px` 竖线 + 6 点拖拽手柄。
   - 控件圆角：`4px`（`--r-sm`）用于按钮/输入框/导航行，`6px`（`--r-md`）用于面板/弹窗/气泡，`2px` 用于纸张预览。
4. **多栏并发退让规则**：当业务页含次级抽屉/双栏且同时展开全局 `312px` Bot 侧栏时，在 `≤1440px` 视口下自动收起次级抽屉或切换单栏，确保 `1440px` / `1280px` / `390px` 零横向溢出。

---

## 5. 去 AI 味黑名单与界面零旁白铁律

1. **禁止装饰性 Emoji / 伪 AI 图标**（`✦ / ✨ / 🚀` 等）与渐变方块 Logo，品牌区统一使用无字母单色纯图形 **Vela 双弧风帆**（[src/shared/BrandMark.tsx](src/shared/BrandMark.tsx)）。
2. **禁止表单冗余说明与双重标题**：必填统一用单 `*` + `aria-required`，低频字段默认折叠，不叠放带框重复标题。
3. **禁止假大空可视化装饰图**与无业务意义的动画循环；无真实数据时留白或展示极简空态线稿，绝不编造数字。
4. **禁止技术黑话**：面向外贸业务员与老板，不暴露“接口、JSON、字段、同步异常”等研发词。
5. **禁止标题旁白与操作教程注释**：靠清晰布局与控件标签自明；非显性业务后果收进紧凑 `?` 悬浮提示（`HelpTip`）。
6. **禁止窄侧栏常驻示例药丸与重复对象灰带**：`312px` 窄侧栏不常驻固定提示词药丸；聊天页不重复叠放顶部上下文灰带。
7. **禁止伪造自动外发动作**：开发信全界面零自动外发按钮，明确区分「保存草稿」「复制邮件」与「登记已手工联系」。

---

## 6. 核心导航骨架定型（收口 `5 主线 + 3 工具 + 底部实用栏`）

1. **全局导航壳层（`216px` 展开 / `54px` 图标轨 / `390px` 移动抽屉）**：
   - 桌面端无独立全局顶栏，公司切换器与侧栏折叠钮内聚在侧栏顶部 `48px` 区；移动端（`≤760px`）保留紧凑 `AppTopbar` 触发条与滑出抽屉；Electron 桌面端使用 `36px` 无边框标题栏（[src/shared/DesktopTitlebar.tsx](src/shared/DesktopTitlebar.tsx)）。
   - **主作业区（5）**：
     - `概览`（`/`、`/overview`）：单页直达
     - `聊天 ⌄`（`/chat`）：展开为 `WhatsApp`、 `Zalo`、`Meta Business`
     - `获客`（`/prospecting`）：单入口直达，`openAccess` 模式下隐藏
     - `客户 ⌄`（`/customers`）：展开收编 `客户列表`（`/customers`）与 `行程与纪要`（`/itineraries`），保留 `/itineraries` 全部深链零断链
     - `订单 ⌄`（`/records`）：展开为 `全部订单`（`/records`）、`新建订单`（`/orders/new`）、`模板管理`（`/orders/templates`）；进入活动订单 `/orders/:id/...` 时自动挂载可折叠多级订单与五联单据分支
   - **细线分隔（`1px solid var(--sep)`）**
   - **工具与扩展区（3）**：
     - `Bots`（`/bots`）：单入口直达，含待核对计数，`openAccess` 模式下隐藏
     - `资料库 ⌄`（`/library`）：展开为 `产品库`（`/library`）、`术语和译法`（`/glossary`）、`企业知识库`（`/knowledge`，保持原路由与业务逻辑零改动，仅与通用外贸手册文案区分）
     - `外贸知识库 ⌄`（`/trade-guide/:section/:slug?`）：位于 `资料库` 下方，使用 `1.5px` 线性指南针图标（`LinearCompassIcon`），展开 4 个互斥板块 `外贸入门`（`intro`）、`外贸流程`（`workflow`）、`外贸营销`（`marketing`）、`外贸销售`（`sales`），`openAccess` 模式下隐藏且路由重定向回 `/`；页内采用三栏文档工作台（`48px` 顶栏含「仅看话术 (N)」开关与全局 Bot 唯一入口、`228px` 检索与文档列、`68ch` 居中正文、`198px` 滚动高亮 TOC），`≤1440px` 并发展开 `312px` Bot 侧栏时自动收起 TOC 为顶栏「大纲」下拉，继续变窄再折文档列为「目录」下拉，全场景零横向溢出
   - **底部实用栏（单行紧凑底栏）**：
     - 左侧：单色首字母头像 + 当前账号名；
     - 右侧：紧凑线性图标按钮——`设置`（点击在桌面端弹出 `position: fixed` 设置浮层菜单，移动端直达 `/settings`；同时 `/settings` 页内提供清晰分段标签切换 `公司资料 / 成员 / AI 提供商账号 / MCP 服务器 / 桌面与托盘`）与退出登录（非独立/免登录模式显示）。
   - **折叠态（`54px` 图标轨）**：点击分组图标弹出 `position: fixed` 悬浮子菜单（`.sb-popover`），视口自动钳制不裁切，且在桌面端自动避让聊天子视图。
   - **向后兼容**：`/overview`、`/chat`、`/prospecting`、`/customers`、`/itineraries`、`/records`、`/orders/*`、`/bots`、`/library`、`/glossary`、`/knowledge`、`/trade-guide/*`、`/settings`、`/share/:token` 全部直达不断链。
2. **全局停靠 Bot 侧栏（全站唯一入口）**：
   - Electron 放 36px 顶栏最右端，Web 桌面端放页头最右端，移动端放 `AppTopbar` 右侧；默认宽 `312px`、支持左/右停靠切换与 6 点拖拽手柄调宽（双击复位 `312px`）；`openAccess` 与 `/share/:token` 彻底隐藏。

---

## 7. 唯一代码真源与决策树

- **样式 Token 与公共层**：[src/styles/theme/tokens.css](src/styles/theme/tokens.css)（深浅色成对唯一真源）、[src/styles/index.css](src/styles/index.css)、[src/styles/theme/controls.css](src/styles/theme/controls.css)、[src/styles/theme/shell.css](src/styles/theme/shell.css)、[src/styles/theme/global-bot.css](src/styles/theme/global-bot.css)。
- **公共组件与图标唯一真源**：[src/shared/LinearIcons.tsx](src/shared/LinearIcons.tsx)、[src/shared/ui.tsx](src/shared/ui.tsx)、[src/shared/BrandMark.tsx](src/shared/BrandMark.tsx)、[src/shared/SettingsFrame.tsx](src/shared/SettingsFrame.tsx)、[src/shared/ProviderModelPicker.tsx](src/shared/ProviderModelPicker.tsx)、[src/shared/DesktopTitlebar.tsx](src/shared/DesktopTitlebar.tsx)。
- **文档未覆盖时的 4 步决策树**：
  1. 先查相邻模块，复用同域布局与交互语义；
  2. 再查 `src/shared/ui.tsx` 与 `src/shared/LinearIcons.tsx` 是否已有现成原语；
  3. 颜色与间距唯一取自 `src/styles/theme/tokens.css`，新增 Token 同步补齐浅色与深色值；
  4. 仍无依据时先确认再新增视觉模式。

---

## 8. 验收闭环

- **第一关（机械防漂移棘轮）**：`npm run check:design`、`npm run check:boundaries`、`npm run check:changed` 零告警，自动拦截未定义 CSS Token、非色板硬编码 hex、死 CSS 类增量、超大文件膨胀与装饰性 Emoji。
- **第二关（编译与单测）**：`npm run lint`、`npm run build`、`npm run desktop:build` 与定向单测全绿。
- **第三关（浏览器几何与多端回归）**：`npm run test:browser` 全绿，覆盖 `5+2+bottom` 导航秩序、折叠 `54px` 悬浮子菜单、经由 `客户 → 行程与纪要` 直达 `/itineraries`、全局 `312px` Bot 侧栏停靠与退让，以及 `1440px` / `1280px` / `390px` 深浅色 0 横向溢出。
