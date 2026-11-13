# 中文 PDF 运行与布局说明

## 使用

填写报价后进入“完整预览”，系统自动生成并显示 PDF，无需再次点击生成。生成成功后可逐页检查、打开原文件或下载。预览图片从同一 PDF 渲染，不再用另一份 HTML 充当完整文件预览。修改内容会使旧预览失效，返回预览页后自动生成当前修订。

当前只在本机运行，不调用翻译服务。浏览器草稿仍存 localStorage。刷新或再次进入 PDF 页面后会自动生成；旧文件保留在磁盘，但尚未提供历史文件列表。

## 排版规则

沿用 baojia-biao-chuli 的 dongming-blue-1.2.0 视觉参考：双栏抬头、蓝色章节条、一至三段正文、浅蓝合计区、红色总额。项目使用独立适配器，没有改动技能原渲染器，也没有直接套用其 USD 专用数据契约。

- 字段少时按纸张宽度排表；字段多时保留基础计价列在核心表，自定义字段顺序分组；每组重复序号和产品名称，保留全部已填内容，省略没有内容的扩展组。
- 普通产品行尽量保持完整；超长规格展开为产品下方全宽续段，跨页保留产品身份。表头重复，页脚显示真实页数。
- 合计只在所属方案末尾出现一次；常规费用和合计与最后一条明细共同分页，避免孤立总额。
- 空图片栏、空规格和全空新增列省略；无客户信息时不预留整块空白。单个未命名方案不显示占位标题。
- 支持 A4 纵/横向及现有单币种规则。普通新增数字列仅展示。金额在 Python 使用 Decimal 复算。
- 当前仅支持默认模块顺序：公司抬头、客户与报价信息、产品报价方案、条款与说明、页脚。变更顺序的模板明确报错，需恢复顺序后新建报价。完整可配置版式是后续任务。

## 开发运行

Node.js 24+。PDF 需要 Python、ReportLab、Pillow、pypdf 和 pypdfium2。本机默认使用 Codex bundled Python；其他机器可配置自己的环境：

```sh
python3 -m venv .venv
.venv/bin/pip install -r server/pdf/requirements.txt
QUOTE_PYTHON="$PWD/.venv/bin/python" npm run dev -- --port 5173
```

macOS 默认使用系统 STHeiti Light/Medium 和 Arial/Arial Bold 字体。其他环境需提供许可允许嵌入的中文与拉丁字体，通过 QUOTE_FONT_ZH、QUOTE_FONT_ZH_BOLD、QUOTE_FONT_LATIN、QUOTE_FONT_LATIN_BOLD 指定文件路径；没有字体时明确报错。

`npm run preview` 也加载本机 PDF API。仅部署 dist 静态文件无法生成 PDF。生产部署需要独立受控服务、认证、存储与任务管理，不能把当前开发服务器当生产服务。

## 接口与文件

- POST /api/pdf：接收当前报价快照，校验必填项、数值、字段和图片，返回文件地址、页面地址、页数、修订、版本和 SHA-256。
- GET /api/pdf/:id/quote.pdf：原文件；加 ?download=1 返回下载。
- GET /api/pdf/:id/page-N.png：实际 PDF 页面图。
- 文件保存在 output/pdf/generated/:id，manifest.json 记录当前文件元数据。输出与临时测试目录不进 Git。
- 请求最多 40MB，单张图片最多 10MB，只接收 PNG/JPEG/WebP 内嵌数据，不抓取远程图片。单进程同时一个生成任务，限时 60 秒，最多 100 页；失败显示原因，可重试。当前没有生产任务队列或访问权限系统。

## 回归

```sh
npm test
npm run build
node --experimental-strip-types tests/pdf/fixtures.ts
"${QUOTE_PYTHON:-$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3}" tests/pdf/check.py
```

测试输出在 tmp/pdfs/regression。文字检查之外必须逐页查看 page-N.png；检查产品身份、表头、图片、合计、条款与页码。测试图片 tests/pdf/assets/qa-reference-bottle.jpg 复制自技能 QA 参考素材，仅用于开发测试，不会自动加入用户报价。

## 编号与表头（2026-10-12 修订）

用户填写报价编号，不再填写报价名称。文件名：报价单_<报价编号>_中文版.pdf；修订仍记录在文件元数据及页脚。产品型号独立列。数量/单价单位统一放表头，数据格不重复；不同单位的连续产品分别成表，保持产品顺序。

自动预览请求会合并同一份内容的进行中请求，防止页面重复挂载引发重复任务；离开页面后的旧结果不再写入界面。失败时显示原因并提供重试。

## 1.2 排版修订（2026-10-12）

- 完全相同的整个条款块（含贸易条款和行顺序）合并，并明确适用方案；部分相同或顺序不同的内容保留原方案完整条款。
- 方案补充字段置于所属方案合计前，以“方案名｜字段：值”明确归属。费用名称保留原文，同行表明固定费用，避免重复追加另收。
- 客户/贸易信息与编号/日期/币种分语义双栏；无左栏内容时收起该栏。长字段允许续页，图片标签和图片同页。
- 数字使用 Arial，合计 Arial Bold 14.3 pt；表头居中、数字右对齐；标题两侧细线恢复。普通表格行上下留白从 6 pt 调整为 4 pt，字号不缩小。
- 浏览器原 demo 修订 12 从两页变为一页，输入未修改，合计仍为 1,800.00 / 6,450.00 USD。代码版本不改变旧 PDF 文件。

专项验证命令及结果见 [独立验收记录](history/验收/PDF-REVIEW-ACCEPTANCE.md)。本轮修改对象为实际 PDF 渲染器，填单侧的小幅 HTML 排版参考仍不承诺与实际 PDF 像素一致。
