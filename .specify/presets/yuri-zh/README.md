# Yuri 中文 Spec Kit 预设（yuri-zh）

2026-11-13 建。给 GitHub Spec Kit（`specify` 1.4.0 起）用的预设：把模板换成中文，把我们的通用规矩接进去。通用规矩本身只写在 `../多agent协作规则.md`，这里和各项目的宪法都只引用，不复制。

## 安装

一般不用手装，新项目用 `/spec-dev` 会自动装。手装：

```bash
specify init --here --integration claude
specify preset add --dev ~/Documents/PersonalVault/90-System/speckit-preset
```

改了本文件夹里的内容后，已装的项目要重装才会生效：

```bash
specify preset remove yuri-zh && specify preset add --dev ~/Documents/PersonalVault/90-System/speckit-preset
```

## 改了什么

| 东西 | 方式 | 内容 |
|---|---|---|
| spec / plan / tasks / checklist / constitution 模板 | 整份替换 | 中文；spec 加“背景与范围”“澄清记录”“写数据、发消息、权限”；plan 加“派活安排”“真实运行与验收”；宪法第一条引用知识库协作规则 |
| `/speckit-clarify` | 整份替换 | Grill Me 式：一轮一轮问、每题编号给推荐答案、不设题数上限、问到前沿空了为止；原版覆盖检查表当提纲；答案写进“澄清记录”（问 → 答）和相关章节 |
| `/speckit-analyze` | 包一层 | 不让 Claude 自己查：写任务书，用 `agent run <任务号> plan-review` 派给 astra 在干净上下文里查，标准含宪法和知识库协作规则；Claude 只写回结论 |
| `/speckit-converge` | 包一层 | 同上；补充任务由 Claude 追加进 tasks.md |
| `/speckit-plan` | 追加 | research.md、data-model.md、contracts/、quickstart.md 的中文写法 |
| `/speckit-specify`、`/speckit-tasks`、`/speckit-checklist`、`/speckit-constitution` | 追加 | 中文；不限待澄清数量；高风险任务先写测试；写数据三步；宪法只引用不复制 |

`/speckit-implement` 没动，但我们不用它：写代码按协作规则派 Codex、审查派 astra。
