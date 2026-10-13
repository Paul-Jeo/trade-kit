# select、图片与常用条款独立专项

日期：2026-10-12。结论：API／Worker、数据恢复与图像方向专项通过。原快照发现缩略卡片遮挡；主审后续修复并复核通过。原快照结果保留，本会话未重跑。

批次为 trade-kit-independent-wMNNVP，开始于 2026-10-12 21:18:05.639（Asia/Taipei）。源码复制快照后执行，起止哈希一致。数据库为 acceptance_ce873437a1e746e9aefeca29cba232ac；nonce、PID、数据库和动态端口均已校验。没有测试用户名 111，没有访问默认业务库或既有服务。

归档：`tests/release/artifacts/next-20261012/`。渲染器 v1.4 SHA-256：`d94678d8d865204023ceee54f53eb6c2d449da435b6ac2b389123296bb55d142`。

| 检查 | 实际结果 |
| --- | --- |
| select 整单、方案、产品及产品列 | value 保留内部 code；真实 UI 选中标签与实际 PDF 显示 label；PDF 无内部 code |
| 四处坏 code 与缺失 label | 未完成草稿可保存；PDF POST 均返回 400，没有 503，也未创建任务 |
| 常用条款成员写入 | 403；库与状态不变 |
| 常用条款管理员更新 | 成功；原报价文本与实际 PDF 保留第一版条款 |
| JPEG EXIF 6／8 | 原图 80×120；预览 120×80；手写四象限几何期望均匹配 |
| 原图完整性 | originalUrl 字节 SHA 等于输入；原始 EXIF 字节保留 |
| 卡片标准预览 | 真实 /preview 源，naturalWidth／Height 为 120×80；解码像素方向匹配 PDF |
| PDF 图片 | 独立提取两张嵌入图，尺寸与四象限顺序匹配预览 |
| 实际 PDF 与下载 | 1 页；原 URL／下载 URL SHA 相等；完整页面已目检 |
| 原图／预览备份恢复 | asset_previews 纳入逐表比较；新恢复 API 的原图和预览下载哈希匹配数据库字节 |
| 无 owner 旧 PDF／页面图 | 仅 legacy 工作空间管理员可读；其他空间管理员、legacy 成员及匿名拒绝 |

旧文件权限在随机测试数据库内模拟 legacy 工作空间 local；不是业务数据库 trade_kit/local。测试记录和用户已有账号、草稿完全分开。

正式 PDF：`next/complete-next.pdf`，页面：`next/page-1.png`。SHA-256：`b390c5a87fd6ca5c16e994678d3c32a632fb287dc3d6340b1790ebadad512a6e`。合计由独立期望 2×1−50＋100＝52.00 USD 核对。

## UI 观察

完整 PDF 图片与方向正确。真实卡片截图的替换按钮覆盖了部分缩略图。快照 styles.css 的产品图片槽高为 40px，替换按钮绝对定位在底部；这使底部色块在卡片中不完整可见。实际图片源和解码像素一致不能升级为“无遮挡展示”。

证据为 next/editor-card-select.png 和 next/visual-review.json。该项是已发现、待修的 P2 UI 问题，不是无害观察。主审已安排前端修复，并负责新图复核；无需重跑后端或 30 份样例。本会话没有修改生产 CSS。

卡片内完整查看受到影响。替换／放大入口在界面可见，本批没有逐项点击验证，不能据此宣称全部交互通过。实际保存、PDF 下载、原图及预览字节和方向检查通过，没有发现数据或正式 PDF 错误。

## 回执与边界

next/results.json 记录 5 个专项组通过，content-image-check.json 记录标签、内部 code、条款、图片方向与金额通过。backup-evidence.json 记录恢复库回读、实际 PDF、原图和预览校验通过。

图片样例为程序生成 JPEG EXIF 6/8；未穷举全部格式、标签或像素上限。30 份旧里程碑没有重复执行。当前范围是本机试用；云／局域网部署和容量属于后续阶段，不作为本轮阻塞项。

## 主审后续复核备注

[主审记录](../../../docs/INTEGRATION-REVIEW.md#v14-新增专项复核) 确认：有图区域改为 148px，替换／移除按钮移至图外。主审查看 src/test-artifacts/image-card-detail.png 和 image-card-in-editor.png，确认图片完整、按钮不遮挡。主审的 UI 脚本有高度与按钮边界断言，并再次构建通过。

以上是主审后续证据，不是本会话的新测试。原 wMNNVP 快照、截图及 needs-fix 观察保持原义。后端与 30 份里程碑未重跑，本批回执现冻结。
