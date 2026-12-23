# desktop/ · 局部规范

触及 Electron 桌面端、内置浏览器、本地队列、MCP 宿主或双端打包时必读。全局规则见 [AGENTS.md](../AGENTS.md)。

## 关键入口

- 主进程与窗口壳层：[main.mjs](main.mjs)、[preload.cjs](preload.cjs)、[boundaries.mjs](boundaries.mjs)（安全偏好、允许域名与深色注入白名单）。
- 内置聊天浏览器与适配：[vela-browser.mjs](vela-browser.mjs)、[wa-adapter.mjs](wa-adapter.mjs)、[zalo-adapter.mjs](zalo-adapter.mjs)、[meta-adapter.mjs](meta-adapter.mjs)、[outbox.mjs](outbox.mjs)、[meta-outbox.mjs](meta-outbox.mjs)。
- 本地服务与 Bot 运行时：[local-server.mjs](local-server.mjs)（内嵌 PG17 守护）、[bot-runner.mjs](bot-runner.mjs)、[bot-automation-engine.mjs](bot-automation-engine.mjs)、[vela-core-host.mjs](vela-core-host.mjs)、[vela-core-stdio.mjs](vela-core-stdio.mjs)。
- 打包构建：[build.mjs](build.mjs)、[electron-builder.yml](electron-builder.yml)、[builtin-skills/](builtin-skills/)。

## 模块红线

1. **安全边界不可降级**：`boundaries.mjs` 中的 `securePreferences`（`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true`）与域名白名单严禁放宽。
2. **双平台兼容（Windows + macOS）**：路径、进程树清理（[bot-process-tree.mjs](bot-process-tree.mjs)）、快捷键与无边框顶栏必须同时考虑双端；后台启动或测试不得抢占用户桌面焦点。
3. **打包产物与技能明文**：改 `build.mjs` 或新增模块导入时，同步检查离线打包与适配器注入测试，保持 `builtin-skills/**/*.md` 明文可读，禁私自改动发送防重发占位锁与空闲锁语义。

## 必跑验证

- 快测：`npm run desktop:test`（单测单个文件：`node --test desktop/<file>.test.mjs`）
- 打包验证：`npm run desktop:build`
