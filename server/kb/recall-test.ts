import { performance } from "node:perf_hooks";
import type { KbRecallTestRequest, KbRecallTestResponse } from "../../src/kb-types.ts";
import { diagnoseKb } from "./search.ts";

export async function runKbRecallTest(
  input: KbRecallTestRequest,
  options: { userRole?: string } = {},
): Promise<KbRecallTestResponse> {
  const started = performance.now();
  const { facts, quotes, assets, diagnostics } = await diagnoseKb(input, options.userRole === "admin");
  return { elapsedMs: Math.max(0, Math.round(performance.now() - started)), facts, quotes, assets, diagnostics };
}
