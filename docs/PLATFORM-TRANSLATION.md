# 平台翻译密钥配置

> **v1.0 现状更新**：仓库已于 v1.0 彻底剥离 `server/private/` 的 Git 跟踪（见 `.gitignore` / `.dockerignore`），文档翻译现统一由 [server/translation-config.ts](../server/translation-config.ts)（`QUOTE_TRANSLATION_API_CONFIG` / 运行时配置卷 `/app/config`）驱动，保留兼容旧版环境变量回退。下方记录为早期平台凭据访问边界与安全约定参考。

## 文件与部署

配置文件是 `server/private/gemini-config.json`，只包含 `apiKey` 字段。它是后端文件，不在 `src`、`public` 或 `dist` 中，不通过前端环境变量注入。

Docker 构建将 `server` 目录复制到镜像。运行阶段将配置目录权限设为 `0700`、文件权限设为 `0600`，所有者设为应用用户 `node`。API 和翻译 Worker 的容器入口均选择 `/app/server/private/gemini-config.json`，不需要单独上传配置到服务器。

旧 Compose 中的配置卷仍保留，以免改变现有容器结构。镜像携带仓库配置时，容器入口覆盖旧 `QUOTE_GEMINI_CONFIG` 路径，选择镜像中的文件。显式设置的 `GEMINI_API_KEY` 或 `GEMINI_API_KEY_FILE` 仍可覆盖文件密钥。未部署新版镜像时，这些变更不会生效。

本机直接运行时，默认也读取 `server/private/gemini-config.json`。本机 `QUOTE_GEMINI_CONFIG` 可指定隔离测试或其他配置文件。显式指定的配置不存在时，不回退读取仓库中的真实密钥。

## 用户访问边界

- [默认免登录](TEAM-API.md)，访问者使用内置管理员身份。启用账号模式后，未登录访问以下服务返回 `401`。
- 可访问工作区的用户通过 `GET /api/translation-status` 读取是否已接入和工作空间用量，响应不包含密钥。写入返回 `405`。
- 旧 `/api/translation-config` 已关闭。通过访问检查后，所有角色均收到 `404`。详见[翻译服务入口](../server/localization-api.ts)。
- 生产服务只提供 `dist` 内的静态文件，不能通过文件路径下载后端配置。
- Vite 开发服务明确禁止访问 `server/private` 和 `.local`，包括原始文件和模块导入请求。
- 仓库和镜像的读取者仍可取得配置。前端访问限制不等于限制仓库或镜像的访问权限。

## 更新与验证

私有翻译配置不再由 Git 跟踪，统一通过运行时配置卷（[compose.yaml](../compose.yaml)）或环境变量注入；修改凭据无需重建镜像。按[发布流程](SERVER-DEPLOYMENT.md)核对上线流程，确认新配置实际生效。

构建后检查 `dist` 中没有真实密钥。使用合成密钥验证容器选择配置、接口权限和普通成员翻译流程。不得把真实密钥输出到检查日志。服务状态中的“已接入”仅说明后端读到配置，不证明 Google 已接受密钥；真实调用结果应单独验证。

## 本次验证（2026-10-14）

本机与 Docker 构建均通过。实际镜像以 `node` 用户读取到原密钥，目录权限为 `0700`，文件权限为 `0600`。本机和镜像中的前端构建产物均未检出该密钥。

16 项运维及配置边界测试、2 项翻译适配器测试通过。隔离 PostgreSQL 与浏览器流程验证普通成员使用平台凭据翻译、密钥接口关闭，以及匿名用户、管理员和成员都无法通过生产 HTTP 下载配置文件。开发服务的直接路径、原始文件、模块导入和文件系统路径请求均受阻。

这些检查没有调用真实 Gemini，不代表 Google 联通或正式服务器已运行新镜像。
