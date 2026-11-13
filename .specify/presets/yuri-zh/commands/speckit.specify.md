---
description: 规格：按用户描述写这一期的 spec.md。
strategy: append
---

## 本预设的约定（优先于上面的英文说明）

- **全部用中文写**，包括 spec.md 和 `checklists/requirements.md` 里的标题和检查项；写给不懂代码的人看，术语第一次出现时加一句白话解释。`NEEDS CLARIFICATION` 这个英文标记保留。
- **不要限制待澄清的数量**：上面英文说明里“最多 3 个 NEEDS CLARIFICATION”的限制不适用。拿不准、会影响结果的地方都标出来，留给 `__SPECKIT_COMMAND_CLARIFY__`（本预设的 Grill Me 版，不设题数上限）去问。上面英文说明里“在 specify 这一步当场向用户提最多 3 个问题”的做法也不用：这一步只标出来，不问用户，全部交给澄清。
- 先读宪法和它第一条引用的知识库《多 agent 协作规则》，已定死的事直接写进规格，不当成待澄清。
- 规格里一定要写清“这一期不做什么”和“会写什么数据、发什么消息、用谁的凭证”。
- 不写真实人名、客户名，用代号。
- 写完后的下一步是 `__SPECKIT_COMMAND_CLARIFY__`，不要跳过。
