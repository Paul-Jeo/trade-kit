# 服务器部署与 GitHub 自动更新

部署日期：2026-10-14。

## 访问和运行位置

- 正式入口：https://paulzhou.xyz/ 。沿用现有 Cloudflare Tunnel 与 HTTPS 入口。
- SSH 配置名称：`paulzhou-us`。
- GitHub 仓库：`Paul-Jeo/trade-kit`。
- 当前发布分支：`codex/bilingual-local-v1`。`main` 仍只有早期 PRD，不作为本次部署源。
- 服务器源码：`/root/repo/trade-kit`。
- 版本目录：`/var/lib/trade-kit/releases/<commit>`，`current` 指向已运行版本。
- 外部配置：`/etc/trade-kit`；数据库连接文件在其 `secrets` 子目录。
- 字体：`/opt/trade-kit/fonts`。中文使用 Noto Sans SC TrueType 的 400/700 静态实例，拉丁及越南语使用 Noto Sans；保留 OFL 许可与文件校验值。

应用使用仓库 Dockerfile 和 Compose，运行 API、PDF Worker、翻译 Worker、PostgreSQL 17 四个容器。数据库、PDF 与 Gemini 配置使用持久卷。应用仅绑定主机回环 `127.0.0.1:3300`，Nginx 的原有回环入口 `8080` 转发到该端口，数据库不发布公网端口。

原 NS 网站的服务 `ns-server` 已停止并禁用自启动；原代码和原 PostgreSQL 数据保留。原 Nginx 配置备份位置记录在 `/etc/trade-kit/old-site-backup`。

## 自动更新

`trade-kit-update.timer` 在服务器启动后及每次检查结束约2分钟后运行，另有最多10秒随机延迟。它使用仅对此仓库有只读权限的专用 SSH deploy key 拉取发布分支，不依赖任何人的桌面或 GitHub 登录状态。

当远端提交未变化时不重启。发现快进更新时：准备独立版本目录、构建镜像、验证字体、备份数据库、切换三个应用容器、检查 API 和数据库状态，最后更新部署提交记录。构建失败保留旧版本；切换健康检查失败尝试恢复上一应用镜像，不自动覆盖数据库。

为避免无人值守变更数据库结构，`server/migrations.sql`、`compose.yaml` 或 `ops/init-app-role.sql` 变化时暂停自动部署，保持正在运行的版本。此类更新需先进行迁移或容器配置评审，再由维护人员更新。非快进历史和服务端工作区修改也会拒绝自动覆盖。

源文件位于 `ops/deploy/`；服务器安装的是已审阅副本，修改运维脚本后需要显式重新安装，不会自动执行仓库中的新运维脚本。

```sh
systemctl status trade-kit-update.timer
systemctl list-timers trade-kit-update.timer
journalctl -u trade-kit-update.service -n 80 --no-pager
cat /etc/trade-kit/deployed.sha
/usr/local/bin/trade-kit-compose ps
/usr/local/bin/trade-kit-compose exec api node ops/check.mjs --url http://127.0.0.1:3000
```

手动立即检查使用 `systemctl start trade-kit-update.service`。暂停自动更新使用 `systemctl stop trade-kit-update.timer`。这些命令不会删除持久卷。不要执行 `docker compose down -v`。

## 账号和翻译

首次管理员通过容器内部回环接口初始化，网站外部的 `/api/setup` 已在 Nginx 禁止访问。管理员初始凭据保存在服务器 `/etc/trade-kit/admin-login.json`，该文件仅 root 可读；凭据内容不进入 Git。应用会话 Cookie 使用 Secure、HttpOnly 和 SameSite。

初次部署时未配置 Gemini API 密钥。后续版本按 [平台密钥配置](PLATFORM-TRANSLATION.md) 携带私有仓库中的配置文件，容器后端直接读取；网页不提供密钥配置入口。实际配置、代码发布和真实模型联通应分别验证。中文 PDF 不调用模型。服务器不会复用原站的模型凭据。

## 已完成的部署验证

- 真实构建 TypeScript 和 Vite，并运行容器镜像。
- Noto 中文和越南语字形样例通过 ReportLab 读取检查。
- 登录接口与 Secure 会话验证通过。
- 合成中文报价通过真实 API、PDF 队列、Worker 和下载接口，图片与总金额经页面检查。
- 合成越南语数据完成实际 PDF 渲染和页面检查；该项不包含真实模型调用。
- 公网 HTTPS 返回 Trade Kit 页面，浏览器会话可进入工作台。

发布后应继续用真实业务样例核对专业译文与复杂排版。初始资源限额是3核4GB服务器上的部署配置，不是容量承诺。更新前备份保存在 `/var/backups/trade-kit`，备份含业务数据，应保持私有；尚未设置自动删除历史备份和旧镜像。
