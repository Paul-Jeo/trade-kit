# server/pdf/ · 局部规范

触及五联单 PDF 排版、Excel 模板转换、系统字体探测或合同/标签多语言文本时必读。全局规则见 [AGENTS.md](../../AGENTS.md)，Windows 踩坑见 [docs/agents-md-refs/windows-and-testing.md](../../docs/agents-md-refs/windows-and-testing.md)。

## 关键入口

- 核心渲染器：[render.py](render.py)（旧多方案报价分支 + 新订单五联单分支）、[xlsx_template.py](xlsx_template.py)、[system_fonts.py](system_fonts.py)、[pdf_to_png.py](pdf_to_png.py)。
- 静态标签与条款：[order-labels.json](order-labels.json)、[contract-clauses.json](contract-clauses.json)、[style-reference.json](style-reference.json)。
- Node 侧调度与缓存指纹：[server/render-service.ts](../render-service.ts)（`renderSources`）、[server/render-input.ts](../render-input.ts)、[src/documents.ts](../../src/documents.ts)、[src/domain.ts](../../src/domain.ts)。

## 冻结红线（最高优先级）

1. **旧多方案报价 PDF 逐字节不变**：改 `render.py` 只动订单分支，绝不触碰旧多方案分支或破坏字节一致性。
2. **禁改冻结基准与越南语固定策略**：禁止修改 `tests/freeze/`、`src/fixtures/vi-contract-*.pdf`、四组冻结测试（`legacy-pdf-freeze`、`vietnamese-freeze`、`company-upgrade`、`open-access`）及 `gemini-vi-v3` 策略/提示词/固定译文。
3. **缓存指纹同步**：修改渲染链路依赖模块时，必须同步维护 [server/render-service.ts](../render-service.ts) 的 `renderSources`，并保证所有金额/数量完全服从 `src/domain.ts` 与 `src/documents.ts`，排版不得改动任何数字与型号。

## 必跑验证

- 工程与指纹检查：`npm run lint`
- 全量冻结与 PDF 回归：`LC_ALL=en_US.UTF-8 npm run verify`（Windows 跑含 LibreOffice 测试时按踩坑卡配置 `QUOTE_SOFFICE` 与短 ASCII `TEMP`/`TMP`）
