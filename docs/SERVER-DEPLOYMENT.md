# 服务器部署与 GitHub 自动更新

部署日期：2026-10-14。

## 访问和运行位置

- 正式入口：https://paulzhou.xyz/ 。沿用现有 Cloudflare Tunnel 与 HTTPS 入口。
- SSH 配置名称：`paulzhou-us`。
- GitHub 仓库：`Paul-Jeo/trade-kit`。
- 当前发布分支：`main`。2026-12-08 已将原 `codex/bilingual-local-v1` 的完整线上版本快进合入主分支，保留全部提交历史；服务器自动更新跟随 `main`。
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

日常发布流程为：功能分支开发并验证 → 合入 `main` → 服务器定时检查并部署。原 `codex/bilingual-local-v1` 保留作为历史分支，不再作为发布入口。更新脚本使用明确的远端引用拉取 `main`，也适用于最初仅拉取旧发布分支的服务器仓库。

```sh
systemctl status trade-kit-update.timer
systemctl list-timers trade-kit-update.timer
journalctl -u trade-kit-update.service -n 80 --no-pager
cat /etc/trade-kit/deployed.sha
/usr/local/bin/trade-kit-compose ps
/usr/local/bin/trade-kit-compose exec api node ops/check.mjs --url http://127.0.0.1:3000
```

手动立即检查使用 `systemctl start trade-kit-update.service`。暂停自动更新使用 `systemctl stop trade-kit-update.timer`。这些命令不会删除持久卷。不要执行 `docker compose down -v`。

## 定时备份

状态：脚本已写好并在本机用测试库演练通过，**还没有装到服务器上**。装好以前，线上仍然只有“每次更新前备份一次”。

### 做什么

- 每天服务器时间 03:30 左右（最多晚 10 分钟）备份一次数据库，存在 `/var/backups/trade-kit/daily/`，每份是一个带日期的文件夹，例如 `scheduled-20261114T033012Z`（时间是世界标准时间）。里面有数据库备份文件、校验值和“已完成”标记，和 `ops/backup.mjs` 手动备份的格式一样。
- 备份成功后，删除超过 14 天的定时备份；但无论多旧，最新的 3 份完整备份一定保留。
- 只删它自己生成的 `scheduled-日期` 文件夹。更新前备份（`/var/backups/trade-kit/pre-deploy-*.dump`）、数据库、持久卷都不动。
- 备份失败时：不删任何旧备份，任务标记为失败，日志里写 `Trade Kit scheduled backup FAILED` 和原因。日志不写数据库密码。
- 如果正好在自动更新，备份会等更新做完再开始；自动更新碰到正在备份，会等下一次检查（约 2 分钟后）再更新。
- 备份时会临时起一个应用容器去读数据库，做完自动删掉，不影响正在运行的网站，也不改数据。
- 保留天数、最少保留份数、存放位置写在 `/etc/trade-kit/backup.env`（样例：`ops/deploy/backup.env.example`），改了下次备份就生效，不用重新安装。备份时间写在 `trade-kit-backup.timer` 的 `OnCalendar=` 一行。

### 怎么装到服务器上

先确认这些文件已经在服务器的 `/root/repo/trade-kit/ops/deploy/` 里（推送到发布分支并自动更新后就有；也可以单独拷过去）。然后用 root 依次执行：

```sh
cd /root/repo/trade-kit
install -m 755 ops/deploy/backup.sh /usr/local/sbin/trade-kit-backup
install -m 644 ops/deploy/trade-kit-backup.service ops/deploy/trade-kit-backup.timer /etc/systemd/system/
test -e /etc/trade-kit/backup.env || install -m 600 ops/deploy/backup.env.example /etc/trade-kit/backup.env
systemctl daemon-reload
systemctl start trade-kit-backup.service
ls -l /var/backups/trade-kit/daily/
systemctl enable --now trade-kit-backup.timer
```

每条做什么：

1. 进入服务器上的代码目录。不改数据。
2. 把备份脚本装成 `/usr/local/sbin/trade-kit-backup`。只复制文件，不改数据。
3. 把“备份任务”和“每天定时”两个系统设置文件放进系统目录。只复制文件，不改数据。
4. 如果还没有设置文件，就放一份默认设置（14 天、至少 3 份）；已有就不覆盖。不改数据。
5. 让系统读到新加的设置。不改数据。
6. 立刻手动备份一次，确认能跑通。只读数据库，在 `/var/backups/trade-kit/daily/` 里新增一个备份文件夹，不改数据库。第一次大概要几秒到几分钟。
7. 看看备份文件夹在不在，里面应有 `database.dump`、`manifest.json`、`COMPLETE`。不改数据。
8. 打开每天定时，并设置成开机自动生效。不改数据。

服务器上的脚本不会随仓库自动更新；以后改了 `ops/deploy/backup.sh` 或这两个系统设置文件，要重新执行第 2、3、5 条才生效。

### 怎么看是否在跑

```sh
systemctl list-timers trade-kit-backup.timer
systemctl status trade-kit-backup.service
journalctl -u trade-kit-backup.service -n 50 --no-pager
tail -n 20 /var/backups/trade-kit/daily/backup.log
ls -l /var/backups/trade-kit/daily/
du -sh /var/backups/trade-kit/daily/
```

依次是：下次什么时候备份；上一次成功还是失败；系统日志里的最近记录；备份文件夹里自带的记录（每次开始、完成、删了哪份、失败原因）；现有哪些备份；一共占多少磁盘。这些命令都只看不改。日志里出现 `FAILED` 就是那次没备份成功，旧备份都还在。

暂停定时备份用 `systemctl disable --now trade-kit-backup.timer`，不会删已有备份。

### 怎么手动恢复

恢复只恢复到一个**新的空数据库**里，正在用的 `trade_kit` 不动。确认新库没问题后，要不要让网站换用它，交给维护人员另外处理。

```sh
d=/var/backups/trade-kit/daily/scheduled-20261114T033012Z
sha256sum "$d/database.dump"; grep sha256 "$d/manifest.json"
/usr/local/bin/trade-kit-compose exec -T postgres createdb -U postgres --owner=trade_kit trade_kit_restore_20261114
/usr/local/bin/trade-kit-compose exec -T postgres pg_restore -U postgres --no-owner --no-acl --role=trade_kit --exit-on-error --single-transaction -d trade_kit_restore_20261114 < "$d/database.dump"
/usr/local/bin/trade-kit-compose exec -T postgres psql -U postgres -d trade_kit_restore_20261114 -c 'SELECT count(*) FROM quote_heads'
```

每条做什么：

1. 选要恢复的那份备份（把文件夹名换成 `ls` 看到的实际名字）。不改数据。
2. 算一遍备份文件的校验值，再显示备份时记下的校验值，两串一样才继续。不改数据。
3. 新建一个空数据库 `trade_kit_restore_20261114`（名字自己定，必须是没用过的；同名已存在会直接报错，不会覆盖）。只新增一个库，不碰 `trade_kit`。
4. 把备份内容放进这个新库，出错就整个撤回。只写新库。
5. 数一下新库里有多少张订单，和网站上大致对得上就说明恢复成功。不改数据。

也可以用 [运维说明](OPERATIONS.md) 里的 `ops/backup.mjs restore`，备份格式相同。演练用的新库用完后请维护人员删除；不要执行 `docker compose down -v`。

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

发布后应继续用真实业务样例核对专业译文与复杂排版。初始资源限额是3核4GB服务器上的部署配置，不是容量承诺。更新前备份保存在 `/var/backups/trade-kit`，备份含业务数据，应保持私有；更新前备份和旧镜像仍不会自动删除。每天的定时备份和清理见上文“定时备份”（尚未安装）。
