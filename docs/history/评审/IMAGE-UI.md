# 图片预览前端接入与中文功能缺口

2026-10-12。本轮前端内部核验完成，等待主审核对。用户业务验收未完成。

## 本轮开始时的基线

- 产品图片、整单/方案/产品图片字段、模板默认图片，当前都保存原图 data URL。
- 填单上传只检查浏览器 MIME 和 10 MiB 文件大小，然后读取原图。模板默认图片另有一套相近代码。尚无共用标准预览、方向处理回执或上传失败保留旧图的状态界面。
- 字段类型只有文字、数字、日期和图片。下拉选项尚未实现。
- 方案条款当前只有手填 textarea。尚无常用条款库或引用入口。

## 图片界面接入边界

前端将统一上传组件：上传前检查 PNG/JPEG/WebP 和单张 10 MiB；处理中显示状态；预览错误显示重试；移除/替换使用当前产品或字段身份；晚到的旧请求不能替换新图片。失败不清除已有图片。

原图与标准预览分开。原图继续用于保存，标准预览用于上传卡片和放大查看。缺少预览时不能宣称已完成标准化。等待后端接口明确请求字段、预览地址/字节、原图字节和方向结果后接入。不改用户已有图片或原浏览器草稿。

## 下拉选项最小方案（本轮采用）

1. Extra 增加 select 类型，以及 `options:[{code,label}]`。value 保存稳定 code，code 应唯一。新增选项时分配 code，改显示名不改 code。
2. 模板管理员维护选项、默认 code、必填与显示；业务人员新增普通下拉字段时同样填写选项。数字和选项均不参与计算。
3. 填单显示 label，保存 code。PDF 展示报价快照中的对应 label。删掉已选选项前要求先清空或另选，不能静默失去映射。
4. 旧报价保留模板与选项快照；新发布版本不修改旧 code/label。中文先实现，目标语言标签与翻译策略留给既定后续翻译阶段，不写未经核实的译文。

影响：src/domain.ts、src/TemplateEditor.tsx、src/App.tsx、src/persistence.ts、src/fields-terms.test.ts 与浏览器检查；后端 validation、PDF 输入校验与 render.py。共享字段模型确认后再实施。

## 常用条款最小方案（本轮采用）

1. 工作空间配置可选 `commonTerms:[{id,name,text}]`，由管理员维护。成员只能读取并选择。
2. 方案条款提供选择入口，先显示名称和完整文字。用户明确选择追加或替换，不能自动覆盖已填写的条款。
3. 引用把文字复制到当前方案 terms，仍可手动修改。报价保存自己的文本快照；以后修改或删除常用条款，不影响旧报价。
4. 不自动推断 EXW/FOB、付款、费用或采购条件。不增加公式和业务判断。可复用既有管理员配置 PUT 权限，成员仍只修改 quotes。

影响：src/domain.ts、src/App.tsx/独立条款组件、src/persistence.ts、管理员设置与前端测试；后端 Data 校验和成员配置保护。PDF 可继续读取 schemes[].terms，无须新增排版结构。

## 已确认数据字段（本轮实施）

```ts
type FieldType = 'text' | 'number' | 'date' | 'image' | 'select';
type FieldOption = { code: string; label: string };
// Extra 原字段不变。select 时增加 options，并把 value 保存为选项 code。
type SelectExtra = { type:'select'; options:FieldOption[]; value:string };
// 自定义产品列同样增加可选 options:FieldOption[]。
// setProductField 将列的 options 复制到对应 Extra，使 PDF 读取完整快照。
type CommonTerm = { id:string; name:string; text:string };
// Data 增加可选 commonTerms:CommonTerm[]；缺省兼容旧数据。
```

选项 code 在前端新增选项时生成 UUID，后续改 label 不改 code。默认 value 为空时不选任何选项。模板草稿可以暂留未完成选项；发布前应至少一个有代码与标签的选项、代码唯一、默认值能对应。已选择的默认选项不允许直接删除，先清空或另选。已填报价中的非空 value 应对应快照选项。

产品列 options 保存列定义；填写选项时，行字段同时保存完整 options 快照。旧字段类型没有 options 时保持原结构。普通业务下拉字段可以在整单、方案、产品新增，均不参与计算。

commonTerms 属于管理员配置。迁移与恢复保留服务端库；不同本地条款仅新增，同 ID 不同内容复制为稳定新 ID。成员恢复只保留本地报价，不改服务器条款库。既有报价 schemes[].terms 始终保留当时复制的文本。

## 实现状态与本轮核验

本批前端已接入图片接口、下拉选项、常用条款、默认模板初始化和文件备份导入。等待主审最终核对；本文件不把并行改动期间的结果称为冻结。

- 共用 ImagePicker 取代产品、补充字段和模板默认图片的重复上传代码。前端先校验格式和 10 MiB；上传成功后只保存原 data URL，使用 asset.preview.url 显示。
- 放大入口和预览尺寸只在图片实际加载成功后显示。图片 GET 失败时显示错误、回退原图并提供重试；原图也无法显示时收起损坏图标。标准化失败和晚到请求不能替换本页的新图片。
- 下拉选项已进入模板默认字段、整单/方案/产品补充字段及产品列。填单保存 code，参考预览显示快照 label。字段和列复制都保留 options 快照。发布前校验选项和默认值；非法已选值阻止正式预览。
- 常用条款由管理员手动维护并保存。选择条款只显示预览，用户点击追加或替换后才改变本方案文本。旧报价不跟随条款库修改。配置比较包含 commonTerms；迁移保留服务器条款库并新增稳定独立副本。
- 空库新增“使用默认模板开始”，只保存公司资料和两套模板，quotes 为空。示例入口折叠到其他开始方式。
- 管理员可以明确选择 JSON 文件，确认数量后导入。兼容 Data 或 {revision,data}；忽略来源 revision，沿用当前服务端保存依据。重复导入幂等，源文件和浏览器原草稿均不改写。成员不显示配置导入入口。

单独前端及原业务测试：42 项通过。命令：`node --experimental-strip-types --test src/domain.test.ts src/persistence.test.ts src/templates.test.ts src/pdf-client.test.ts src/image-client.test.ts src/fields-terms.test.ts`。构建通过。

真实 UI 核验脚本：src/content-ui-real-check.mjs。脚本每次新建 frontend_content_* 数据库，使用 content-ui-isolated 工作空间和随机端口；明确生成测试管理员，仅用合成业务及图像。没有读取或写入主 5173、用户原草稿或主业务库。最终回执见 src/test-artifacts/content-ui-real-check.json；环境见 content-ui-environment.json，过程日志见 content-ui-real-server.log。

截图：default-workspace-start.png、select-template-options.png、common-terms-settings.png、common-term-append.png、oriented-image-preview.png、image-failure-retains-original.png、image-preview-get-failed.png、import-backup-file.png，均位于 src/test-artifacts。标准化图片、旋转、原图哈希、10 MiB 超限、服务失败、预览 GET 失败与重试、异步晚到、条款快照和文件重复导入分别核验，不合称用户验收。

本轮未加入公式引擎，也未接翻译。正式 PDF 的选项文字与版式继续由渲染器专项验收确认。


## 测试环境核对

主审询问“111”管理员是否来自本前端测试后，已核对本前端脚本与执行环境。没有使用该名称，也没有向默认 trade_kit 数据库或主 5173 写入账号、报价。本轮真实测试名称为中文功能隔离管理员；最新成功数据库为 frontend_content_9a78427e2b4d42e6951fbcc7c9b1a01c，工作空间为 content-ui-isolated。动态端口和子进程身份见 content-ui-environment.json。测试服务已由脚本退出。没有查询或修改当前主业务状态。


## 测试启动器保护与最终复跑

测试启动器位于 src/testing。真实脚本只连接新建的 frontend_* 专属数据库。Vite 子进程用动态端口启动，健康握手核对随机 nonce、子进程 PID、当前实际数据库、工作空间和端口。模拟服务不加载业务后端，任何未被模拟接管的 API 请求直接拒绝。

只有握手通过后才创建测试浏览器。请求带专属口令；API 请求先检查进程仍存活。子进程退出立即关闭测试浏览器，后续写入终止。不能仅凭已有端口返回 200 继续测试。

保护测试：端口碰撞拒绝、假服务 200 拒绝、动态子进程握手/退出拒绝，3 项通过。原有前端与业务单元测试 42 项通过，合计 45 项。保护测试命令：`node --test src/testing/server-launcher.test.mjs`。

四个浏览器入口已使用保护启动器复跑通过：content-ui-real-check、frontend-real-check、persistence-browser-check、pdf-queue-browser-check。内容专项最新回执记录 PID 22446、动态端口 62954；账号/模板/并发专项记录 PID 22838、动态端口 63264。真实数据库名称、workspace 与 nonce 随回执保存。所有测试子进程已停止；主 5173 和用户真实账号报价没有改动。

图片 GET 失败截图为 image-preview-get-failed.png，显示原图仍保留及重试入口。真实浏览器检查确认失败时没有放大入口，解除失败后重试才恢复成功预览。原图哈希、方向尺寸和旧请求晚到分别断言。未创建“111”测试账号。

本批前端停止新增功能，交由主审冻结。用户业务试用与最终 PDF 验收仍不等于这些内部检查。

## 图片卡片视觉收尾

主审发现旧的产品输入样式把图片容器压到 40 px，替换按钮又覆盖缩略图。已只修改图片卡片高度和操作布局：有图时高度为 148 px，图片等比放在独立区域；替换和移除按钮移到图片下方，原图/预览/保存流程保持原实现。

隔离真实 UI 复跑通过。新增断言确认图片区域至少 140 px，替换按钮完全位于图片区域下方。局部截图 src/test-artifacts/image-card-detail.png；编辑页截图 image-card-in-editor.png。最新回执数据库 frontend_content_20b0750229c64eb6a4ceec6ac73a6fe7，PID 26709，动态端口 65515。构建通过。测试进程已退出，主服务未重启。此修正后停止改动，交主审冻结。

## 前端冻结回执

2026-10-12，主审已查看 image-card-detail.png 与 image-card-in-editor.png，确认缩略图完整，替换/移除按钮位于下方，视觉复核通过。

前端本批已冻结：保存/迁移/冲突恢复、历史 PDF、账号与成员入口、模板草稿与发布版本、报价级保存、PDF 队列状态/重试、标准图片预览、下拉选项、常用条款、默认模板初始化、JSON 文件备份导入。

最后代码修正仅涉及图片卡片高度和按钮布局。其构建及已有隔离真实 UI 专项通过，回执为 src/test-artifacts/content-ui-real-check.json。最后测试数据库 frontend_content_20b0750229c64eb6a4ceec6ac73a6fe7；测试子进程已退出。45 项前端/业务及隔离启动器测试结果仍沿用上一轮已完成记录，没有扩大或重跑测试。

本次仅追加主审确认与冻结说明，没有修改代码、启动测试、重启主服务或读写用户真实账号/报价。后端整体冻结和最终项目状态由主审记录。内部核验与用户业务验收继续分开。
