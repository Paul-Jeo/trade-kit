# 中文里程碑独立验收

日期：2026-10-12。结论：v1.3 的 30 份合成报价检查通过，共 170 页；v1.4 的 select／图片／条款专项通过，原快照发现的卡片遮挡已由主审修复并复核。当前交付范围为本机试用。

## 实际执行与隔离

批次为 trade-kit-independent-78UZaG，开始时间为 2026-10-12 20:51:25.788（Asia/Taipei）。源码复制到专属快照后执行，开始与结束指纹相等。工作区后续开发不会进入这次快照。

测试创建随机数据库 acceptance_43e4779ef0b84e27b567c156733e7ae8。实际 Fastify 由独立子进程在 port 0 启动，通过 IPC 返回随机 nonce、PID、数据库和实际端口；父进程与每次请求都校验测试握手。账户与报价均为虚构数据。未连接默认业务库或用户服务。

归档目录：`tests/release/artifacts/milestone-20261012/`。其中 source-snapshot.json 与 code-hashes.json 保存代码指纹，targets.json 保存真实目标身份。渲染器为 trade-kit-zh-1.3，SHA-256：`07ca0c91d59563da9056ce771ddc0cb88f5ef0dd1f48934f6ca178be0e80b0e9`。

## 覆盖与通过结果

| 维度 | 实际覆盖 |
| --- | --- |
| 布局与纸张 | dongming／standard；A4 横向／纵向 |
| 版式配置 | compact／standard／large 字号；compact／standard／wide 边距；图片 small／medium；部分列宽权重 |
| 币种 | USD、CNY、EUR、VND |
| 报价组织 | 单方案、2／3 方案；选填方案名；订单／仅单价 |
| 产品 | 1／3／6／20 个产品；瓶／箱混合单位；产品主图 |
| 字段与长内容 | 整单／方案／产品补充字段；12 个扩展列；长规格与长条款；显式隐藏字段 |
| 金额 | 测试侧 BigInt 系数和有理数四舍五入；行金额可见性与方案合计输出顺序精确比较 |
| 文件与修订 | 每份实际预览源 URL 和下载 URL 哈希；报价／修订历史；一次新修订后旧字节不变 |
| 页面 | 每页真实页码、修订和方向；可提取全文；无文字越出纸边；无仅页脚空白页 |

30 份报价全部经真实 API 保存并由真实 Worker 生成。没有直接调用 render 代替应用链路，也没有导入生产计价或校验函数生成期望值。

release-content-results.json 记录 30/30 通过、170 页、0 失败。全文检查包含公司资料、客户、条款、方案信息、产品型号／规格和补充字段；隐藏标记均未输出。不同单位保持对应表头，普通数字字段不改变独立金额期望。仅单价模式不出现报价合计或本方案合计。

归档包含 30 个原始 PDF、170 个页面 PNG、各份提取文本、预期数据和实际导出元数据。全部 170 页形成 15 张联系表，已逐张目检缩略图，未见布局碰撞、纸边截断或页脚空页。缩略图检查不是逐页原尺寸阅读或打印可读性研究。

## 历史与恢复

第一份报价保存修订 2 后生成不同文件。修订 1 原文件下载 SHA-256 不变，历史列表保留两项。该额外修订不计入 30 份或 170 页。

pg_dump 保存完整专属库，恢复到新的 trade_kit_restore_c1466cae1d9d47599066f0ae66b5a673。已检查表内容一致。新的 API 从恢复库回读状态，并下载 31 个已生成 PDF，全部匹配原 SHA-256。backup-evidence.json 和 backup.dump 已归档。

## 证据文件

- `release/release-records.json`：输入、独立期望、PdfResult 和归档 PDF 路径。
- `release/release-content-results.json`：逐份文本、金额、页码与边界结果。
- `release/history-evidence.json`：旧／新修订文件元数据与旧字节不变。
- `release/runtime.json`：实际 Fastify 与子进程身份。
- `release/contact/` 和 `release/visual-summary.json`：170 页缩略总览与目检范围。
- `backup-evidence.json`：新库回读与 31 个文件下载校验。

## v1.4 新批专项

另一个冻结快照 wMNNVP 通过真实 Fastify、Worker 和 Chromium：select 整单／方案／产品／产品列显示名称、坏 code／缺 label 返回 400、成员条款库 403、旧条款快照、JPEG EXIF 6/8 的预览／PDF 方向、原图与预览备份恢复，以及无 owner 旧文件权限均通过。

本批完整实际 PDF 为 1 页，下载 SHA-256 为 `b390c5a87fd6ca5c16e994678d3c32a632fb287dc3d6340b1790ebadad512a6e`。文件已保存至 `tests/release/artifacts/next-20261012/next/complete-next.pdf`，页面图为同目录 page-1.png。

v1.4 渲染器 SHA-256 为 `d94678d8d865204023ceee54f53eb6c2d449da435b6ac2b389123296bb55d142`。详细回执见 tests/release/next/ACCEPTANCE.md。30 份 v1.3 样例未重复执行，不把两批当作同一渲染器版本。

新批真实卡片的替换按钮遮住部分缩略图；PDF 与解码方向正确。此项是原快照已发现的 P2 UI 问题。主审后续把有图区域改为 148px，按钮移至图外，并看图及检查边界通过，见 [主审记录](INTEGRATION-REVIEW.md#v14-新增专项复核)。本会话保留原缺陷快照，不把主审复核改写为自己的重测；后端与 30 份样例未重跑。

## 本机试用范围与剩余确认

真实业务资料、实际填单体验和 5 分钟效率待使用者试用。专项没有穷举所有 EXIF 标签、所有格式和极端配置；完整模板 UI 操作、双标签页旧轮询回调与 Kit 扩展测试模块仍未由本批确认。

用户已确定先本机试用。云／局域网部署与容量属于后续阶段，不是本轮阻塞。越南语和双语验收暂缓，不在本轮中文试用通过声明内。

误写隔离事故及护栏修复已准确记录于 [团队验收](history/验收/TEAM-ACCEPTANCE.md)。无效旧批次不作为本报告证据。
