import type { PoolClient } from "pg";
import type { VelaCoreMutationScope, VelaCoreToolReceipt } from "../../src/bot-tools.ts";
import { ApiError } from "../api-error.ts";
import { workspaceId } from "../store.ts";
import type { Actor } from "./validation.ts";

export interface StoredToolReceipt {
  result: unknown;
  receipt: VelaCoreToolReceipt;
  mutatedScopes: VelaCoreMutationScope[];
  deduplicated: true;
}

function receiptConflict(): never {
  throw new ApiError(409, "相同操作号不能提交不同内容，请更换操作号重试");
}

export async function readToolReceiptTx(
  c: PoolClient,
  a: Pick<Actor, "owner">,
  tool: string,
  opId: string,
  requestHash: string,
): Promise<StoredToolReceipt | null> {
  const row = (await c.query<{
    request_hash: string;
    result_json: unknown;
    receipt_json: VelaCoreToolReceipt;
    mutated_scopes: VelaCoreMutationScope[];
  }>(
    `SELECT request_hash, result_json, receipt_json, mutated_scopes
     FROM bot_tool_receipts
     WHERE workspace_id=$1 AND owner_member_id=$2 AND tool=$3 AND op_id=$4`,
    [workspaceId, a.owner, tool, opId],
  )).rows[0];
  if (!row) return null;
  if (row.request_hash !== requestHash) receiptConflict();
  return {
    result: row.result_json,
    receipt: row.receipt_json,
    mutatedScopes: Array.isArray(row.mutated_scopes) ? row.mutated_scopes : [],
    deduplicated: true,
  };
}

export async function saveToolReceiptTx(
  c: PoolClient,
  a: Pick<Actor, "owner">,
  tool: string,
  opId: string,
  requestHash: string,
  resultJson: unknown,
  receiptJson: VelaCoreToolReceipt,
  mutatedScopes: readonly VelaCoreMutationScope[],
): Promise<void> {
  const scopes = [...new Set(mutatedScopes)];
  const inserted = await c.query(
    `INSERT INTO bot_tool_receipts(workspace_id, owner_member_id, tool, op_id, request_hash, result_json, receipt_json, mutated_scopes)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT(workspace_id, owner_member_id, tool, op_id) DO NOTHING`,
    [workspaceId, a.owner, tool, opId, requestHash, JSON.stringify(resultJson), JSON.stringify(receiptJson), JSON.stringify(scopes)],
  );
  if (inserted.rowCount === 0) {
    const existing = await readToolReceiptTx(c, a, tool, opId, requestHash);
    if (!existing) receiptConflict();
  }
}
