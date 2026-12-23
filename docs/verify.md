# Trade Kit 实跑验证指南（冷启动可执行）

本文档按「5 问法」面向首次接触本仓库的 Agent 编写，用于在不依赖开发库、不产生真实翻译费用的前提下，启动独立隔离实例并抓回可核验的真实运行证据。

## 0. 代码库 5 问画像

1. **Surface（入口面）**：
   - 主入口：Web SPA（React + Vite），核心路由 `/`（概览）、`/records`（订单记录）、`/orders/new` 与 `/orders/:id/:section`（四步订单向导）、`/customers`（独立 CRM）、`/library`（产品库）、`/glossary`（术语表）、`/knowledge`（知识库）、`/chat`（会话）、`/bots`（机器人）、`/settings`（设置）、`/share/:token`（公开只读分享页）。
   - 次入口：REST HTTP API（`server/api.ts`，注册表 `server/api-registry.ts`）、后台队列进程（`server/worker.ts` 渲染 PDF、`server/translation-worker.ts` 异步翻译）及 Electron 桌面端（`desktop/`）。
2. **Run（启动方式）**：
   - 先 `npm run build` 生成 `dist/`，再以独立临时 PostgreSQL 17 集群 + 随机空闲 `PORT` 启动 `node --experimental-strip-types server/api.ts`（需要真实 PDF/翻译队列时同库并行拉起 `server/worker.ts` 与 `server/translation-worker.ts`）。
   - 首次连接空库自动建表（`server/migrations.sql`）；默认免登录模式（`QUOTE_OPEN_ACCESS=1`）打开 `/` 会自动初始化空工作区，也可直接经由 `PUT /api/state` 写入合成测试数据。
3. **Drive（驱动手段）**：
   - HTTP 驱动：原生 `fetch` 访问 `/api/session`、`/api/state`、`/api/crm/*`、`/api/share`。
   - 浏览器驱动：本机 Chrome + `playwright-core`（见 `tests/runtime.ts` 的 `launchBrowser()`），严格使用语义角色/文案/路由（`getByRole`、`getByLabel`、显式 URL），不使用屏幕坐标或 Tab 顺序。
4. **Observe（观测证据）**：
   - 接口状态码与 JSON 载荷（修订号递增、金额口径、鉴权拦截）、PostgreSQL 刷新后持久化回读、Headless Chrome 整页截图、零 `pageerror`/`console.error` 列表及导出 PDF 字节校验。
5. **Isolate（并发隔离）**：
   - **支持多实例完全并跑**：只要每轮实例各自使用独立临时 PG 数据目录、独立动态空闲 PG/API 端口、独立 `QUOTE_PDF_ROOT` 与独立证据目录即可；严禁共享端口或连接开发/生产业务库。Windows 下若触及 LibreOffice，须把 `TEMP`/`TMP` 指向短纯英文目录。

---

## 1. Launch（隔离启动与真正就绪判据）

启动前确保已完成 `npm run build`（使 `dist/index.html` 与最新源码匹配），并使用动态空闲端口、唯一临时目录与全套隔离变量（涵盖新版统一翻译配置与旧版回退）：

```powershell
# 1) 设定本轮隔离目录（含 PID 与随机后缀防并发冲突；证据目录永久保留不被 Cleanup 删）
$stamp = "$(Get-Date -Format 'yyyyMMdd-HHmmss')-$PID-$([guid]::NewGuid().ToString('N').Substring(0,6))"
$runTmp = Join-Path $env:LOCALAPPDATA "Temp\tk-verify-$stamp"
$pgDir = Join-Path $runTmp 'pgdata'
$pdfDir = Join-Path $runTmp 'pdf'
$evidenceDir = Join-Path $PWD ".local\verify-evidence\$stamp"
New-Item -ItemType Directory -Force -Path $runTmp, $pdfDir, $evidenceDir | Out-Null

# 2) 动态申请两个本机空闲端口，避免与已有实例碰撞
function Get-FreePort {
  $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $l.Start(); $p = $l.LocalEndpoint.Port; $l.Stop(); return $p
}
$pgPort = Get-FreePort
$apiPort = Get-FreePort

# 3) 初始化并启动隔离 PostgreSQL 17（逐步核对退出码，失败即止）
& "$pgBin\initdb.exe" -D $pgDir -U postgres --auth=trust --encoding=UTF8 --no-locale
if ($LASTEXITCODE -ne 0) { throw "initdb failed ($LASTEXITCODE)" }
& "$pgBin\pg_ctl.exe" -D $pgDir -l (Join-Path $runTmp 'pg.log') -o "-p $pgPort -h 127.0.0.1" start
if ($LASTEXITCODE -ne 0) { throw "pg_ctl start failed ($LASTEXITCODE)" }
& "$pgBin\createdb.exe" -h 127.0.0.1 -p $pgPort -U postgres trade_kit_verify
if ($LASTEXITCODE -ne 0) { throw "createdb failed ($LASTEXITCODE)" }

# 4) 清空所有真实数据库与翻译凭据（含统一翻译 API、Chat OpenAI 回退及旧 Gemini/DeepSeek），启动隔离 API
Remove-Item Env:DATABASE_URL,Env:QUOTE_DATABASE_URL_FILE,Env:QUOTE_TRANSLATION_API_KEY,Env:QUOTE_TRANSLATION_BASE_URL,Env:QUOTE_TRANSLATION_MODEL,Env:QUOTE_CHAT_OPENAI_API_KEY,Env:QUOTE_CHAT_OPENAI_BASE_URL,Env:QUOTE_CHAT_OPENAI_MODEL,Env:GEMINI_API_KEY,Env:GEMINI_API_KEY_FILE,Env:DEEPSEEK_API_KEY -ErrorAction SilentlyContinue
$env:LC_ALL = 'en_US.UTF-8'
$env:PORT = "$apiPort"
$env:QUOTE_API_HOST = '127.0.0.1'
$env:QUOTE_OPEN_ACCESS = '1'
$env:DATABASE_URL = "postgresql://postgres@127.0.0.1:$pgPort/trade_kit_verify"
$env:QUOTE_PDF_ROOT = $pdfDir
$env:QUOTE_TRANSLATION_API_CONFIG = Join-Path $runTmp 'no-translation.json'
$env:QUOTE_CHAT_OPENAI_CONFIG = Join-Path $runTmp 'no-chat-openai.json'
$env:QUOTE_GEMINI_CONFIG = Join-Path $runTmp 'no-gemini.json'
$env:QUOTE_DEEPSEEK_CONFIG = Join-Path $runTmp 'no-deepseek.json'
$apiProc = Start-Process -FilePath 'node' -ArgumentList '--experimental-strip-types','server/api.ts' -PassThru -NoNewWindow
```

**真正可用判据（缺一不可，仅 TCP 端口监听不算就绪）**：
1. 本轮 `$apiProc` 仍存活，且 `127.0.0.1:$apiPort` 的监听进程 PID 确为 `$apiProc.Id`（防止误连旧实例）；
2. `GET http://127.0.0.1:$apiPort/api/session` 返回 HTTP `200` 且 JSON 含布尔字段 `configured`；
3. `GET http://127.0.0.1:$apiPort/api/state` 返回 HTTP `200`（已有工作区）或 `404`（空库且 `migrations.sql` 建表已完成，非 `500`/`503`）。

---

## 2. Doctor（1 条只读健康检查）

确认本轮进程存活、端口归属本轮 PID、静态产物与 `dist/index.html` 一致、且隔离库确实为空白/可读写：

```powershell
if ($apiProc.HasExited) { throw "API process exited early ($($apiProc.ExitCode))" }
$owner = (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $apiPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess
if ($owner -ne $apiProc.Id) { throw "Port $apiPort owned by PID $owner, expected $($apiProc.Id)" }
node --input-type=module -e "
import {readFileSync} from 'node:fs';
const base = 'http://127.0.0.1:' + process.env.PORT;
const [htmlRes, sessRes, stateRes] = await Promise.all([
  fetch(base + '/'),
  fetch(base + '/api/session'),
  fetch(base + '/api/state'),
]);
const html = await htmlRes.text();
const diskHtml = readFileSync('dist/index.html', 'utf8');
const session = await sessRes.json();
const report = {
  base,
  pid: Number(process.env.VERIFY_API_PID || 0),
  htmlOk: htmlRes.status === 200 && html === diskHtml,
  sessionStatus: sessRes.status,
  configured: session.configured,
  openAccess: session.openAccess,
  stateStatus: stateRes.status,
  dbReady: stateRes.status === 200 || stateRes.status === 404,
};
console.log(JSON.stringify(report, null, 2));
if (!report.htmlOk || !report.dbReady || typeof report.configured !== 'boolean') process.exit(1);
"
```

---

## 3. Drive（真实用户路径驱动配方）

走真实页面与真实 HTTP 接口，不调用内部 setter 或测试后门：

1. **写入或创建工作区与示例公司**：打开 `http://127.0.0.1:$apiPort/`（免登录自动初始化空工作区并落库），或在公司选择页创建/选中默认公司（东明）；验证 `GET /api/state` 返回 `revision >= 1`。
2. **创建跨单据测试订单（100 瓶×1 已成交 + 500 瓶×0.9 仅报价 + 运费 30 - 折扣 10）**：
   - 在浏览器经 `/orders/new` 创建订单（或通过正常 `PUT /api/state` 保存带上述产品的订单并打开 `/orders/<id>/preview`），核对：
     - 报价单视图：总数 `600`，合计 `570.00`；
     - 形式发票 PI 视图：总数 `100`，合计 `120.00`。
   - 刷新浏览器（`page.reload()`），确认数据从 PostgreSQL 完整回读，且页面 `pageerror` / 控制台 `error` 均为 `0`。
3. **验证独立 CRM 与展示模式**：导航至 `/customers`，确认页面渲染正常、无飞书同步/导入旧入口；开启对外展示模式后确认内部客户资料自动隐藏。

---

## 4. Evidence（不可被清理删除的证据清单）

将所有证明材料统一写入 `$evidenceDir`（如 `.local/verify-evidence/<timestamp>/`，已由 `.gitignore` 忽略，**绝不提交入库**）：

- `doctor.json`：Doctor 健康检查结果（含 `htmlOk`、`dbReady`、`openAccess`）
- `roundtrip.json`：真实 HTTP 读写修订号变化、报价单 vs PI 金额核对与持久化回读摘要
- `overview.png`、`order-preview.png`、`customers.png`：Headless Chrome 真实页面截图
- `console-errors.json`：浏览器全程捕获的 `pageerror` 与 `console.error`（预期均为空数组 `[]`）

---

## 5. Cleanup（精确收尾，不误杀、不删证据）

```powershell
# 1) 只按本轮记录的 PID 停止 API 进程，严禁按进程名误杀
if ($apiProc -and -not $apiProc.HasExited) { Stop-Process -Id $apiProc.Id -Force }

# 2) 停止并清理本轮隔离 PostgreSQL 与临时目录（绝不触碰 $evidenceDir）
& "$pgBin\pg_ctl.exe" -D $pgDir -m immediate stop
Remove-Item -Recurse -Force $runTmp

# 3) 核实证据仍在且仓库工作树未被污染
Test-Path (Join-Path $evidenceDir 'roundtrip.json')
git status --short
```

---

## 6. Feature Map（核心业务路径与 Gotchas）

| 路径 | 入口与驱动步骤 | 预期终态 | Gotchas（常见陷阱） |
| --- | --- | --- | --- |
| **1. 一单五证金额与持久化** | `/` 选公司 → `/orders/new` 录入 100 瓶×1（成交）+ 500 瓶×0.9（仅报价）+ 运费 30 - 折扣 10 → 切报价单/PI → 刷新 | 报价单 600 瓶 / `570.00`；PI 100 瓶 / `120.00`；去掉「仅报价」后两者均为 `570.00`；刷新后数据不丢 | 金额由 `src/domain.ts` + `src/documents.ts` 唯一计算；空库种子需先 `saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {...newCompany(), ...})`；阶段字段在 `order.doc.stage`（取值 `quote` / `deal` / `ship`）；`PUT /api/state` 载荷键为 `baseRevision` 且须带同源 `Origin` 头 |
| **2. 独立 CRM 与展示模式** | `/customers` 新建客户 → 记一笔跟进 → 切列表/看板/时间线 → 开启对外展示模式 | CRM 全部读写落库 PostgreSQL；开启 `clientMode` 后隐藏内部备注、客户列表，且延迟到达的跟进回执不弹客户姓名 | `/api/crm/feishu-*` 已永久移除（未登录 `401`、已登录 `404`） |
| **3. 模板预览与 PDF 导出** | `/orders/:id/preview` 切中/越版式 → 预览与下载 → 查看 `/orders/:id/history` | 历史 PDF 不可变归档；预览失败可重试且不丢草稿；旧多方案报价单逐字节不变 | Windows 跑含 Excel 模板测试需配置 `QUOTE_SOFFICE` 与纯 ASCII `TEMP`/`TMP`；非基线字体会跳过 7 项文本比对 |
| **4. 账号隔离与公开分享** | 设 `QUOTE_OPEN_ACCESS=0` 启动 → 生成 `/share/:token` → 匿名访问分享页与 `/api/state` | 匿名访问 `/share/:token` 可读且脱敏（无内部备注/成本）；匿名访问 `/api/state` 返回 `401` | 不要用免登录模式验证匿名拦截，须显式传 `QUOTE_OPEN_ACCESS=0` |
| **5. 桌面端构建与单测** | `npm run desktop:test`、`npm run desktop:build` | 桌面端单测全绿、构建产物无报错 | 桌面端专属逻辑在 `desktop/`，Web 构建不依赖 Electron 原生模块 |
