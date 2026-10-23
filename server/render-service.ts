import { applyTranslations, type Localization } from "../src/localization.ts";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { store, hash, quoteHash, workspaceId } from "./store.ts";
import { ApiError } from "./validation.ts";
import { docTypeNames, type DocType, type Quote } from "../src/domain.ts";
import { documentView, packingSummary, orderLayout } from "../src/documents.ts";
export const pdfRoot = resolve(
  process.env.QUOTE_PDF_ROOT || "output/pdf/generated",
);
export const python =
  process.env.QUOTE_PYTHON ||
  join(
    homedir(),
    ".cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3",
  );
export const chinesePdfFilename = (number: string, docName = "报价单") =>
  `${docName}_${number.trim()}_中文版.pdf`;
const exec = promisify(execFile);
// Capture the code this process loaded, not just the Python files read at render
// time. An old worker must not claim it renders with a newly loaded API pipeline.
const pipeline = await Promise.all([
  "server/render-service.ts", "src/localization.ts", "src/domain.ts",
  "src/company-vietnamese.ts", "src/translation-numbers.ts",
  "src/quote-regions.ts", "src/documents.ts",
].map(async path => [path, hash(await readFile(resolve(path), "utf8"))]));
export async function rendererFingerprint(q?: Quote) {
  const renderer = await readFile(resolve("server/pdf/render.py"));
  const style = await readFile(resolve("server/pdf/style-reference.json"));
  const config = JSON.parse(style.toString());
  const fonts: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(
    config.fonts as Record<string, { path: string; fallback?: string }>,
  )) {
    const path = process.env["QUOTE_FONT_" + key.toUpperCase()] || entry.path;
    fonts[key] = {
      path,
      hash: await readFile(path).then(bytes => hash(bytes.toString("base64"))).catch(error => {
        if (entry.fallback && error.code === "ENOENT") return { fallback: entry.fallback };
        throw error;
      }),
    };
  }
  const versions = await exec(
    python,
    [
      "-c",
      "import sys, json, importlib.metadata as m; print(json.dumps({'python':sys.version,'deps':{p:m.version(p) for p in ['reportlab','Pillow','pypdf','pypdfium2']}},sort_keys=True))",
    ],
    { timeout: 10000, maxBuffer: 1024 * 1024 },
  );
  return hash({
    pipeline,
    orderLayout: q?.docType === "order" ? await resolvedLayout(q) : undefined,
    renderer: hash(renderer.toString("base64")),
    style: hash(style.toString("base64")),
    requirements: hash(
      (await readFile(resolve("server/pdf/requirements.txt"))).toString(),
    ),
    fonts,
    versions: versions.stdout.trim(),
    environment: process.env.QUOTE_RENDERER_DEPENDENCY_ID || "",
    python,
  });
}
export const cacheKey = (q: Quote, fingerprint: string, localization?: Localization, view?: DocType) =>
  hash({
    ...(view ? { view } : {}),
    workspaceId,
    quoteId: q.id,
    revision: q.revision,
    contentHash: quoteHash(q),
    language: localization ? "vi" : "zh",
    ...(localization ? {localizationHash:hash(localization)} : {}),
    template: q.template,
    rendererHash: fingerprint,
  });
export async function render(
  q: Quote,
  key: string,
  fingerprint: string,
  job: { id: string; token: string },
  signal: AbortSignal,
  localization?: Localization,
  view?: DocType,
) {
  if ((await rendererFingerprint(q)) !== fingerprint)
    throw new ApiError(409, "渲染环境已更新，请重新生成");
  // Validate translation before spawning Python; invalid input must not leave a
  // subprocess waiting for stdin until the render timeout.
  if (view === "contract" && !localization)
    throw new ApiError(400, "合同是中越对照的，请先生成越南文再预览");
  // An order renders one document view; translations apply to the order first.
  const layout = await resolvedLayout(q);
  const source = localization ? applyTranslations(q, localization.entries) : q;
  const shown: Quote = view ? documentView(source, view) : source;
  if (q.docType === "order") shown.template = {...shown.template, layout};
  // A contract prints Chinese and Vietnamese side by side, so it keeps both versions.
  const translated = view === "contract" ? {...documentView(q, "contract"), template: shown.template, _vi: shown} : localization ? {...shown, _language: "vi"} : shown;
  // Packing totals are calculated once in TypeScript so the editor and PDF agree.
  const formalInput = localization && shown.template.layout === "formal" ? {...translated, _companyZh: q.company} : translated;
  const input = view === "packing" || (view && view !== "contract" && shown.template.packingColumns) ? {...formalInput, _packing: packingSummary(shown)} : formalInput;
  const id = randomUUID();
  const dir = join(pdfRoot, id);
  await mkdir(dir, { recursive: true });
  try {
    const output = await new Promise<string>((ok, fail) => {
      const child = spawn(
        python,
        [resolve("server/pdf/render.py"), join(dir, "quote.pdf")],
        { stdio: ["pipe", "pipe", "pipe"], signal, env: {...process.env, QUOTE_PREVIEW_SCALE: "3"} },
      );
      let stdout = "",
        stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        fail(new Error("生成超过60秒，请拆分报价后重试"));
      }, 60000);
      child.stdout.on("data", (b) => {
        stdout += b;
        if (stdout.length > 1024 * 1024) child.kill("SIGKILL");
      });
      child.stderr.on("data", (b) => {
        stderr = (stderr + b).slice(-30000);
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        fail(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        code === 0
          ? ok(stdout)
          : fail(new Error(stderr.trim() || "PDF 生成失败"));
      });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(input));
    });
    if (signal.aborted) throw new Error("Worker 已停止");
    if ((await rendererFingerprint(q)) !== fingerprint)
      throw new ApiError(409, "渲染环境已更新，请重新生成");
    const result = JSON.parse(output);
    const docName = view ? docTypeNames[view] : "报价单";
    const number = view ? q.doc!.docs![view].number : q.number;
    const manifest = {
      ...result,
      id,
      language: localization ? "vi" : "zh",
      ...(localization ? {localizationId:localization.id,localizationVersion:localization.version} : {}),
      filename: view === "contract" ? `${docName}_${number.trim()}_中越对照.pdf` : localization ? `${docName}_${number.trim()}_越南语版.pdf` : chinesePdfFilename(number, docName),
      ...(view ? { view, number } : {}),
      url: `/api/pdf/${id}/quote.pdf`,
      downloadUrl: `/api/pdf/${id}/quote.pdf?download=1`,
      pages: result.pages.map((p: { file: string }) => ({
        ...p,
        url: `/api/pdf/${id}/${p.file}`,
      })),
      createdAt: new Date().toISOString(),
      quoteId: q.id,
      workspaceId,
      contentHash: quoteHash(q),
      templateVersion: q.template.version,
      rendererHash: fingerprint,
    };
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify(manifest, null, 2),
    );
    const files: Record<string, Buffer> = {};
    for (const name of [
      "quote.pdf",
      "manifest.json",
      ...result.pages.map((p: { file: string }) => p.file),
    ]) {
      if (!/^(quote\.pdf|manifest\.json|page-[1-9]\d*\.png)$/.test(name))
        throw new Error("渲染器文件名无效");
      files[name] = await readFile(join(dir, name));
    }
    const saved = await store.register(key, q, manifest, files, "worker", job);
    if (saved.id !== id) await rm(dir, { recursive: true, force: true });
    return saved;
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

async function resolvedLayout(q: Quote) {
  if (q.docType !== "order" || q.template.layout) return q.template.layout;
  const state = await store.pool.query("SELECT data FROM workspace_state WHERE workspace_id=$1", [workspaceId]);
  return orderLayout(q, state.rows[0]?.data?.documentSettings);
}
