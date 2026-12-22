import type { WriteResult } from "./core.ts";
import type { PoolClient } from "pg";
import type { BotCoreGrants } from "../../src/bot-types.ts";
import { resolve } from "../crm/chat-signals.ts";
import { valid, decideReminder } from "../chat/reminders.ts";
import { linkCustomerTx } from "../chat/store.ts";
import { direct } from "../chat/takeover.ts";
import { workspaceId } from "../store.ts";
import { customerIdsTx } from "./crm-tools.ts";
import { conflict, forbidden, uuid, type Actor } from "./validation.ts";

export async function chatWriteTx(c: PoolClient, a: Actor, g: BotCoreGrants, accounts: string[], tool: string,
  args: Record<string,unknown>): Promise<WriteResult> {
  const threadId = uuid(args.threadId);
  const thread = (await c.query(`SELECT binding_epoch,activity_epoch,detected_lang,customer_id FROM chat_threads t
    WHERE workspace_id=$1 AND wa_account_id=$2 AND t.id=$3 AND ${direct} FOR UPDATE`,
    [workspaceId,args.accountId,threadId])).rows[0];
  if (!thread) forbidden();
  if (tool === "vela_chat_bind_customer") {
    if (args.expectedBindingEpoch !== undefined && Number(thread.binding_epoch) !== args.expectedBindingEpoch) conflict();
    const customerId = String(args.customerId);
    const ids = await customerIdsTx(c,g,accounts);
    if (ids && !ids.has(customerId)) forbidden();
    await linkCustomerTx(c,a.user,threadId,customerId);
    return {data:{threadId,customerId},mutatedScopes:["chat","crm"]};
  }
  if (args.expectedActivityEpoch !== undefined && Number(thread.activity_epoch) !== args.expectedActivityEpoch) conflict();
  const id = args.reminderId ?? (await c.query(`SELECT id FROM chat_reply_reminders WHERE workspace_id=$1 AND thread_id=$2
    AND status IN ('pending','due','draft_ready') ORDER BY due_at DESC LIMIT 1`,[workspaceId,threadId])).rows[0]?.id;
  const result = id && await decideReminder(c,uuid(id),threadId,thread.detected_lang,a.owner,false,thread.activity_epoch);
  if (id && !result) conflict();
  const inbound = await c.query(`SELECT m.id FROM chat_messages m WHERE m.workspace_id=$1 AND m.wa_account_id=$2
    AND m.thread_id=$3 AND m.direction='in' AND ${valid} ORDER BY m.sent_at DESC,m.created_at DESC,m.id DESC LIMIT 1`,
    [workspaceId,args.accountId,threadId]);
  if (!inbound.rowCount) conflict();
  await resolve(c,a.user,{id:threadId,accountId:uuid(args.accountId),customerId:thread.customer_id,
    inboundId:inbound.rows[0].id},inbound.rows[0].id);
  await c.query("UPDATE chat_threads SET needs_reply=false WHERE workspace_id=$1 AND id=$2",[workspaceId,threadId]);
  return {data:{threadId,handled:true,reminder:result},mutatedScopes:["chat","crm"]};
}
