## Why · 意图

对照 [SPEC.md](../SPEC.md) 或 [现行需求](../docs/REQUIREMENTS.md)，说明本次改动要解决的问题与目标边界。

## What changed · 改动

写明用户可见变化、涉及的模块，以及明确不改动的内容。

## Risk & Rollback · 风险与回退

说明兼容性、权限、数据与部署影响及回退步骤。非 Draft 且未标 `no-auto-merge` 的 PR 在 CI 全绿后将自动合并；合入 `main` 会被 `ops/deploy/update.sh` 跟踪部署，如需暂缓请改开 Draft PR 或加 `no-auto-merge` 标签。

## Verification · 验证

- [ ] 写明基线、验证版本、环境、`npm run verify` 结果和跳过项。
- [ ] 给出代表性样例的输入、预期、实测及失败恢复证据。
- [ ] 按范围列出运维、Chrome、容器构建及多模型审查结论，注明未执行项。

截图按需脱敏后贴在此处。凭据、日志、本地代理配置和临时产物不得随提交上传。
