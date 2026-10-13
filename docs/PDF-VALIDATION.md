# 中文 PDF 开发验收记录

前一节为 v1.0 历史记录；当前交付版本和哈希见文末 v1.1 复审。

日期：2026-10-12。渲染器：trade-kit-zh-1.0。范围：本机中文 PDF 最小闭环，无翻译 API。全部业务样例为虚构测试数据。

## 数据和界面验证

- 6 组样例共 13 页：single（单方案无名称）、unit（仅单价）、wide（12 个自定义字段）、landscape（横向 EUR）、long-row（95 段规格和 35 条条款）、multi（多产品、有图/无图、两方案、固定费用和折扣）。
- tests/pdf/check.py 检查页面文字边界、真实页码、产品名称/型号/规格/自定义文字完整性。6 组通过。
- 另用 Decimal 独立复算各订单方案总额并核对 PDF 可提取文字；检查字体描述符含嵌入字体数据，6 组通过。
- npm test 11 项通过；npm run build 通过。
- 浏览器示例报价 demo 修订 12 生成 2 页，实际点击下载成功。预览源文件与下载文件 SHA-256 一致：dd73710112e54d467cc85c0ba11b06f6eb1c59ae58e22fefce17cdf1b4fdeee8。
- 下载文件：~/Downloads/QT-DEMO-001_r12_zh.pdf。源文件：output/pdf/generated/a0774347-820b-4fff-bcc7-99f2efc103c5/quote.pdf。
- 界面截图：prototype-checks/pdf-preview.jpg。

## 独立视觉复审

依据报价技能的开发验收要求，独立审查者 pdf_visual_review 对照技能蓝色参考逐页查看 6 份最终文件全部 13 页。结论：通过；没有发现缺字、截断、重叠、孤立表头或孤立合计。重点确认分组字段对应、长规格续页、图片比例、方案归属、金额行和真实页码。评分：single 19/20，unit 19/20，wide 18/20，landscape 18/20，long-row 18/20，multi 19/20。

这属于开发时的视觉复审，应用日常生成不依赖代理或 AI 审核。该结论不是旧技能原样模板锁校验，也不是用户最终验收。

## 最终回归文件 SHA-256

相对路径：tmp/pdfs/regression/<场景>/quote.pdf。

| 场景 | 页数 | SHA-256 |
| --- | --- | --- |
| landscape | 2 | baf83e1ef228e35a3b7f03e4ceeab1500bbfd17af22c10a6aabc1c0a3c0399b1 |
| long-row | 4 | 3ef9907b91de3bce2b0fdd3b7373457691cf467e9fd62e4c74336679aa6173d7 |
| multi | 3 | 22782d1eddfdca9a02aea582d0c8ead9b475b4548ceabefcc3b790881fe97475 |
| single | 1 | ff0a2e8eb152538eaf67fa3b185ec1fe1a2fb61271634989e754da8abf8c0d7d |
| unit | 1 | 15cd6dbca3eb9dc0b5dcd2f73be337470eedcbbb00716f3e9f969effca3e3e15 |
| wide | 2 | 56aed0a956cc85084a4f772612010167b359237a9e151110c27ce8bb99c27134 |

## 当前限制

尚未完成用户业务验收、翻译版、生产权限、数据库、跨设备保存、历史文件界面、并发与任务重启恢复。当前 PDF 模板仅支持默认三段式模块顺序。上述检查覆盖固定样例，不代表任意数量/长度的输入都已视觉验收。


## v1.1 编号、型号和单位修订复审（2026-10-12）

- 取消报价名称输入，编号必填可编辑，非法文件名字符明确提示；12 项测试及构建通过。
- 浏览器实际看到产品型号 WB-500 独立列，以及“数量（瓶）”“单价（USD/瓶）”。两个方案数字行不再重复单位。
- 实际下载名称：报价单_QT-DEMO-001_中文版.pdf；源生成 ID：fa7839be-722a-42bd-a2b1-112824d66e73。
- 新增 mixed-units 场景。7 组共 14 页，文字完整性、边界和页码自动检查通过。
- 独立审查者 pdf_visual_review 初审发现基础金额被分到续表、空扩展组仍占位；已修正并对全部 14 页重新复审通过。
- 独立视觉评分：single、unit、mixed-units 各 19/20；multi、wide、landscape、long-row 各 18/20。不等于用户验收。
- 界面证据：prototype-checks/pdf-fields-revised.jpg。

| 场景 | 页数 | SHA-256 |
| --- | --- | --- |
| landscape | 2 | e4a16c52b258c9d37b4621f1b88fbd9c45c745f6bbec018c30e3683b6d583f1a |
| long-row | 4 | 7765f121fe7ef5a832c1f0165e4c4722fd8d3dfef6784c531e60c278978b238a |
| mixed-units | 1 | dcb4ba4bae4852fcbb95228c3019c97fd441c5c8801d383c67f91eca46c6ec18 |
| multi | 3 | eed0ef7a35650e014ac556c4437b895d6ad4163735182195eb4184da61af19fe |
| single | 1 | 38e521dc1cc51ff6a8cecd288b6fe457ff4a4aa68b07ceaab1df57c17789e992 |
| unit | 1 | c70a40c25d1b7e710ee212e8bdc17fab7b4f57aa9808fd307d96f55dfd4c3de5 |
| wide | 2 | c8ca321c7280079a5d35ffafcc6d9704cb638da01298f706155273faf923d4d7 |


## v1.2 最终复核

本轮按 docs/PDF-REVIEW-2026-10-12.md 六项问题执行，过程中退回了冗余新标题、短条款被挤到续页和图片标签分离问题。独立专项最终8组13页通过，详见 [独立验收记录](PDF-REVIEW-ACCEPTANCE.md)。

最终 renderer SHA-256：7039737e3328a2ce90b303dfb74753233469f45079907deceb0527a4d98e17d7。原会话在浏览器用同一份 demo 修订12生成1页；实际PDF SHA-256：98df34d583fe0e2219308cfe1a107029990c2d95e87bbf32405b9445ea058074。两方案总额仍为1,800.00与6,450.00 USD，条款完整且共同适用范围明确。主审查看整页以及长字段压力样例最终3页；14项测试和构建通过。此为开发复核，不代表用户最终认可。
