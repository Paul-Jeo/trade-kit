# PDF 改进专项独立验收

日期：2026-10-12。全部输入为明确虚构的开发数据，不代表真实订单。

## 验收边界

验收者仅新增 `tests/pdf/review-fixtures.ts`、`tests/pdf/review-check.py` 和本文档。验收者没有修改渲染器、应用、已有测试或依赖文件。没有提交、重置或发送业务文件。

检查器把生成器当作黑盒。期望值不导入渲染器函数，也不使用应用的金额或条款辅助函数。TypeScript 仅导入 `Quote` 类型。验收同时使用明确的总额字面值和 Python `Decimal` 独立复算。

共同条款采用保守规则：贸易条款、全部条款文本和原行顺序都相同，才要求合并。部分共同条款保留原方案的完整顺序。相同文本处于不同上下文时，保留各自方案归属。共同条款组可以列举适用方案，也可以明确说明适用于全部方案。

## 输入与运行

在项目根目录执行：

```sh
node --experimental-strip-types tests/pdf/review-fixtures.ts
/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3 tests/pdf/review-check.py
```

检查器默认使用当前 `server/pdf/render.py`。可替换生成器：

```sh
python3 tests/pdf/review-check.py --renderer /absolute/path/render.py
python3 tests/pdf/review-check.py --renderer /absolute/path/render.py --render-command 'python3 /absolute/path/render.py {target}'
```

兼容生成器应从 stdin 接收报价 JSON，向 `{target}` 写 PDF，并向 stdout 写 JSON manifest。参数不经过 shell。使用 `--render-command` 时，`--renderer` 应指向同一生成器文件，才能记录对应哈希。`--root` 可指定样例目录。`--no-render` 仅检查已有 PDF，不证明已有 PDF 来自当前文件哈希。

输入：`tmp/pdfs/review-acceptance/inputs/<场景>.json`。

独立期望：`tmp/pdfs/review-acceptance/expectations.json`。

输出：`tmp/pdfs/review-acceptance/<场景>/quote.pdf`、`page-N.png`、`text.txt`、`contact.jpg`。

汇总：`tmp/pdfs/review-acceptance/results.json`。终端日志：`tmp/pdfs/review-acceptance/check.log`。

## 专项场景

| 场景 | 独立期望 |
| --- | --- |
| demo-identical | 与 demo 同结构的两方案。5000 × 0.35 − 50 + 100 = 1800；20000 × 0.32 − 50 + 100 = 6450。相同条款集中展示且明确适用范围。仅方案 2 显示每箱瓶数 24。 |
| partial-terms | 包装和交期相同，配件不同。各方案保留全部条款及原顺序。 |
| context-terms | FOB/EXW 不同，包装验收/运输验收上下文不同。两处“由买方确认。”不误并。 |
| different-order | 文本相同但原条款顺序不同。各方案保持原顺序。 |
| single-unnamed | 单方案未命名。总额 1800，不新增“报价方案 1”占位标题。 |
| fee-labels | 保留“模具费（另收一次）”“样品费（另收）”“另收包装费”；不重复追加另收。普通打样费应有同行标签或明确的费用分组计费说明。费用 40 + 30 + 20 + 10，总额仍为 1800。 |
| empty-customer | 客户、联系人、电话、共同贸易条款均空。省略空客户标签和空左栏，保留编号、日期、币种。 |
| long-fields-images | 长客户名、联系人、地址、14 条全局补充、28 条方案 2 条款，以及全局/产品/方案 3 张图片。全文保留。图片标签不与图片跨页分离。方案字段保持归属。 |

## 自动检查

- 按方案检查数量、单价、明细金额、费用、折扣和合计。两个独立方案不能相加为 8250。
- 检查条款出现次数、原顺序和适用范围。检查器不把部分共同条款抽取作为通过条件。
- 检查客户和新增字段的完整文字。整页提取、表格单元格提取和按列提取互补，不因跨列交错而忽略缺字段。
- 检查总额使用 Latin Bold 字体。结果记录真实字体名、字号和页号。
- 检查每页文字、图片边界、正文与页脚间隔、真实页码及 PDF 与 manifest 哈希/页数一致。
- 检查输入费用名没有重复追加另收。检查方案补充字段有明确方案标识。
- 检查生成前后渲染器哈希。运行期间文件变化时，总体验收应失败，即使各场景检查通过。

页数不作为硬门槛。检查器不通过缩小字号、删内容或强塞一页来判定完成。所有页面仍需目检。

## 真实发现与检查器修正

首轮运行期间，另一会话继续修改渲染器，因此首轮输出不能归属于一个稳定版本。该轮没有作为最终通过证据。

长客户名和联系人曾触发文字完整性误报。核查时，整页文字把右栏的编号、日期插入了左栏长字段。去掉内部横线后，`pdfplumber.find_tables()` 在该页返回 0 个表格。按左栏裁剪提取后，两个字段都与输入完整匹配。检查器新增按列提取，仍要求完整字符串匹配，没有放宽为“出现部分关键词即可”。

费用状态可以通过“固定费用（另收）”分组标题表达，也可以用每行独立计费标签表达。检查器接受这两种明确表达，不要求系统再次把另收追加到业务名称中。

旧冻结版本 828fb6ef 的目检发现：长字段样例第 1 页底部保留“全局测试图片：”，对应图片从第 2 页开始。标签与图片分离是真实分页问题。检查器新增对应检查，不把客户文本提取误报与此问题混为一谈。该问题已由实现会话修复，最终复验见下节。

修复前冻结版本的全部 13 页均已查看完整 PNG。修复后的长字段 3 页再次查看完整 PNG，其他 7 组的最终 contact sheet 也已复核。最终样例未发现图片标签孤立、截断、页面外文字或金额字形异常。条款续页仍只重复章节标题；继续阅读可从前页判断归属，但独立阅读续页时，方案标识可以更明确。续页方案标识宜更明确，但不计为本轮自动失败。

## 最新运行状态

最后一次完整独立复验：**PASS**。8 组共 13 页全部通过。最后一次运行使用最终检查器，没有使用 `--no-render`。

生成前 SHA-256：`7039737e3328a2ce90b303dfb74753233469f45079907deceb0527a4d98e17d7`。

生成后及最后检查 SHA-256：`7039737e3328a2ce90b303dfb74753233469f45079907deceb0527a4d98e17d7`。两者相同，`rendererChangedDuringRun=false`。

| 场景 | 页数 | 自动结果 | PDF SHA-256 |
| --- | --- | --- | --- |
| demo-identical | 1 | PASS | `a99150901a8b16eab9326de058c4783f59ba5f3aef332fc1303aa5994392d391` |
| partial-terms | 2 | PASS | `87c9c8f14f37e2d6ab468782c5ef248474c87ff41eefa71e4c435bade669c489` |
| context-terms | 2 | PASS | `7da63b34ec9dcb1f6b7f79335a91220a54605cfa253074d3d0b9daac4fb29453` |
| different-order | 2 | PASS | `c1a590a65909ee793522316bbb89247af725695f1a3af3d97c86639d2fc2754b` |
| single-unnamed | 1 | PASS | `52a1ba9e98d632e572088ab422b1ea45b3be57e0361dd03303ba2c09441fb2e4` |
| fee-labels | 1 | PASS | `9ee234b4ca5dc4b75a69ef44ef58be0dd629d8ecebd807cab4c7fc261206a3b9` |
| empty-customer | 1 | PASS | `0213ad18b3a84d59f44ce9b47e72eac67ff01d25d4257785f900f0ba5262863f` |
| long-fields-images | 3 | PASS | `320767852b0ad15a94c7c4cee9844b31077d9d58d7aeb32c81bbb8708606cbf6` |

图片分页问题已解决。长字段场景第 1 页不再留下图片标签；第 2 页顶部同时显示“全局测试图片：”与图片。第 2 页的产品图片和方案 2 图片均与所属信息同页。第 3 页完整显示方案 2 的 28 条条款。最终 3 页的完整 PNG 已逐页复核。

客户名、联系人、地址及全部补充文字已完整核对。三个图片均存在且未越界。方案专属每箱瓶数 24 仅出现一次且明确归属方案 2。各方案金额、费用及折扣通过独立复算。总额实际字体为 `AAAAAA+Arial-BoldMT`，字号约 14.3 pt。全部页码和页边界检查通过。

结果日志和结构化回执在 `tmp/pdfs/review-acceptance/check.log` 与 `results.json`。最终长字段证据在 `tmp/pdfs/review-acceptance/long-fields-images/page-1.png`、`page-2.png`、`page-3.png`。验收者没有修改渲染器。本专项验收不等于浏览器下载验证、真实订单资料完整性核验或用户最终验收。
