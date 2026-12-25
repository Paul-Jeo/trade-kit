# 主动获客前端规范（`src/prospecting/`）

- **唯一真源**：类型与确定性规则统一复用 `src/prospect-types.ts`、`src/prospect-rules.ts` 与 `src/shared/prospecting-client.ts`，禁止前端自造平行校验或重复请求封装。
- **路由与可见性**：5 段顶 Tab 统一映射 `/prospecting/{research,leads,dossier,outreach,followups}`（兼容 `?tab=`）；对外展示模式、`/share/:token` 与免登录态下彻底隐藏页面并禁止任何 `/api/prospecting/*` 请求。
- **U04 市场研究**：仅「产品名称」必填即可启动 `createReport`；多条候选 HS 编码分离展示，切换口径调用 `selectHs(id, code, hsVersion)` 并以 `--warn` 语义 Token 标示「旧口径待重算」，保留历史版本与可追溯来源。
- **U05 找客与受控 Maps**：仅提供 `public_web` / `optional_api`（透明展示服务端 `fallbackReason`）/ `controlled_maps` 三种模式；严禁自动抓取 Maps、严禁社媒入口、严禁伪造自动发信按钮。7 互斥分桶默认显核心主桶并支持一键展开全部 7 桶与求和校验；排除项捞回后必须经 Toast 提供「撤销」回退。
- **并发退让与样式**：样式仅写 `src/styles/theme/prospecting.css`，严禁硬编码 hex 与装饰 Emoji；在 `≤1440px` 视口下，受控 Maps 右抽屉与全局 `312px` Bot 侧栏严格互斥退让，确保 `1440px / 1000px / 390px` 零横向溢出。
