---
description: 收敛检查：派给 astra（plan-review 路由）在干净上下文里，拿写好的代码对照规格、计划、任务查还缺什么；Claude 只把结论和补充任务写回 tasks.md。
strategy: wrap
---

# 收敛检查（交给没写的一方做）

**先读这一段，它优先于后面的“原版检查说明”。**

按知识库《多 agent 协作规则》“通用开发规矩”：收敛检查交给另一个模型在干净上下文里做，写代码、写规格的一方都不自己查。你（Claude）在这个命令里只做四件事：准备材料、派出去、等结果、写回结论。

## 你要做的

1. **取路径**：在仓库根目录运行后面原版说明里的 `{SCRIPT}`，拿到 `FEATURE_DIR` 和 `AVAILABLE_DOCS`。这一步只读。

2. **写任务书**：在 `FEATURE_DIR/checks/` 下新建 `收敛检查-YYYYMMDD-任务书.md`（文件夹没有就建），内容包括：
   - 要读的文件（写绝对路径）：`spec.md`、`plan.md`、`tasks.md`，存在的话加 `research.md`、`data-model.md`、`quickstart.md`、`contracts/`；宪法 `.specify/memory/constitution.md`；知识库协作规则 `~/Documents/PersonalVault/90-System/多agent协作规则.md`；以及本期涉及的代码和测试目录（按 plan.md 的“代码位置”列出）。
   - 把后面“原版检查说明”从“Goal”到“Provide Next Actions”之前的内容**原样复制**进去，当作检查方法；其中运行脚本那段改成“文件路径已在上面给出”，追加任务到 tasks.md 那段改成“**不要改 tasks.md**，把要追加的任务按 tasks.md 的格式（`- [ ] T0xx [P?] [US?] 描述 + 文件路径`，编号接着现有最大编号）写在报告最后一节”。
   - 加上这些要求：只读；宪法和知识库协作规则都当标准；每个问题编号写成 F1、F2……；全部用中文；结论先行。
   - **不要**放写代码、写规格时的聊天记录或你的看法。

3. **派出去**：
   - 用 `agent status` 找本期任务号，没有就 `agent new "<一句话：某项目某期收敛检查>" --dir <项目根目录>`。
   - 运行 `agent run <任务号> plan-review --dir <项目根目录> "只读。按 <任务书绝对路径> 做收敛检查，结果按任务书格式输出。"`，再 `agent wait <run>`。不要自己先查一遍。

4. **写回结论**：
   - 报告原样存成 `FEATURE_DIR/checks/收敛检查-YYYYMMDD.md`；明显误报的在后面注明“F2：不成立，理由……”。
   - 把成立的补充任务追加到 `tasks.md` 末尾一节 `## 收敛补充（YYYY-MM-DD）`，每条注明对应的 F 编号。已有任务不改不删。
   - 用白话向用户汇报：还缺几样、多严重、补了哪些任务。补充任务照常按协作规则派 Codex 写、astra 审，不用 `/speckit-implement`。
   - 审查方没跑成：如实说，不要自己顶替。

---

## 原版检查说明（交给审查方的检查方法，你不要自己执行）

{CORE_TEMPLATE}
