import { createHash, randomUUID } from "node:crypto";
import { dirname, extname, join, parse } from "node:path/posix";
import {
  KB_FORBIDDEN_PATH_PATTERN,
  type KbAsset, type KbAssetDiffOp, type KbConflictWarning, type KbEntry, type KbImportDiff, type KbImportFileMeta,
  type KbImportPreviewRequest, type KbQuoteRow,
} from "../../src/kb-types.ts";
import { mapHeaders, parseOffice, quoteValues, readTables } from "./table-parser.ts";

export function assetPolicy(text: string): KbAsset["sendPolicy"] {
  return KB_FORBIDDEN_PATH_PATTERN.test(text) ? "forbidden" : "allow";
}

export const quoteKey = (q: Pick<KbQuoteRow, "brand" | "model" | "spec" | "category" | "unit">) =>
  JSON.stringify([q.brand, q.model, q.spec, q.category, q.unit]).toLowerCase();
export const entryKey = (e: Pick<KbEntry, "kind" | "topic" | "title">) => JSON.stringify([e.kind, e.topic, e.title]);
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map(s => s.trim());

function assetIndex(text: string) {
  const lines = text.split(/\r?\n/);
  const items = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i].includes("|") || !cells(lines[i + 1]).every(s => /^:?-{2,}:?$/.test(s))) continue;
    const header = cells(lines[i]);
    i += 2;
    for (; i < lines.length && lines[i].includes("|"); i++) {
      const row = cells(lines[i]);
      const get = (pattern: RegExp) => row[header.findIndex(c => pattern.test(c))] ?? "";
      const rawCell = get(/路径|path/i) || get(/文件名|素材名|file/i) || row[0];
      const backticked = rawCell.match(/`([^`]+)`/)?.[1];
      const cleanedCell = (backticked ?? rawCell.replace(/[（(].*?[）)]/g, "")).replaceAll("`", "").trim();
      const relativePath = cleanedCell.replaceAll("\\", "/").replace(/^\.\//, "");
      if (!relativePath || relativePath.endsWith("/")) continue;
      const filename = parse(relativePath).base;
      if (!filename || !/\.[a-z0-9]{2,5}$/i.test(filename)) continue;
      items.push({ relativePath, filename, title: get(/标题|名称|title/i) || filename,
        useCase: get(/用途|场景|use/i), cautionNote: get(/注意|备注|说明|note/i), sendPolicy: assetPolicy(lines[i]) });
    }
  }
  return items;
}

function splitDocument(body: string, title: string) {
  const parts = [];
  const window = 1600;
  const overlap = 120;
  let start = 0;
  while (start < body.length) {
    let end = Math.min(start + window, body.length);
    if (end < body.length) {
      const tail = body.slice(start + window / 2, end);
      const paragraph = tail.lastIndexOf("\n");
      const sentence = [...tail.matchAll(/[。！？!?]|\.(?=\s)/g)].at(-1)?.index;
      const boundary = paragraph >= 0 ? paragraph : sentence ?? tail.lastIndexOf(" ");
      if (boundary >= 0) end = start + window / 2 + boundary + 1;
      if (/[\ud800-\udbff]/.test(body[end - 1])) end--;
    }
    const content = body.slice(start, end).trim();
    if (content) parts.push({ title: parts.length ? title + "（" + (parts.length + 1) + "）" : title, content });
    if (end === body.length) break;
    start = end - overlap;
    if (/[\udc00-\udfff]/.test(body[start])) start--;
  }
  return parts;
}

function sections(text: string, fallback: string) {
  const result: { title: string; content: string }[] = [];
  let title = fallback;
  let headed = false;
  let content: string[] = [];
  function flush() {
    const body = content.join("\n").trim();
    if (body && !/^# [^\n]+$/.test(body)) result.push({ title, content: body });
    content = [];
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^##\s+\S/.test(line)) {
      headed = true;
      flush();
      title = line.slice(2).trim();
    } else content.push(line);
  }
  flush();
  return !headed && result.length ? splitDocument(result[0].content, fallback) : result;
}

export async function compileImport(input: KbImportPreviewRequest,
  current: { entries: KbEntry[]; quotes: KbQuoteRow[]; assets: KbAsset[] },
  applied: Map<string, string>, userId: string, signal?: AbortSignal) {
  const entries = new Map(current.entries.map(e => [entryKey(e), e]));
  const quotes = new Map(current.quotes.map(q => [quoteKey(q), q]));
  const assets = new Map(current.assets.map(a => [a.relativePath || a.filename, a]));
  const sourceFiles: KbImportFileMeta[] = [];
  const paths = new Set([...assets.keys(), ...input.files.map(f => f.relativePath)]);
  const sourceOps = new Map<string, string[]>();
  const proposedDiff: KbImportDiff = { entries: [], quotes: [], assets: [] };
  const conflicts: KbConflictWarning[] = [];
  const pendingAssets = new Map<string, KbAssetDiffOp>();
  const seenQuotes = new Set<string>();
  const seenEntries = new Set<string>();
  for (const file of input.files) {
    signal?.throwIfAborted();
    const { relativePath, filename, sizeBytes } = file;
    const ext = extname(filename).toLowerCase();
    const bytes = file.base64Content !== undefined ? Buffer.from(file.base64Content, "base64")
      : Buffer.from(file.textContent ?? "");
    const sha256 = file.textContent === undefined && file.base64Content === undefined
      ? file.sha256?.toLowerCase() ?? "" : createHash("sha256").update(bytes).digest("hex");
    const forbiddenPath = KB_FORBIDDEN_PATH_PATTERN.test(relativePath);
    const kind = forbiddenPath || file.assetOnly || /^image\/|^video\//.test(file.mime ?? "") || /^\.(jpe?g|png|webp|gif|bmp|svg|heic|mp4|mov|mkv|webm|avi)$/i.test(ext)
      ? "asset" : [".csv", ".tsv", ".xlsx"].includes(ext) ? "table"
        : [".md", ".txt", ".pdf", ".docx"].includes(ext) ? "document" : "skipped";
    const meta: KbImportFileMeta = { relativePath, filename, sizeBytes, sha256, kind, status: "parsed" };
    sourceFiles.push(meta);
    const ops: string[] = [];
    sourceOps.set(relativePath, ops);
    function warn(kind: KbConflictWarning["kind"], message: string, relatedOpId?: string, sourceRef = relativePath) {
      conflicts.push({ id: randomUUID(), severity: kind === "parse_warning" ? "warning" : "high", kind, message, sourceRef, relatedOpId });
    }
    function addAsset(item: Omit<KbAssetDiffOp, "opId" | "action">) {
      const local = join(dirname(relativePath), item.relativePath);
      if (kind === "document" && paths.has(local)) item.relativePath = local;
      const existing = assets.get(item.relativePath);
      const pending = pendingAssets.get(item.relativePath);
      const opId = pending?.opId ?? randomUUID();
      ops.push(opId);
      const policies = [assetPolicy(relativePath), assetPolicy(item.relativePath), item.sendPolicy, existing?.sendPolicy, pending?.sendPolicy];
      const sendPolicy = policies.includes("forbidden") ? "forbidden" : "allow";
      if (pending) {
        if (kind === "document") Object.assign(pending, item);
        pending.sendPolicy = sendPolicy;
      } else {
        const op: KbAssetDiffOp = { ...item, opId, action: "upsert", existingAssetId: existing?.id, sendPolicy };
        proposedDiff.assets.push(op);
        pendingAssets.set(item.relativePath, op);
      }
      if (sendPolicy === "forbidden") warn("forbidden_asset", item.filename + " 仅内部留档，禁止外发", opId);
    }
    if (kind === "skipped") {
      meta.status = "skipped";
      meta.note = "不支持此文件类型";
    } else if (sha256 && sha256 === applied.get(relativePath)) {
      meta.status = "unchanged";
    } else if (kind === "asset") {
      const old = assets.get(relativePath);
      addAsset({ relativePath, filename, title: old?.title || filename, useCase: old?.useCase ?? "",
        cautionNote: old?.cautionNote ?? "", sendPolicy: assetPolicy(filename) });
    } else try {
      if (kind === "table") {
        const sheets = await readTables(bytes, ext, signal);
        let parsedRows = 0;
        let failedRows = 0;
        for (const [sheet, rows] of sheets) {
          const { columns, index } = await mapHeaders(rows, input.useAiDistill !== false, userId, signal);
          for (let i = index + 1; i < rows.length; i++) {
            if (!rows[i].some(Boolean)) continue;
            const sourceRef = relativePath + "#" + (sheet ? sheet + "!" : "") + (i + 1);
            try {
              const values = quoteValues(rows[i], columns, rows[index]);
              const key = quoteKey(values);
              const old = quotes.get(key);
              const opId = randomUUID();
              ops.push(opId);
              if (seenQuotes.has(key)) warn("price_change", "本次导入含重复规格，请只选择一条", opId, sourceRef);
              seenQuotes.add(key);
              if (old && (old.costPrice !== values.costPrice || old.costCurrency !== values.costCurrency)) {
                warn("price_change", "成本变化 " + old.costPrice + old.costCurrency + " → " + values.costPrice + values.costCurrency, opId, sourceRef);
              }
              proposedDiff.quotes.push({ ...values, action: "upsert", opId, existingRowId: old?.id,
                previousCostPrice: old?.costPrice, sourceRef });
              parsedRows++;
            } catch (error) {
              warn("parse_warning", error instanceof Error ? error.message : "报价行无效", undefined, sourceRef);
              failedRows++;
            }
          }
        }
        if (parsedRows === 0) {
          meta.status = "failed";
          meta.note = failedRows ? "未能解析有效报价行" : "表中无数据行";
        } else if (failedRows > 0) {
          meta.note = `已解析 ${parsedRows} 行，跳过 ${failedRows} 行无效记录`;
        }
      } else {
        const { text, note } = ext === ".pdf" || ext === ".docx" ? await parseOffice(bytes, ext, signal)
          : { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), note: undefined };
        if (note) warn("parse_warning", note);
        const indexed = /素材索引|assets/i.test(relativePath) ? assetIndex(text) : [];
        if (indexed.length) indexed.forEach(addAsset);
        else {
          const topic = parse(filename).name;
          const kind = /规则|红线|rule/i.test(relativePath) ? "rule" : "fact";
          const parts = sections(text, topic);
          if (!parts.length) throw new Error("未找到正文");
          for (const part of parts) {
            const key = entryKey({ kind, topic, title: part.title });
            const old = entries.get(key);
            const opId = randomUUID();
            ops.push(opId);
            const values = { ...part, opId, kind, topic, sourceRef: relativePath,
              priority: old?.priority ?? 100, searchAliases: old?.searchAliases ?? "" } as const;
            if (old || seenEntries.has(key)) warn("rule_conflict", "存在同名条目，请核对后选择 " + part.title, opId);
            seenEntries.add(key);
            if (old) proposedDiff.entries.push({ ...values, action: "update", entryId: old.id,
              previousTitle: old.title, previousContent: old.content });
            else proposedDiff.entries.push({ ...values, action: "add" });
          }
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      meta.status = "failed";
      meta.note = error instanceof Error ? error.message : "文件解析失败";
      warn("parse_warning", meta.note);
    }
  }
  return { sourceFiles, sourceOps: Object.fromEntries(sourceOps), proposedDiff, conflicts };
}
