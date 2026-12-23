# Windows、隔离测试与 PDF 踩坑速查（按需读取）

仅在需要本地跑全量测试、PDF/Excel 渲染、Chrome 浏览器验收或排障环境问题时读取本文件。完整环境搭建见 [DEVELOPMENT.md](../DEVELOPMENT.md)。

## 1. 隔离环境铁律

- 严禁继承业务数据库连接或真实翻译密钥；运行测试前先清空 `DATABASE_URL`、`QUOTE_DATABASE_URL_FILE`、`QUOTE_TRANSLATION_API_KEY`、`QUOTE_TRANSLATION_BASE_URL`、`QUOTE_TRANSLATION_MODEL`、`QUOTE_CHAT_OPENAI_API_KEY`、`QUOTE_CHAT_OPENAI_BASE_URL`、`QUOTE_CHAT_OPENAI_MODEL`、`GEMINI_API_KEY`、`GEMINI_API_KEY_FILE`、`DEEPSEEK_API_KEY`。
- 将 `QUOTE_TRANSLATION_API_CONFIG`、`QUOTE_CHAT_OPENAI_CONFIG`、`QUOTE_GEMINI_CONFIG`、`QUOTE_DEEPSEEK_CONFIG` 全部指向不存在的隔离路径（如 `.local/test/no-translation.json` 等），PDF 隔离目录设置 **`QUOTE_PDF_ROOT`**（不是 `QUOTE_PDF_DIR`），确保零外发费用且不写脏真实旧单目录。
- 实跑服务必须绑定空闲随机端口与独立临时 PostgreSQL 集群，退出时只杀本轮记录的 PID 并清临时库目录，不碰真实库。

## 2. Windows PowerShell 常见坑

1. **必须设置 UTF-8 Locale**：PowerShell 中跑 `npm run verify` 或 `npm test` 前必须执行 `$env:LC_ALL='en_US.UTF-8'`，否则部分单据/排序与 Python 输出编码断言会异常。
2. **LibreOffice（`QUOTE_SOFFICE`）与纯 ASCII 临时目录**：
   - 运行含 Excel/Word 模板转换的测试（如 `server/assets.test.ts` F8）时需设置 `QUOTE_SOFFICE` 指向 `soffice.exe`。
   - 若 `TEMP`/`TMP` 含中文或路径过长（例如工作区路径带中文或 Orca 深层 `acp-temp`），Windows 版 LibreOffice 会因 `UserInstallation` 失败报 `ENOENT`。解决：临时把 `$env:TEMP` 与 `$env:TMP` 指向短纯英文目录（如 `C:\Users\<你>\AppData\Local\Temp\tk-test`），在 `finally` 中删除。
3. **非基线字体跳过项**：Windows 系统字体与 Linux 基线字体不同，全量 `npm test` 中约 7 项 PDF 文本比对会按规则自动跳过（字节冻结与印章测试仍正常执行）；汇报时须如实列出跳过数量，禁止删改断言绕过。
4. **PowerShell 5.1 语法**：不要使用 `&&` / `||` 连接命令（改用 `;` 并检查 `$LASTEXITCODE`）；含复杂引号的脚本先落盘到临时文件再执行。
5. **`npm run test:ops`**：依赖 Bash 与 POSIX 权限（`umask 077`），Windows 上有 2 项属环境限制，完整运维验收在 Linux/CI 执行。

## 3. 边界与渲染指纹红线

- **Docker 构建隔离**：`src/` 下（含 `*.test.ts` 与 `*.fixture.ts`）严禁引用 `tests/`，共用测试样本放 `src/*.fixture.ts`；执行 `npm run check:boundaries` 可在秒级校验。
- **`renderSources` 缓存指纹**：修改 `server/render-service.ts`、`server/storage/quote-content.ts` 及其运行依赖，或改动 `server/pdf/render.py` / `contract-clauses.json` / `order-labels.json` 时，同步核对 `renderSources` 并跑 `npm run lint`。
- **换行与尾空行**：CI 对 PR 跑 `git diff --check`，交付前务必本地执行 `git diff --check` 确认零尾随空格与文件尾多余空行。
