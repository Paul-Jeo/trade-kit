# 中文版本本地回归检查

检查日期：2026-10-13。

本轮非浏览器检查全部通过：56 项自动测试、生产构建、7 组 PDF 连续表格检查。主审随后在浏览器验收中发现型号末字符断行，已修复并重跑 7 组 PDF 检查。浏览器完整流程和最终视觉审查由主审另行记录，本文不代表用户已验收全部流程。

## 范围

- 中文报价固定计算、保存冲突恢复、模板快照与字段顺序。
- 单产品单图、无图产品混排、多字段和跨页。
- 不调用翻译 API，不执行服务器部署，不修改用户报价。
- 数据库测试创建独立临时 PostgreSQL 实例，不连接业务库。

## 执行结果

| 检查 | 结果 |
|---|---|
| `npm test` | 56 项通过，0 项失败，0 项跳过 |
| `npm run build` | TypeScript 和 Vite 构建通过 |
| `git diff --check` | 通过 |
| `continuous-table-check.py` | 7 组全部通过 |

PDF 专项使用合成报价，不读取真实客户报价。脚本核对字段内容、文本边界、实际页码、续页表头、单位显示、产品与补充信息的归属，以及各方案合计仅出现一次。

| PDF 场景 | 页数 | 结果 |
|---|---:|---|
| 混合单位、九列连续表格 | 1 | 通过 |
| 相同单位、九列连续表格 | 1 | 通过 |
| 宽页边距、九列连续表格 | 1 | 通过 |
| 大字体、字段超宽后的补充信息 | 1 | 通过 |
| 20 个新增字段和长文本跨页 | 5 | 通过 |
| 一款有单图、一款无图 | 1 | 通过 |
| 两套独立方案 | 1 | 通过 |

大字体、多字段和混合图片场景出现预期提示：超出可读列宽的内容放在所属产品下方。该提示不是测试失败。

## 修复的测试问题

原 `tests/pdf/continuous-table-check.py` 依赖历史生成文件 `tmp/pdfs/fixtures/single.json`。干净检出可能缺少该文件。

现在脚本先调用仓库内 `tests/pdf/fixtures.ts`，将输入生成到本次输出目录。`fixtures.ts` 新增可选输出路径参数，原默认路径不变。新增图片仍取自仓库的测试图片。脚本不再依赖上次留下的临时输入。

本次使用新的输出目录完成验证：`tmp/pdfs/local-final-regression/results.json`。此目录是可重新生成的检查产物，不作为版本回退所需源码。

## 复查命令

在项目根目录执行：

```sh
npm test
npm run build
/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3 tests/pdf/continuous-table-check.py --root tmp/pdfs/local-final-regression
git diff --check
```

首轮 PDF 渲染器：`trade-kit-zh-1.5`。首轮检查前后的 `server/pdf/render.py` SHA-256 相同：

```text
8dbdc938a8d66c4a132b8d5c4648231799cae7d86611862ce55d6cbf21dc2ba0
```

`npm test` 中出现的 `pdf-task-infrastructure-error / ENOENT` 来自文件缺失恢复用例；对应测试通过，测试进程退出码为 0。

## 主审发现的型号断行问题

主审用浏览器创建隔离测试报价，完成填写、保存、重新打开、预览和下载。两页 PDF 的型号 `QA-GJ-1000` 末尾 `0` 独占一行。

修复只改变型号列的换行。渲染器按当前字体与列宽测量型号，优先在连字符、下划线、斜线、句点或空格后换行。没有可用分隔符时，渲染器避免末尾一个字符独占一行。字体、列宽、型号文字和计算规则保持原值。

回归检查将混合图片场景的第二款型号设为 `QA-GJ-1000`。新增断言先在旧代码中失败，修复后通过。七组检查再次全部通过。型号现在显示为 `QA-GJ-` 和 `1000` 两行。除覆盖该问题的图片案例外，另六组 PDF 的 SHA-256 与修复前完全相同。

修复后产物：`tmp/pdfs/model-wrap-after/results.json`。

修复后渲染器：`trade-kit-zh-1.5.1`。源码 SHA-256：

```text
8d1fe46c68ef13ecebc84e4a41fe76889ce3fe748d6ea54a49b408259fa632f2
```

主审已通过界面重新生成两页 PDF，逐页目检并核对下载字节，确认新型号换行已生效。实际流程及文件哈希见 LOCAL-FINAL-ACCEPTANCE.md。
