import type { PoolClient } from "pg";
import { initialWorkspace } from "../../src/domain.ts";
import { workspaceId } from "../store.ts";
import { bad } from "./validation.ts";
import type { WriteResult } from "./core.ts";

export async function settingsTx(c: PoolClient) {
  const row = (await c.query(`SELECT data->'_botPreferences'->'translation' AS prefs
    FROM workspace_state WHERE workspace_id=$1`,[workspaceId])).rows[0]?.prefs;
  return { translation:{ defaultTargetLang:row?.defaultTargetLang ?? "zh", provider:row?.provider,
    autoTranslateInbound:row?.autoTranslateInbound ?? false } };
}

export async function updateTranslationTx(c: PoolClient, args: Record<string,unknown>): Promise<WriteResult> {
  if (!Object.keys(args).length) bad();
  const { translation } = await settingsTx(c);
  await c.query(`UPDATE workspace_state SET data=coalesce(data,$2::jsonb)||jsonb_build_object('_botPreferences',coalesce(data->'_botPreferences','{}')||jsonb_build_object('translation',$3::jsonb))
    WHERE workspace_id=$1`,[workspaceId,initialWorkspace(),{...translation,...args}]);
  return { data:await settingsTx(c), mutatedScopes:["settings"] };
}
