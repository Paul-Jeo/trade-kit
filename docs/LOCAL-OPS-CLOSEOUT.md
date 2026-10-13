# 本地运维收尾记录

日期：2026-10-13。第 2 组完成容器和运维准备。没有提交、推送、部署或启用定时任务。没有连接业务数据库，也没有调用真实 Gemini。

## 结果

| 检查 | 结果与范围 |
| --- | --- |
| 镜像构建 | 通过；真实执行 Dockerfile，包含 TypeScript 检查、Vite 构建和运行依赖安装。 |
| Compose 静态检查 | 通过；独立翻译进程使用 `server/translation-worker.ts`。空字符串、负数、0 和非数值配额原样传入，不静默改成默认值。 |
| 容器进程 | 通过；API、PDF Worker、翻译 Worker、PostgreSQL 在独立项目中启动。API 只绑定主机回环随机端口 `57107`。 |
| 权限与挂载 | 通过；三个应用容器为 `node` 用户，根目录只读。数据库连接来自 secret。PDF Worker 不挂载 Gemini 配置卷，不接收 Gemini 环境密钥。 |
| Gemini 文件 | 通过；真实配置函数写入虚构密钥，另一个容器读取一致，文件权限 `0600`、UID 1000。API 和翻译 Worker 重启后文件保留。 |
| 配额隔离 | 通过；测试上限为 0，Docker 内部网络阻止外发。实际检查器报告 `TRANSLATION_BUDGET_BLOCKED`。 |
| 翻译 Worker | 通过；真实进程将合成过期 running 任务转 failed，保留人工译文。没有使用 PDF Worker 命令代替翻译。 |
| 只读检查 | 通过；PDF/翻译队列、记录用量、额度和原图/预览/PDF 字节汇总。空工作空间不建额度行，空数据库不建表，跨 UTC 周期只展示新周期计数，不修改历史值。 |
| 备份恢复 | 通过；实际调用现有 `ops/backup.mjs`，恢复到新隔离库。翻译四种状态、人工译文、版本、租约、用量、持久额度逐字段相同。`quote_heads` 与所指修订一致；真实 patch 后恢复的 `Store.state()` 和 `Store.quote()` 均读到修订 2，旧工作区 JSON 保持修订 1，重跑迁移不回退。拒绝恢复到已有库，源库未变。 |
| 字体样例 | 部分通过；Noto Sans 普通/粗体的数字、已确认公司名、地址和越南语重音样例通过。已有 Noto Sans CJK 普通/粗体为 CFF，ReportLab 不支持，未通过。 |
| 容器 PDF | 未验收；中文字体读取未通过，因此没有把进程启动、HEAD 可达或字形样例当成 PDF 生成及视觉验收。 |
| 清理 | 通过；测试的容器、网络、卷及外部临时秘密目录已删除。隔离 PostgreSQL 集群已停止，临时数据已删除。 |

## 修改文件

- `Dockerfile`：创建属于 `node` 的 `0700` 配置目录，供持久卷首次复制。
- `compose.yaml`：增加翻译 Worker、受限 Gemini 配置卷和已对齐的配额环境变量；只给 API 和翻译 Worker 提供密钥配置。
- `.env.example`：列出外部目录、密钥选择和配额变量，不包含凭据。
- `ops/container-entry.mjs`：增加翻译入口、可选密钥 secret 文件读取、私有 umask；翻译入口不依赖渲染字体。
- `ops/check.mjs`：增加工作空间范围的翻译队列、用量、额度和存储汇总；保持只读且隐藏正文与秘密。
- `ops/font-check.py`：同时检查普通和粗体字体中的越南语重音样本，并保留 `licenseVerified=false` 与 `sampleOnly=true`。
- `ops/operations.test.mjs`：补测入口选择、密钥文件、umask 和非法配额。
- `ops/backup-restore.test.mjs`：复用现有备份工具，补测翻译、额度、报价指针恢复及只读检查。真实调用 `Store.save()`、`Store.patchQuote()`、同修订元数据更新和恢复后的状态读取，验证旧 JSON 不覆盖新指针或新元数据。
- `ops/container-rehearsal.test.mjs`：显式启用的真实容器演练；每次新建独立项目，内部网络、合成凭据、随机端口、退出清理。
- `docs/OPERATIONS.md`：补充配置、恢复、只读目录及手动调度说明；保留带日期的历史记录。
- `docs/LOCAL-OPS-CLOSEOUT.md`：本记录。

## 命令与证据

`node --test ops/operations.test.mjs ops/backup-restore.test.mjs`：15 项通过，0 失败。日志：`ops/_checks/closeout-tests.log`。恢复回执：`ops/backup-restore-acceptance.json`。

`docker build -t trade-kit:ops-closeout-20261013 .`：exit 0。构建日志：`ops/_checks/container-build.log`。

`QUOTE_RUN_CONTAINER_TEST=1 node --test ops/container-rehearsal.test.mjs`：1 项进程与运维演练通过，0 失败。运行前需要设置四个 `QUOTE_OPS_TEST_FONT_ZH`、`QUOTE_OPS_TEST_FONT_ZH_BOLD`、`QUOTE_OPS_TEST_FONT_LATIN`、`QUOTE_OPS_TEST_FONT_LATIN_BOLD` 文件路径；脚本要求字体内置 OFL 许可文字。日志：`ops/_checks/container-rehearsal.log`。回执：`ops/_checks/container-rehearsal.json`。字体检查失败作为明确未通过项记录，不计为容器 PDF 通过。

本次中文字体取自本机已有的 `NotoSansCJKsc-Regular.otf`、`NotoSansCJKsc-Bold.otf`；拉丁字体取自现有运行库的 `NotoSans-Regular.ttf`、`NotoSans-Bold.ttf`。字体二进制未加入源码或镜像。回执记录四个文件哈希、内置版权和 OFL 来源。[Noto 官方许可](https://github.com/notofonts/noto-cjk/blob/main/Sans/LICENSE)支持字体许可来源核对。字形检查器本身不核实许可证。

最终镜像 ID：`sha256:1c22599c8ebbed5b56a60dc979c3816f458fd8dc84592269cbe390d3dcb92a15`。源码一致性检查时点：`2026-10-13T16:01:36.551Z`，UTC。`server/`、`src/`、运行时 `ops/` 和 package 的 119 个文件与工作区逐文件 SHA-256 一致。最终清单：`ops/_checks/container-source-manifest.json`。实际运维演练使用镜像 `sha256:d26acf55bda138bc7de08b574f7f0284bb7d8cb1ec4d72eb3747afdd029a3230`，演练回执保持原镜像 ID。主审随后仅删除 `server/quote-validation.ts` 的一个 EOF 空行（4761 字节变为 4760 字节）。已从实测旧镜像读取该文件，核对 `trimEnd()` 后与最终源码完全相同；其余 118 个文件哈希不变。随后只增量重建镜像并核对源码，本次没有重跑功能或容器演练。镜像包含 `quote_heads`、元数据列和 `Store.state()` 改造。

`git diff --check`：通过。Hai 技能机械检查：`docs/OPERATIONS.md` 为 0 hard、0 soft；检查脚本不代替内容审查。

所有本机日志、回执、字体和临时文件位于忽略目录，不能作为源码提交。已有 `ops/backup.mjs` 无需修改：全库 custom 归档已包含新增翻译、额度和 `quote_heads` 表。

## 未通过与延期

容器中文字体仍缺少已验证的 ReportLab 兼容部署资源。已有 OFL CJK 字体采用 CFF，不能用改扩展名解决。可以后续从官方字体仓库准备兼容的 TrueType 字体，再重新做渲染、分页和视觉检查。没有重新分发 macOS 商用字体，也没有把本机渲染成功当成服务器字体授权。

真实业务恢复、浏览器认证与完整制单、容器中越 PDF 视觉验收、容量测试和 Gemini secret 覆盖文件的真实部署权限验收仍延期。本轮实际验证的是共享配置卷；secret 文件路径读取另有入口测试。

公开部署、HTTPS、生产凭据、字体选择、备份保留期及调度启用均延期。手动命令和 secret 覆盖示例见 `docs/OPERATIONS.md`。本轮正常启动已有 Colima 实例；没有安装系统软件，没有停止其他服务。

## 报价指针恢复补测

`node --test ops/backup-restore.test.mjs`：1 项通过。专门日志：`ops/_checks/quote-heads-restore.log`。更新后的恢复回执增加 `quoteHeadsRestore`。测试使用真实 Store 保存和 patch，源库工作空间修订为 4、报价当前修订为 2，工作区 JSON 中报价快照为修订 1。同一报价修订随后更新 `updated` 和 `previewRevision` 元数据；修订历史保留原元数据，API 从指针元数据读到更新值。新库读取结果与来源一致。迁移执行 `ON CONFLICT DO NOTHING` 后，指针保持修订 2；所有指针均有对应修订记录，源库没有因恢复而变化。

## 最终冻结镜像复验

主会话确认应用运行源码冻结后，第 2 组完成一轮镜像构建和运维实测。隔离容器演练 1 项通过，运维与备份恢复测试 15 项通过。提交前清理 EOF 空行后，仅增量重建一次并核对源码，构建 exit 0，不重复功能或容器演练。字体未通过和容器 PDF 未验收结论保持不变。

最终镜像源码清单文件 SHA-256：`7c3a22756c7653994eb9f192e6dbb8cfbcde61eae2f0d6f8f0b2bba86f25671b`。最终逐文件清单为 `ops/_checks/container-source-manifest.json`；实测时清单另存为 `ops/_checks/container-tested-source-manifest.json`，SHA-256 为 `027565b985e0e172aaa46704c99d2cce42b4481af7e0128bbef38b5d347e5ae0`。原运维回执为 `ops/_checks/container-rehearsal.json`，EOF 差异核对为 `ops/_checks/eof-normalization-verification.json`，最终重建记录为 `ops/_checks/final-image-rebuild.json`。第 2 组交付文件哈希保存在 `ops/_checks/ops-freeze-manifest.json`。本轮只修改两份运维文档，完成本记录后重新冻结交付文件。
