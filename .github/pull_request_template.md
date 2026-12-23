## Why · 意图

<!-- 首句用 1–2 句白话写清用户感知变化；再对照 SPEC.md 或 docs/REQUIREMENTS.md 说明要解决的问题与目标边界。 -->

## What changed · 改动

<!-- 写明用户可见变化（行为或 UI 改动写清「改前 → 改后」）、涉及模块及明确不改动的内容；UI 改动贴脱敏截图/录屏（禁提交图片进 Git），纯后端写明无视觉变更。 -->

## Risk & Rollback · 风险与回退

<!-- 说明兼容性、权限、数据与部署影响及回退步骤。Ready PR 在 CI 全绿后自动合并进 main（ops/deploy/update.sh 跟踪上线），暂缓合并请开 Draft PR。 -->

## Verification · 验证

<!-- 写明基线、环境、npm run verify / desktop:test 等实测结果、代表性样例与未执行项；凭据、日志和临时产物不得随提交上传。 -->
