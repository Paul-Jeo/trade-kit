# PDF 生成与排版说明

单据范围和兼容规则见[现行需求](REQUIREMENTS.md)。本文说明如何运行渲染服务和检查版式。

## 现在怎么生成

- 在“预览与导出”或左侧按阶段打开单据。预览图由待下载的 PDF 生成。
- 内容改动并保存后，预览会自动更新；更新完成前不能下载旧版。
- 普通单据按语言分别生成，销售合同将中文和所选外文排在同一份 PDF 中。文件名与语言选择规则见[渲染服务](../server/render-service.ts)和[使用说明](USER-GUIDE.md)。
- PDF 由服务器上单独的生成程序排队处理，数据保存在 PostgreSQL；每次生成的文件都留在“历史 PDF”里，改订单不会覆盖已生成的文件。任务约定见 [JOBS-API.md](JOBS-API.md)。
- 在“设置 → 模板管理”选择本公司模板。订单可指定单份单据的模板，已有订单优先使用保存时的版式。

## 字体

仓库与桌面安装包**零内置字体（0 MB）**。[system_fonts.py](../server/pdf/system_fonts.py) 依据 [style-reference.json](../server/pdf/style-reference.json) 按运行平台自动探测系统字体，并支持通过环境变量覆盖：

| 用途 | 环境变量（可选覆盖） | 自动探测默认（Win / macOS / Linux） |
| --- | --- | --- |
| 中文正文 / 粗体 | `QUOTE_FONT_ZH`、`QUOTE_FONT_ZH_BOLD` | 微软雅黑 / 黑体（Win）、STHeiti / PingFang（macOS）、Noto Sans CJK（Linux） |
| 拉丁、数字、越南文 | `QUOTE_FONT_LATIN`、`QUOTE_FONT_LATIN_BOLD` | Arial / Calibri（Win）、Arial / Helvetica（macOS）、DejaVu / Liberation Sans（Linux） |
| “正式”版式的宋体标题与合计 | `QUOTE_FONT_ZH_SERIF`、`QUOTE_FONT_LATIN_SERIF` | SimSun / Times New Roman（Win）、Songti / Times New Roman（macOS）；缺失时自动回退为中文粗体、拉丁粗体 |

- 必需的系统字体缺失时直接报错，不会悄悄换字体；Linux 裸容器由 `Dockerfile` 安装 `fonts-noto-cjk`，CI 由 `ci.yml` 安装轻量字体并设置 `QUOTE_FONT_*`。
- ReportLab 读不了 CFF 格式的中文字体，Linux/容器必须提供 TrueType/TTC 字体。
- 中文字体缺少部分越南文字母（如 ả、ố）。中文 PDF 里含越南文字母的拉丁短语改用拉丁字体，不含越南文字母的内容排版不变。

## 排版规则

下面的规则从旧报价单（东明经典版式）开始沿用，产品表在五份单据里共用。旧的多方案报价单 PDF 输出必须逐字节不变。

沿用 baojia-biao-chuli 的 dongming-blue-1.2.0 视觉参考：双栏抬头、蓝色章节条、一至三段正文、浅蓝合计区、红色总额。项目使用独立适配器，没有改动技能原渲染器，也没有直接套用其 USD 专用数据契约。

- 字段少时按纸张宽度排表；字段多时保留基础计价列在核心表，自定义字段顺序分组；每组重复序号和产品名称，保留全部已填内容，省略没有内容的扩展组。
- 普通产品行尽量保持完整；超长规格展开为产品下方全宽续段，跨页保留产品身份。表头重复，页脚显示真实页数。
- 合计只在所属方案末尾出现一次；常规费用和合计与最后一条明细共同分页，避免孤立总额。
- 空图片栏、空规格和全空新增列省略；无客户信息时不预留整块空白。单个未命名方案不显示占位标题。
- 支持 A4 纵/横向及现有单币种规则。普通新增数字列仅展示。金额在 Python 使用 Decimal 复算。

## 开发运行

使用 Node.js 24 和 [Python 依赖清单](../server/pdf/requirements.txt)。内置网页模板需要 Chrome 或 Chromium，Excel 和 Word 转换需要 LibreOffice。可以用 `QUOTE_CHROME` 和 `QUOTE_SOFFICE` 指定程序路径。

按[本地运行](../README.md#本地运行)安装 Python 依赖并设置 `QUOTE_PYTHON`，开发服务和自动化测试共用这一环境。

macOS 默认使用系统 STHeiti Light/Medium 和 Arial/Arial Bold 字体。其他环境需提供许可允许嵌入的中文与拉丁字体，通过 QUOTE_FONT_ZH、QUOTE_FONT_ZH_BOLD、QUOTE_FONT_LATIN、QUOTE_FONT_LATIN_BOLD 指定文件路径；没有字体时明确报错。

`npm run preview` 也加载本机 PDF 服务。仅部署 dist 静态文件无法生成 PDF。正式运行用 `npm start` 或容器，见[部署说明](SERVER-DEPLOYMENT.md)。可用 `"$QUOTE_PYTHON" server/pdf/render.py out.pdf < data.json` 渲染单份 PDF。

## 回归

```sh
LC_ALL=en_US.UTF-8 npm run verify
node --experimental-strip-types tests/pdf/fixtures.ts
"$QUOTE_PYTHON" tests/pdf/check.py
```

测试输出在 tmp/pdfs/regression。文字检查之外必须逐页查看 page-N.png；检查产品身份、表头、图片、合计、条款与页码。测试图片 tests/pdf/assets/qa-reference-bottle.jpg 复制自技能 QA 参考素材，仅用于开发测试，不会自动加入用户报价。

## 修订记录

以下是旧报价单阶段的修订记录，保留作参考。

### 编号与表头（2026-10-12 修订）

用户填写报价编号，不再填写报价名称。文件名：报价单_<报价编号>_中文版.pdf；修订仍记录在文件元数据及页脚。产品型号独立列。数量/单价单位统一放表头，数据格不重复；不同单位的连续产品分别成表，保持产品顺序。

自动预览请求会合并同一份内容的进行中请求，防止页面重复挂载引发重复任务；离开页面后的旧结果不再写入界面。失败时显示原因并提供重试。

### 1.2 排版修订（2026-10-12）

- 完全相同的整个条款块（含贸易条款和行顺序）合并，并明确适用方案；部分相同或顺序不同的内容保留原方案完整条款。
- 方案补充字段置于所属方案合计前，以“方案名｜字段：值”明确归属。费用名称保留原文，同行表明固定费用，避免重复追加另收。
- 客户/贸易信息与编号/日期/币种分语义双栏；无左栏内容时收起该栏。长字段允许续页，图片标签和图片同页。
- 数字使用 Arial，合计 Arial Bold 14.3 pt；表头居中、数字右对齐；标题两侧细线恢复。普通表格行上下留白从 6 pt 调整为 4 pt，字号不缩小。
- 浏览器原 demo 修订 12 从两页变为一页，输入未修改，合计仍为 1,800.00 / 6,450.00 USD。代码版本不改变旧 PDF 文件。

本轮修改对象为实际 PDF 渲染器，填单侧的小幅 HTML 排版参考仍不承诺与实际 PDF 像素一致。
