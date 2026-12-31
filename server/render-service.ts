import { buildRenderInput, loadParamSheetImages } from './render-input.ts';
import { canStampDocument } from "../src/companies.ts";
import { readImageAssets, readTemplateXlsx } from './asset-store.ts';
import { contractLanguageName, type Localization } from "../src/localization.ts";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { store, hash, quoteHash, workspaceId } from "./store.ts";
import { ApiError } from "./api-error.ts";
import { docTypeNames, type DocType, type Quote } from "../src/domain.ts";
import { documentTemplate, orderLayout, orderLayoutIn } from "../src/documents.ts";
import { customTemplateFor } from "../src/company-templates.ts";
import { renderCustomTemplate, templatePython } from "./templates/engine.ts";
export const pdfRoot = resolve(
  process.env.QUOTE_PDF_ROOT || "output/pdf/generated",
);
export const python = templatePython;
export const chinesePdfFilename = (number: string, docName = "报价单") =>
  `${docName}_${number.trim()}_中文版.pdf`;
// Foreign customers get English file names: Proforma_Invoice_PI-2026111301_DE.pdf.
const englishDocNames: Record<DocType, string> = { quotation: "Quotation", proforma: "Proforma_Invoice", contract: "Sales_Contract", commercial: "Commercial_Invoice", packing: "Packing_List" };
export const foreignPdfFilename = (view: DocType, number: string, language: string) =>
  `${englishDocNames[view]}_${number.trim()}_${language.toUpperCase()}.pdf`;
const languageOf = (localization?: Localization) => localization ? localization.language ?? "vi" : "zh";
const glossaryRevisionsOf = (localization?: Localization) => {
  const revisions = new Map<string, number>();
  for (const e of localization?.entries ?? []) {
    if (e.origin !== "manual" && e.glossaryId && e.glossaryRevision !== undefined)
      revisions.set(e.glossaryId, e.glossaryRevision);
  }
  return revisions;
};
const exec = promisify(execFile);
// Capture the code this process loaded, not just the Python files read at render
// time. An old worker must not claim it renders with a newly loaded API pipeline.
export const renderSources = [
  "server/render-service.ts", "server/render-input.ts", "server/asset-store.ts", "src/localization.ts", "src/domain.ts",
  "server/storage/quote-content.ts", "server/images.ts",
  "src/company-vietnamese.ts", "src/companies.ts", "src/translation-numbers.ts",
  "src/quote-regions.ts", "src/documents.ts", "src/features.ts", "src/company-templates.ts",
  "src/template-validation.ts", "src/template-contract-clauses.ts", "src/template-modern-builtins.ts",
  "src/template-builtins.ts", "src/template-context.ts", "src/template-engine.ts",
  "server/templates/engine.ts", "server/templates/builtins.ts", "server/templates/context.ts",
  "server/templates/validation.ts",
] as const;
const pipeline = await Promise.all(renderSources.map(async path => [path, hash(await readFile(resolve(path), "utf8"))]));
const fingerprints = new Map<string, Promise<string>>();
export async function rendererFingerprint(q?: Quote, view?: DocType) {
  const layout = q?.docType === "order" ? await resolvedLayout(q, view) : undefined;
  const custom = !!(q && customTemplateFor(documentTemplate(q, view), view));
  const key = JSON.stringify([layout, custom, view === "contract", process.env.QUOTE_RENDERER_DEPENDENCY_ID,
    custom && process.env.QUOTE_CHROME, custom && process.env.QUOTE_SOFFICE,
    Object.entries(process.env).filter(([name]) => name.startsWith("QUOTE_FONT_"))]);
  let pending = fingerprints.get(key);
  if (!pending) {
    pending = computeFingerprint(layout, custom, view).finally(() => fingerprints.delete(key));
    fingerprints.set(key, pending);
  }
  return pending;
}

async function computeFingerprint(layout: Quote["template"]["layout"], custom: boolean, view?: DocType) {
  const renderer = await readFile(resolve("server/pdf/render.py"));
  const style = await readFile(resolve("server/pdf/style-reference.json"));
  const resolver = await readFile(resolve("server/pdf/system_fonts.py"));
  const versions = await exec(
    python,
    [
      "-X", "utf8", "-c",
      "import sys, json, importlib.metadata as m; sys.path.insert(0, sys.argv[1]); from system_fonts import fingerprint; " +
      "print(json.dumps({'python':sys.version,'fonts':fingerprint(),'deps':{p:m.version(p) for p in ['reportlab','Pillow','pypdf','pypdfium2']}},sort_keys=True))",
      resolve("server/pdf"),
    ],
    { timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true, env: {...process.env, PYTHONUTF8: "1"} },
  );
  const customScripts = custom ? await Promise.all(["server/pdf/xlsx_template.py", "server/pdf/pdf_to_png.py"]
    .map(async path => [path, hash(await readFile(resolve(path), "utf8"))])) : undefined;
  return hash({
    pipeline,
    orderLayout: layout,
    renderer: hash(renderer.toString("base64")),
    orderLabels: hash(await readFile(resolve("server/pdf/order-labels.json"), "utf8")),
    style: hash(style.toString("base64")),
    ...(view === "contract" ? {contractClauses: hash((await readFile(resolve("server/pdf/contract-clauses.json"))).toString("base64"))} : {}),
    requirements: hash(
      (await readFile(resolve("server/pdf/requirements.txt"))).toString(),
    ),
    fontResolver: hash(resolver.toString("base64")),
    versions: versions.stdout.trim(),
    environment: process.env.QUOTE_RENDERER_DEPENDENCY_ID || "",
    ...(custom ? {customScripts, chrome: process.env.QUOTE_CHROME, office: process.env.QUOTE_SOFFICE} : {}),
    python,
  });
}
export const cacheKey = (q: Quote, fingerprint: string, localization?: Localization, view?: DocType, sealHash = "") => {
  // The language is keyed on its own; Vietnamese keys stay as they were before languages were added.
  const { language: _language, ...translation } = localization ?? ({} as Localization);
  const glossaryRevisions = glossaryRevisionsOf(localization);
  return hash({
    ...(view ? { view } : {}),
    workspaceId,
    quoteId: q.id,
    revision: q.revision,
    contentHash: quoteHash(q),
    language: languageOf(localization),
    ...(localization ? {localizationHash:hash(translation)} : {}),
    ...(glossaryRevisions.size ? {glossaryHash:hash([...glossaryRevisions].sort(([a], [b]) => a.localeCompare(b)))} : {}),
    template: q.template,
    rendererHash: fingerprint,
    ...(sealHash ? {sealHash} : {}),
  });
};
export async function runPdfRenderer(input: unknown, target: string, signal: AbortSignal, scale = "3") {
  return new Promise<string>((ok, fail) => {
    const child = spawn(
      python,
      ["-X", "utf8", resolve("server/pdf/render.py"), target],
      { stdio: ["pipe", "pipe", "pipe"], signal, windowsHide: true, env: {...process.env, PYTHONUTF8: "1", QUOTE_PREVIEW_SCALE: scale} },
    );
    let stdout = "",
      stderr = "";
    let failure: Error | undefined;
    const timer = setTimeout(() => {
      failure = new Error("生成超过60秒，请拆分报价后重试");
      child.kill("SIGKILL");
    }, 60000);
    child.stdout.setEncoding("utf8").on("data", (b) => {
      stdout += b;
      if (stdout.length > 1024 * 1024) child.kill("SIGKILL");
    });
    child.stderr.setEncoding("utf8").on("data", (b) => {
      stderr = (stderr + b).slice(-30000);
    });
    child.on("error", (e) => { failure ??= e; });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failure) fail(failure);
      else if (code === 0) ok(stdout);
      else fail(new Error(stderr.trim() || "PDF 生成失败"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}
export async function render(
  q: Quote,
  key: string,
  fingerprint: string,
  job: { id: string; token: string },
  signal: AbortSignal,
  localization?: Localization,
  view?: DocType,
  sealHash = "",
) {
  if ((await rendererFingerprint(q, view)) !== fingerprint)
    throw new ApiError(409, "渲染环境已更新，请重新生成");
  // Validate translation before spawning Python; invalid input must not leave a
  // subprocess waiting for stdin until the render timeout.
  if (view === "contract" && !localization)
    throw new ApiError(400, "合同是中文和外文对照，请先生成译文再预览");
  // An order renders one document view; translations apply to the order first.
  const layout = await resolvedLayout(q, view);
  const template = documentTemplate(q, view);
  const custom = q.docType === 'order' ? customTemplateFor(template, view) : undefined;
  const images = custom || (layout === 'paramSheet' && view === 'quotation')
    ? await loadParamSheetImages(q, ids => readImageAssets(store.pool, workspaceId, ids))
    : undefined;
  const effectiveSealHash = canStampDocument(q, view) ? sealHash : "";
  const seals = effectiveSealHash ? await readImageAssets(store.pool, workspaceId, [effectiveSealHash]) : undefined;
  const seal = seals?.get(effectiveSealHash) ?? "";
  if (effectiveSealHash && !seal) throw new Error("印章图片未找到，请刷新页面后再下载");
  const input = {...buildRenderInput(q, layout, localization, view, images, !!custom), seal};
  const xlsx = custom?.xlsxAssetId ? await readTemplateXlsx(store.pool, workspaceId, custom.xlsxAssetId) : undefined;
  const id = randomUUID();
  const dir = join(pdfRoot, id);
  await mkdir(dir, { recursive: true });
  try {
    const target = join(dir, "quote.pdf");
    const result = custom ? await renderCustomTemplate(input, view!, template!, target, signal, '3', xlsx)
      : JSON.parse(await runPdfRenderer(input, target, signal));
    if (signal.aborted) throw new Error("Worker 已停止");
    if ((await rendererFingerprint(q, view)) !== fingerprint)
      throw new ApiError(409, "渲染环境已更新，请重新生成");
    const docName = view ? docTypeNames[view] : "报价单";
    const number = view ? q.doc!.docs![view].number : q.number;
    const language = languageOf(localization);
    const manifest = {
      ...result,
      id,
      language,
      sealHash: effectiveSealHash,
      ...(localization ? {localizationId:localization.id,localizationVersion:localization.version} : {}),
      ...(glossaryRevisionsOf(localization).size ? {usesGlossary: true} : {}),
      filename: view === "contract" ? `${docName}_${number.trim()}_${contractLanguageName(language)}.pdf` : language === "vi" ? `${docName}_${number.trim()}_越南语版.pdf` : language === "zh" ? chinesePdfFilename(number, docName) : foreignPdfFilename(view!, number, language),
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

// Orders saved with a layout need no workspace lookup; older ones read the old setting.
export async function resolvedLayout(q: Quote, view?: DocType) {
  if (q.docType !== "order") return q.template.layout;
  if (documentTemplate(q, view) || (q.companyId && q.template.layout)) return orderLayout(q, undefined, view);
  const state = await store.pool.query("SELECT data FROM workspace_state WHERE workspace_id=$1", [workspaceId]);
  const data = state.rows[0]?.data;
  return data ? orderLayoutIn(data, q, view) : orderLayout(q, undefined, view);
}
