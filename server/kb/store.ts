import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  DEFAULT_KB_GUARD_CONFIG, DEFAULT_KB_PRICING_CONFIG, kbAssetPathKey, normalizeKbAssetPolicy,
  type KbAsset, type KbAssetPolicy, type KbAssetWriteInput, type KbCompanyConfig, type KbCompanyConfigPatch, type KbEntry, type KbExportBundle,
  type KbImportApplyRequest, type KbImportPreviewRequest, type KbImportRun, type KbQuoteRow, type KbWorkspaceResponse,
} from "../../src/kb-types.ts";
import { ApiError } from "../api-error.ts";
import { store, workspaceId } from "../store.ts";
import { buildStaticSystemPrefix, CORE_STRATEGY_COUNT, loadSkillBaseplate } from "./skill/index.ts";
import { compileImport, entryKey, quoteKey } from "./importer.ts";

const tables = { entries: "kb_entries", quotes: "kb_quote_rows", assets: "kb_assets" };
export type Collection = keyof typeof tables;
type Db = Pick<PoolClient, "query">;
type Records = Pick<KbWorkspaceResponse, Collection>;
type Config = Omit<KbCompanyConfig, "prefixHash">;
const scope = "workspace_id=$1 AND company_id=$2";
const runFields = `id,company_id AS "companyId",status,source_files AS "sourceFiles",proposed_diff AS "proposedDiff",
  conflicts,created_at AS "createdAt",applied_at AS "appliedAt"`;
const configFields = `company_id AS "companyId",revision,pricing_config AS "pricingConfig",
  guard_config AS "guardConfig",updated_at AS "updatedAt"`;

function records(table: string) {
  if (table === "kb_assets") {
    return `ARRAY(SELECT (data - '_storedAsset' - 'syncHash') || jsonb_build_object(
      'id',id,'companyId',company_id,'updatedAt',updated_at,
      'assetHash',CASE WHEN (data->>'_storedAsset')::boolean IS TRUE THEN asset_hash ELSE COALESCE(asset_hash, data->>'assetHash') END
    ) || CASE
      WHEN asset_hash IS NOT NULL AND COALESCE(data->>'sendPolicy','forbidden')='allow'
      THEN jsonb_build_object('previewUrl','/api/assets/' || asset_hash || '/preview','originalUrl','/api/assets/' || asset_hash || '/original')
      ELSE '{}'::jsonb
    END
    FROM kb_assets WHERE ${scope} ORDER BY updated_at DESC,id)`;
  }
  return `ARRAY(SELECT (data - 'syncHash' - 'syncedPrice') || jsonb_build_object('id',id,'companyId',company_id,'updatedAt',updated_at)
    FROM ${table} WHERE ${scope} ORDER BY updated_at DESC,id)`;
}

export async function loadKb(companyId: string, db: Db = store.pool, includeRuns = false) {
  const { rows: [row] } = await db.query<Records & { config: Config | null; recentImports: KbImportRun[] }>(`
    SELECT (SELECT to_jsonb(c) FROM (SELECT ${configFields} FROM kb_companies WHERE ${scope}) c) AS config,
      ${records(tables.entries)} AS entries, ${records(tables.quotes)} AS quotes, ${records(tables.assets)} AS assets,
      ARRAY(SELECT to_jsonb(r) FROM (SELECT ${runFields} FROM kb_import_runs WHERE ${scope}
        ORDER BY created_at DESC,id LIMIT $3) r) AS "recentImports"`, [workspaceId, companyId, includeRuns ? 10 : 0]);
  const { entries, quotes, assets: rawAssets, recentImports, config } = row;
  const assets = rawAssets.map(a => ({ ...a, sendPolicy: normalizeKbAssetPolicy(a.sendPolicy) }));
  const prefix = buildStaticSystemPrefix({ entries, assets });
  const company: KbCompanyConfig = {
    companyId, revision: config?.revision ?? 0, updatedAt: config?.updatedAt ?? "", prefixHash: prefix.prefixHash,
    pricingConfig: { ...DEFAULT_KB_PRICING_CONFIG, ...config?.pricingConfig },
    guardConfig: { ...DEFAULT_KB_GUARD_CONFIG, ...config?.guardConfig },
  };
  return { company, entries, quotes, assets, recentImports, prefix };
}

export async function workspace(companyId: string, db: Db = store.pool): Promise<KbWorkspaceResponse> {
  const { prefix, ...data } = await loadKb(companyId, db, true);
  const base = loadSkillBaseplate();
  return { ...data, skill: { version: base.version, coreStrategyCount: CORE_STRATEGY_COUNT,
    deepCardCount: base.deepCards.length, prefixMode: prefix.mode, estimatedPrefixTokens: prefix.estimatedTokens,
    prefixBudgetTokens: prefix.budgetTokens } };
}

export async function lockCompanyTx(db: Db, id: string) {
  await db.query("INSERT INTO kb_companies(workspace_id,company_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [workspaceId, id]);
  const { rows } = await db.query<{ revision: number }>(`SELECT revision FROM kb_companies WHERE ${scope} FOR UPDATE`, [workspaceId, id]);
  return rows[0].revision;
}

export async function bumpTx(db: Db, id: string, patch: KbCompanyConfigPatch = {}) {
  await db.query(`UPDATE kb_companies SET revision=revision+1,updated_at=clock_timestamp(),
    pricing_config=pricing_config||$3::jsonb,guard_config=guard_config||$4::jsonb WHERE ${scope}`,
  [workspaceId, id, patch.pricingConfig ?? {}, patch.guardConfig ?? {}]);
}

export function patchCompany(id: string, patch: KbCompanyConfigPatch) {
  return store.transaction(db => patchCompanyTx(db,id,patch));
}

export async function patchCompanyTx(db: PoolClient, id: string, patch: KbCompanyConfigPatch) {
  await lockCompanyTx(db, id);
  await bumpTx(db, id, patch);
  return { company: (await loadKb(id, db)).company };
}

type Change = { id: string; data: object };
const hashPattern = /^[a-f0-9]{64}$/i;

export async function upsertTx(db: Db, companyId: string, collection: Collection, changes: Change[]) {
  if (!changes.length) return;
  if (new Set(changes.map(c => c.id)).size !== changes.length) throw new ApiError(409, "同一记录只能应用一项修改");
  const table = tables[collection];
  if (collection === "assets") {
    const candidateHashes = [...new Set(
      changes
        .map(c => (c.data as Record<string, unknown>).assetHash)
        .filter((h): h is string => typeof h === "string" && hashPattern.test(h))
        .map(h => h.toLowerCase()),
    )];
    const storedHashes = new Set<string>();
    if (candidateHashes.length) {
      const { rows } = await db.query<{ hash: string }>(
        "SELECT hash FROM assets WHERE workspace_id=$1 AND hash=ANY($2::text[])",
        [workspaceId, candidateHashes],
      );
      for (const r of rows) storedHashes.add(r.hash.toLowerCase());
    }
    const payload = changes.map(c => {
      const record = { ...(c.data as Record<string, unknown>) };
      delete record._storedAsset;
      const rawHash = record.assetHash;
      if (typeof rawHash === "string" && hashPattern.test(rawHash)) {
        const lower = rawHash.toLowerCase();
        if (storedHashes.has(lower)) {
          record.assetHash = lower;
          record._storedAsset = true;
          return { id: c.id, asset_hash: lower, data: record };
        }
        return { id: c.id, asset_hash: null, data: record };
      }
      if (rawHash === null) {
        return { id: c.id, asset_hash: null, data: record };
      }
      return { id: c.id, asset_hash: null, data: record };
    });
    await db.query(`INSERT INTO kb_assets(workspace_id,company_id,id,asset_hash,data)
      SELECT $1,$2,id,asset_hash,data FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,asset_hash text,data jsonb)
      ON CONFLICT(workspace_id,company_id,id) DO UPDATE SET
        asset_hash = CASE WHEN (excluded.data ? 'assetHash') THEN excluded.asset_hash ELSE kb_assets.asset_hash END,
        data = CASE WHEN (excluded.data ? 'assetHash') THEN (kb_assets.data - '_storedAsset') || excluded.data ELSE kb_assets.data || excluded.data END,
        updated_at = clock_timestamp()`,
    [workspaceId, companyId, JSON.stringify(payload)]);
    return;
  }
  await db.query(`INSERT INTO ${table}(workspace_id,company_id,id,data)
    SELECT $1,$2,id,data FROM jsonb_to_recordset($3::jsonb) AS r(id uuid,data jsonb)
    ON CONFLICT(workspace_id,company_id,id) DO UPDATE SET data=${table}.data||excluded.data,updated_at=clock_timestamp()`,
  [workspaceId, companyId, JSON.stringify(changes)]);
}

export function editRecord(companyId: string, collection: Collection, recordId: string | undefined,
  edit?: (previous: Record<string, unknown>) => object) {
  return store.transaction(db => editRecordTx(db, companyId, collection, recordId, edit));
}

export async function editRecordTx(db: PoolClient, companyId: string, collection: Collection, recordId: string | undefined,
  edit?: (previous: Record<string, unknown>) => object) {
    await lockCompanyTx(db, companyId);
    const id = recordId ?? randomUUID();
    const table = tables[collection];
    const args = [workspaceId, companyId, id];
    let previous: Record<string, unknown> = {};
    if (recordId) {
      const sql = collection === "assets"
        ? `SELECT data, asset_hash FROM kb_assets WHERE ${scope} AND id=$3`
        : `SELECT data FROM ${table} WHERE ${scope} AND id=$3`;
      const { rows } = await db.query<{ data: Record<string, unknown>; asset_hash?: string | null }>(sql, args);
      if (!rows.length) throw new ApiError(404, "找不到知识库记录");
      previous = { ...rows[0].data };
      if (collection === "assets") {
        if (previous._storedAsset === true) {
          previous.assetHash = rows[0].asset_hash ?? null;
        }
        delete previous._storedAsset;
      }
    }
    if (edit) await upsertTx(db, companyId, collection, [{ id, data: edit(previous) }]);
    else await db.query(`DELETE FROM ${table} WHERE ${scope} AND id=$3`, args);
    await bumpTx(db, companyId);
    const state = await loadKb(companyId, db);
    const company = state.company;
    if (!edit) return { ok: true, company };
    const key = { entries: "entry", quotes: "quote", assets: "asset" }[collection];
    return { [key]: state[collection].find(item => item.id === id), company };
}

export type AssetCreatePatch = {
  filename: string;
  relativePath: string;
  sendPolicy: KbAssetPolicy;
  assetHash?: string | null;
  title?: string;
  useCase?: string;
  cautionNote?: string;
  materialScope?: "company" | "role";
  tags?: string[];
};

export function batchUpsertAssets(companyId: string, inputs: AssetCreatePatch[]) {
  return store.transaction(db => batchUpsertAssetsTx(db, companyId, inputs));
}

export async function batchUpsertAssetsTx(db: PoolClient, companyId: string, inputs: AssetCreatePatch[]) {
    await lockCompanyTx(db, companyId);
    const current = await loadKb(companyId, db);
    const byPath = new Map<string, KbAsset>();
    for (const a of current.assets) {
      const key = kbAssetPathKey(a.relativePath || a.filename);
      const prev = byPath.get(key);
      if (!prev || (prev.sendPolicy !== "forbidden" && a.sendPolicy === "forbidden")) byPath.set(key, a);
    }
    const dedup = new Map<string, { id: string; data: KbAssetWriteInput }>();
    for (const item of inputs) {
      const key = kbAssetPathKey(item.relativePath || item.filename);
      const existing = byPath.get(key);
      const prev = dedup.get(key);
      const base = prev?.data ?? existing;
      const id = prev?.id ?? existing?.id ?? randomUUID();
      const sendPolicy: KbAssetPolicy = base?.sendPolicy === "forbidden" || item.sendPolicy === "forbidden" ? "forbidden" : "allow";
      const explicitTitle = item.title?.trim() ?? "";
      const keepExistingTitle = Boolean(
        base?.title && (!explicitTitle || (explicitTitle === item.filename && base.title !== base.filename)),
      );
      const title = keepExistingTitle ? base!.title! : (explicitTitle || base?.title || item.filename);
      const useCase = item.useCase?.trim() ? item.useCase.trim() : (base?.useCase ?? "");
      const cautionNote = item.cautionNote?.trim() ? item.cautionNote.trim() : (base?.cautionNote ?? "");
      const assetHash = item.assetHash !== undefined && item.assetHash !== null ? item.assetHash : (base?.assetHash ?? null);
      const materialScope = item.materialScope ?? base?.materialScope;
      const tags = item.tags !== undefined ? item.tags : base?.tags;
      const data: KbAssetWriteInput = {
        filename: item.filename,
        relativePath: item.relativePath,
        sendPolicy,
        title,
        useCase,
        cautionNote,
        assetHash,
        ...(materialScope ? { materialScope } : {}),
        ...(tags?.length ? { tags } : {}),
      };
      dedup.set(key, { id, data });
    }
    const changes = [...dedup.values()];
    if (changes.length) {
      await upsertTx(db, companyId, "assets", changes);
      await bumpTx(db, companyId);
    }
    const state = await loadKb(companyId, db);
    const savedIds = new Set(changes.map(c => c.id));
    return { assets: state.assets.filter(a => savedIds.has(a.id)), company: state.company };
}

export async function preview(input: KbImportPreviewRequest, userId: string, signal?: AbortSignal) {
  const { companyId } = input;
  const current = await loadKb(companyId);
  const { rows } = await store.pool.query<{ path: string; hash: string }>(`
    SELECT DISTINCT ON (f->>'relativePath') f->>'relativePath' AS path,
      CASE WHEN f->>'status' IN ('parsed','unchanged') THEN f->>'sha256' ELSE '' END AS hash
    FROM kb_import_runs CROSS JOIN LATERAL jsonb_array_elements(source_files) f
    WHERE ${scope} AND status='applied' AND f->>'relativePath'=ANY($3)
    ORDER BY f->>'relativePath',applied_at DESC`, [workspaceId, companyId, input.files.map(f => f.relativePath)]);
  const result = await compileImport(input, current, new Map(rows.map(r => [r.path, r.hash])), userId, signal);
  return store.transaction(db => previewTx(db,companyId,current.company.revision,result,signal));
}

export async function previewTx(db: PoolClient, companyId: string, baseRevision: number,
  result: Awaited<ReturnType<typeof compileImport>>, signal?: AbortSignal) {
    const revision = await lockCompanyTx(db, companyId);
    if (revision !== baseRevision) throw new ApiError(409, "知识库已变化，请重新预览");
    signal?.throwIfAborted();
    const { rows } = await db.query<KbImportRun>(`INSERT INTO kb_import_runs
      (workspace_id,company_id,id,base_revision,status,source_files,proposed_diff,conflicts,source_ops)
      VALUES ($1,$2,$3,$4,'draft',$5,$6,$7,$8) RETURNING ${runFields}`,
    [workspaceId, companyId, randomUUID(), revision, JSON.stringify(result.sourceFiles), result.proposedDiff,
      JSON.stringify(result.conflicts), result.sourceOps]);
    return { run: rows[0] };
}

export function finishImport(id: string, input?: KbImportApplyRequest) {
  return store.transaction(db => finishImportTx(db,id,input));
}

export async function finishImportTx(db: PoolClient, id: string, input?: KbImportApplyRequest) {
    const { rows: [draft] } = await db.query<KbImportRun & { base_revision: number; source_ops: Record<string, string[]> }>(
      `SELECT ${runFields},base_revision,source_ops FROM kb_import_runs WHERE workspace_id=$1 AND id=$2 FOR UPDATE`, [workspaceId, id]);
    if (!draft) throw new ApiError(404, "未找到导入预览");
    if (draft.status !== "draft") throw new ApiError(409, "该预览已处理");
    if (!input) {
      const { rows } = await db.query<KbImportRun>(`UPDATE kb_import_runs SET status='discarded'
        WHERE workspace_id=$1 AND id=$2 RETURNING ${runFields}`, [workspaceId, id]);
      return { run: rows[0] };
    }
    const { companyId, proposedDiff: diff } = draft;
    if (await lockCompanyTx(db, companyId) !== draft.base_revision) throw new ApiError(409, "知识库已变化，请重新预览");
    const accepted = new Set(input.acceptedOpIds);
    const ids = new Set([...diff.entries, ...diff.quotes, ...diff.assets].map(op => op.opId));
    if (input.acceptedOpIds.some(op => !ids.has(op))) throw new ApiError(400, "选择了无效的导入项");
    const selected = (op: { opId: string }) => accepted.has(op.opId);
    const entries = diff.entries.filter(selected);
    const quotes = diff.quotes.filter(selected);
    const entryKeys = entries.map(op => op.action === "deprecate" ? op.entryId : entryKey(op));
    if (new Set(entryKeys).size !== entries.length || new Set(quotes.map(quoteKey)).size !== quotes.length) {
      throw new ApiError(409, "导入包含同名条目或重复规格，请仅选择一个版本");
    }
    await upsertTx(db, companyId, "entries", entries.map(op => {
      if (op.action === "deprecate") return { id: op.entryId, data: { status: "deprecated" } };
      const { kind, topic, title, content, searchAliases, priority, sourceRef } = op;
      return { id: op.action === "update" ? op.entryId : randomUUID(),
        data: { kind, topic, title, content, searchAliases, priority, sourceRef, status: "active" } };
    }));
    await upsertTx(db, companyId, "quotes", quotes.map(op => {
      const { brand, model, spec, category, unit, costPrice, costCurrency, formulaMode, stockStatus, restrictions, sourceRef, searchAliases } = op;
      return { id: op.existingRowId ?? randomUUID(), data: { brand, model, spec, category, unit, costPrice, costCurrency,
        formulaMode, stockStatus, restrictions, sourceRef, searchAliases, ...(!op.existingRowId && { productId: null }) } };
    }));
    const hashes = new Map(draft.sourceFiles.map(f => [f.relativePath, f.sha256]));
    await upsertTx(db, companyId, "assets", diff.assets.filter(selected).map(op => {
      const { filename, relativePath, title, useCase, sendPolicy, cautionNote } = op;
      const assetHash = hashes.get(relativePath) || (op.existingAssetId ? undefined : null);
      return { id: op.existingAssetId ?? randomUUID(), data: { filename, relativePath, title, useCase, sendPolicy, cautionNote, assetHash } };
    }));
    const patch = input.applyConfigPatches ? { pricingConfig: diff.pricingConfigPatch, guardConfig: diff.guardConfigPatch } : {};
    if (accepted.size || patch.pricingConfig || patch.guardConfig) await bumpTx(db, companyId, patch);
    // Do not permanently skip rejected operations on a subsequent folder import.
    const files = draft.sourceFiles.map(file => {
      if (file.status !== "parsed" || draft.source_ops[file.relativePath].every(opId => accepted.has(opId))) return file;
      return { ...file, status: "skipped", note: "未全部采纳，下次导入将重新预览" };
    });
    const { rows } = await db.query<KbImportRun>(`UPDATE kb_import_runs SET status='applied',applied_at=clock_timestamp(),
      source_files=$3 WHERE workspace_id=$1 AND id=$2 RETURNING ${runFields}`, [workspaceId, id, JSON.stringify(files)]);
    return { run: rows[0], workspace: await workspace(companyId, db) };
}

export async function exportKb(companyId: string, db: Db = store.pool): Promise<KbExportBundle> {
  const { company, entries, quotes, assets } = await loadKb(companyId, db);
  const markdown = (kind: KbEntry["kind"]) => entries.filter(e => e.kind === kind && e.status === "active")
    .map(e => `## [${e.topic}] ${e.title}\n\n${e.content}\n\n来源 ${e.sourceRef}`).join("\n\n");
  const columns: (keyof KbQuoteRow)[] = ["brand","model","spec","category","unit","costPrice","costCurrency",
    "formulaMode","stockStatus","restrictions","sourceRef","searchAliases"];
  const escape = (s: unknown) => /["\t\r\n]/.test(String(s)) ? '"' + String(s).replaceAll('"', '""') + '"' : String(s ?? "");
  const tsv = [columns.join("\t"), ...quotes.map(q => columns.map(k => escape(q[k])).join("\t"))].join("\n");
  const assetTable = ["|路径|标题|用途|外发策略|备注|", "|---|---|---|---|---|", ...assets.map(a =>
    "|" + [a.relativePath || a.filename, a.title, a.useCase, a.sendPolicy, a.cautionNote]
      .map(s => s.replaceAll("|", "&#124;").replace(/\r?\n/g, "<br>")).join("|") + "|")].join("\n");
  return { companyId, revision: company.revision, exportedAt: new Date().toISOString(), files: [
    { relativePath: "01_rules.md", content: markdown("rule") }, { relativePath: "02_facts.md", content: markdown("fact") },
    { relativePath: "03_quotes.tsv", content: tsv }, { relativePath: "04_assets.md", content: assetTable },
  ] };
}
