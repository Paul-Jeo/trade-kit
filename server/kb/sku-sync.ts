import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { CompanyProfile, LibraryProduct } from "../../src/domain.ts";
import {
  kbAssetPathKey,
  type KbAssetPolicy,
  type KbProductSyncResponse,
  type KbQuoteRow,
} from "../../src/kb-types.ts";
import { store, workspaceId } from "../store.ts";
import { buildQuoteSearchAliases } from "./matcher.ts";
import { bumpTx, loadKb, lockCompanyTx, upsertTx } from "./store.ts";

const HASH_RE = /^[a-f0-9]{64}$/i;

type RawQuoteMeta = KbQuoteRow & {
  syncHash?: string;
  syncedPrice?: number | null;
};

type RawAssetMeta = {
  id: string;
  relativePath: string;
  filename: string;
  assetHash: string | null;
  sendPolicy: KbAssetPolicy;
  useCase: string;
  cautionNote: string;
  materialScope?: "company" | "role";
  tags?: string[];
  syncHash?: string;
};

function productSourceRef(productId: string) {
  return `product_library:${productId}`;
}

function parseCatalogPrice(product: LibraryProduct): number | null {
  const candidates = [product.price, ...(product.variants ?? []).map(v => v.price)];
  for (const raw of candidates) {
    const cleaned = String(raw ?? "").replace(/[,$\s¥￥]/g, "").trim();
    if (!cleaned) continue;
    const n = Number(cleaned);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

function findParam(product: LibraryProduct, pattern: RegExp): string {
  for (const row of product.params ?? []) {
    if (pattern.test(row.name.trim()) && row.value.trim()) return row.value.trim();
  }
  return "";
}

function buildProductSpec(product: LibraryProduct): string {
  const parts: string[] = [];
  for (const row of product.params ?? []) {
    const name = row.name.trim();
    const val = row.value.trim();
    if (!name && !val) continue;
    parts.push(name && val ? `${name}: ${val}` : name || val);
  }
  if (product.hsCode?.trim()) parts.push(`HS ${product.hsCode.trim()}`);
  if (product.variants?.length) {
    const variantSummary = product.variants
      .map(v => [v.label.trim(), v.price.trim()].filter(Boolean).join(" "))
      .filter(Boolean)
      .join(" / ");
    if (variantSummary) parts.push(`规格: ${variantSummary}`);
  }
  return parts.join("; ").slice(0, 1500);
}

function buildQuoteSyncPayload(product: LibraryProduct, primaryImageHash: string | null) {
  const brand = findParam(product, /^(品牌|brand)$/i) || product.name.trim();
  const model = product.model.trim() || product.name.trim();
  const spec = buildProductSpec(product);
  const category = findParam(product, /^(品类|类别|分类|category)$/i);
  const unit = product.unit.trim() || "件";
  const parsedPrice = parseCatalogPrice(product);
  const searchAliases = buildQuoteSearchAliases({
    brand,
    model,
    spec,
    category,
    restrictions: "",
    searchAliases: [product.name.trim(), product.hsCode?.trim() ?? ""].filter(Boolean).join(" "),
  });
  const syncHash = createHash("sha256")
    .update(JSON.stringify({
      productId: product.id,
      name: product.name.trim(),
      model,
      brand,
      spec,
      category,
      unit,
      price: product.price.trim(),
      hsCode: product.hsCode?.trim() ?? "",
      params: (product.params ?? []).map(p => [p.name.trim(), p.value.trim()]),
      variants: (product.variants ?? []).map(v => [v.label.trim(), v.price.trim()]),
      primaryImageHash,
    }))
    .digest("hex");
  return { brand, model, spec, category, unit, parsedPrice, searchAliases, syncHash };
}

function quoteIdentityKey(brand: string, model: string, spec: string) {
  return JSON.stringify([brand.trim().toLowerCase(), model.trim().toLowerCase(), spec.trim().toLowerCase()]);
}

function safeAssetFilename(product: LibraryProduct): string {
  const base = [product.name.trim(), product.model.trim()].filter(Boolean).join("-") || product.id;
  const cleaned = base.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return `${(cleaned || product.id).slice(0, 80)}.png`;
}

export async function syncProductLibraryToKb(companyId: string): Promise<KbProductSyncResponse> {
  return store.transaction(db => syncProductLibraryToKbTx(db, companyId));
}

export async function syncProductLibraryToKbTx(db: PoolClient, companyId: string): Promise<KbProductSyncResponse> {
  const { rows: stateRows } = await db.query<{
    products: LibraryProduct[] | null;
    companies: CompanyProfile[] | null;
  }>(
    `SELECT data->'productLibrary' AS products, data->'companies' AS companies
     FROM workspace_state WHERE workspace_id=$1`,
    [workspaceId],
  );
  const products = Array.isArray(stateRows[0]?.products) ? stateRows[0].products : [];
  const companies = Array.isArray(stateRows[0]?.companies) ? stateRows[0].companies : [];
  const activeCompanies = companies.filter(c => c && !c.disabled);
  const isMultiCompany = activeCompanies.length >= 2;

  const { rows: rawQuoteRows } = await db.query<{ id: string; data: RawQuoteMeta }>(
    `SELECT id, data FROM kb_quote_rows WHERE workspace_id=$1 AND company_id=$2`,
    [workspaceId, companyId],
  );
  const { rows: rawAssetRows } = await db.query<{ id: string; asset_hash: string | null; data: RawAssetMeta }>(
    `SELECT id, asset_hash, data FROM kb_assets WHERE workspace_id=$1 AND company_id=$2`,
    [workspaceId, companyId],
  );

  const managedQuotesBySource = new Map<string, { id: string; data: RawQuoteMeta }>();
  const manualQuotesByProductId = new Set<string>();
  const manualQuotesByKey = new Set<string>();
  for (const row of rawQuoteRows) {
    const src = String(row.data.sourceRef ?? "");
    if (src.startsWith("product_library:")) {
      managedQuotesBySource.set(src, row);
    } else {
      if (row.data.productId) manualQuotesByProductId.add(row.data.productId);
      manualQuotesByKey.add(quoteIdentityKey(row.data.brand ?? "", row.data.model ?? "", row.data.spec ?? ""));
    }
  }

  const assetsByPathKey = new Map<string, { id: string; assetHash: string | null; data: RawAssetMeta }>();
  for (const row of rawAssetRows) {
    const key = kbAssetPathKey(row.data.relativePath || row.data.filename || "");
    if (key) assetsByPathKey.set(key, { id: row.id, assetHash: row.asset_hash, data: row.data });
  }

  const eligible: LibraryProduct[] = [];
  let skippedDisabled = 0;
  let skippedUnassigned = 0;
  let skippedOtherCompany = 0;

  for (const product of products) {
    if (!product || typeof product.id !== "string" || !product.id.trim()) continue;
    if (product.disabled) {
      skippedDisabled++;
      continue;
    }
    const ownerCompany = product.companyId?.trim() || "";
    if (isMultiCompany) {
      if (!ownerCompany) {
        skippedUnassigned++;
        continue;
      }
      if (ownerCompany !== companyId) {
        skippedOtherCompany++;
        continue;
      }
    } else if (ownerCompany && ownerCompany !== companyId) {
      skippedOtherCompany++;
      continue;
    }
    eligible.push(product);
  }

  const candidateImageHashes = [...new Set(
    eligible
      .map(p => p.images?.[0])
      .filter((h): h is string => typeof h === "string" && HASH_RE.test(h))
      .map(h => h.toLowerCase()),
  )];
  const existingAssets = new Set<string>();
  if (candidateImageHashes.length) {
    const { rows } = await db.query<{ hash: string }>(
      "SELECT hash FROM assets WHERE workspace_id=$1 AND hash=ANY($2::text[])",
      [workspaceId, candidateImageHashes],
    );
    for (const r of rows) existingAssets.add(r.hash.toLowerCase());
  }

  const quoteChanges: Array<{ id: string; data: Record<string, unknown> }> = [];
  const assetChanges: Array<{ id: string; data: Record<string, unknown> }> = [];
  let insertedQuotes = 0;
  let updatedQuotes = 0;
  let unchangedQuotes = 0;
  let skippedManual = 0;
  let syncedAssets = 0;
  let unchangedAssets = 0;

  for (const product of eligible) {
    const rawPrimaryImage = product.images?.[0];
    const primaryImageHash =
      typeof rawPrimaryImage === "string" && HASH_RE.test(rawPrimaryImage) && existingAssets.has(rawPrimaryImage.toLowerCase())
        ? rawPrimaryImage.toLowerCase()
        : null;

    const payload = buildQuoteSyncPayload(product, primaryImageHash);
    const sourceRef = productSourceRef(product.id);
    const managed = managedQuotesBySource.get(sourceRef);
    const identityKey = quoteIdentityKey(payload.brand, payload.model, payload.spec);

    if (!managed) {
      if (manualQuotesByProductId.has(product.id) || manualQuotesByKey.has(identityKey)) {
        skippedManual++;
      } else {
        quoteChanges.push({
          id: randomUUID(),
          data: {
            productId: product.id,
            brand: payload.brand,
            model: payload.model,
            spec: payload.spec,
            category: payload.category,
            unit: payload.unit,
            costPrice: payload.parsedPrice,
            costCurrency: "USD",
            formulaMode: "fixed_usd",
            stockStatus: "in_stock",
            restrictions: "",
            sourceRef,
            searchAliases: payload.searchAliases,
            materialScope: "company",
            tags: ["product-library"],
            syncHash: payload.syncHash,
            syncedPrice: payload.parsedPrice,
          },
        });
        insertedQuotes++;
      }
    } else if (managed.data.syncHash === payload.syncHash) {
      unchangedQuotes++;
    } else {
      const prev = managed.data;
      const pricingCustomized =
        prev.formulaMode !== "fixed_usd" ||
        (prev.costCurrency ?? "USD") !== "USD" ||
        (prev.syncedPrice !== undefined && prev.costPrice !== prev.syncedPrice);
      quoteChanges.push({
        id: managed.id,
        data: {
          productId: product.id,
          brand: payload.brand,
          model: payload.model,
          spec: payload.spec,
          category: payload.category,
          unit: payload.unit,
          costPrice: pricingCustomized ? prev.costPrice : payload.parsedPrice,
          costCurrency: prev.costCurrency ?? "USD",
          formulaMode: prev.formulaMode ?? "fixed_usd",
          stockStatus: prev.stockStatus ?? "in_stock",
          restrictions: prev.restrictions ?? "",
          sourceRef,
          searchAliases: payload.searchAliases,
          ...(prev.materialScope ? { materialScope: prev.materialScope } : { materialScope: "company" }),
          ...(prev.tags?.length ? { tags: prev.tags } : { tags: ["product-library"] }),
          syncHash: payload.syncHash,
          syncedPrice: payload.parsedPrice,
        },
      });
      updatedQuotes++;
    }

    if (primaryImageHash) {
      const relativePath = `product-library/${product.id}.png`;
      const pathKey = kbAssetPathKey(relativePath);
      const existingAsset = assetsByPathKey.get(pathKey);
      const assetSyncHash = createHash("sha256")
        .update(JSON.stringify({
          productId: product.id,
          name: product.name.trim(),
          model: product.model.trim(),
          primaryImageHash,
        }))
        .digest("hex");

      if (
        existingAsset &&
        existingAsset.data.syncHash === assetSyncHash &&
        existingAsset.assetHash === primaryImageHash
      ) {
        unchangedAssets++;
      } else {
        const title = [product.name.trim(), product.model.trim()].filter(Boolean).join(" ") || safeAssetFilename(product);
        const sendPolicy: KbAssetPolicy = existingAsset?.data.sendPolicy === "forbidden" ? "forbidden" : "allow";
        assetChanges.push({
          id: existingAsset?.id ?? randomUUID(),
          data: {
            filename: safeAssetFilename(product),
            relativePath,
            title,
            useCase: existingAsset?.data.useCase || "产品库主图",
            cautionNote: existingAsset?.data.cautionNote || "",
            sendPolicy,
            assetHash: primaryImageHash,
            materialScope: existingAsset?.data.materialScope ?? "company",
            tags: existingAsset?.data.tags?.length ? existingAsset.data.tags : ["product-library"],
            syncHash: assetSyncHash,
          },
        });
        syncedAssets++;
      }
    }
  }

  if (!quoteChanges.length && !assetChanges.length) {
    const current = await loadKb(companyId, db);
    return {
      insertedQuotes,
      updatedQuotes,
      unchangedQuotes,
      skippedManual,
      skippedDisabled,
      skippedUnassigned,
      skippedOtherCompany,
      syncedAssets,
      unchangedAssets,
      revisionBumped: false,
      isMultiCompany,
      company: current.company,
    };
  }

  await lockCompanyTx(db, companyId);
  await upsertTx(db, companyId, "quotes", quoteChanges);
  await upsertTx(db, companyId, "assets", assetChanges);
  await bumpTx(db, companyId);
  const next = await loadKb(companyId, db);
  return {
    insertedQuotes,
    updatedQuotes,
    unchangedQuotes,
    skippedManual,
    skippedDisabled,
    skippedUnassigned,
    skippedOtherCompany,
    syncedAssets,
    unchangedAssets,
    revisionBumped: true,
    isMultiCompany,
    company: next.company,
  };
}
