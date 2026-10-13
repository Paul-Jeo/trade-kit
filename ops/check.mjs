#!/usr/bin/env node
// No application Store import: all database queries run inside BEGIN READ ONLY.
import pg from 'pg';
import { databaseUrl, options, queueWarnings } from './common.mjs';

const usage = `Usage: node --env-file-if-exists=.env ops/check.mjs [--url http://127.0.0.1:5173] [--db-only | --http-only]
Environment: DATABASE_URL (or QUOTE_DATABASE_URL_FILE), QUOTE_WORKSPACE_ID (default local),
QUOTE_OPS_BACKLOG_SECONDS (default 300).
Reads only HTTP HEAD / and workspace-scoped DB aggregates. Does not initialize schema or log credentials.
Exit: 0 checks pass; 1 unavailable/schema missing; 2 failed jobs or stale backlog; 3 configuration error.
HTTP reachability and queue metrics do not prove authenticated API behavior or an idle worker's liveness.`;

async function main() {
  let args;
  try {
    args = options(process.argv.slice(2), ['--url', '--db-only', '--http-only', '--help']);
    if (args['--db-only'] && args['--http-only']) throw new Error();
  } catch { console.error('Invalid options. Use --help.'); return 3; }
  if (args['--help']) { console.log(usage); return 0; }
  const seconds = Number(process.env.QUOTE_OPS_BACKLOG_SECONDS || 300);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 86400) { console.error('Invalid backlog threshold.'); return 3; }
  const limits = {};
  for (const period of ['daily', 'monthly']) {
    const raw = process.env[`QUOTE_GEMINI_${period.toUpperCase()}_LIMIT`] ?? 'unlimited';
    if (raw === 'unlimited') { limits[period] = null; continue; }
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) { console.error('Invalid translation limit.'); return 3; }
    limits[period] = Number(raw);
  }
  const report = { checkedAt: new Date().toISOString(), http: { skipped: Boolean(args['--db-only']) }, database: { skipped: Boolean(args['--http-only']) }, warnings: [] };
  let unavailable = false;
  if (!args['--db-only']) {
    let url;
    try {
      url = new URL(args['--url'] || 'http://127.0.0.1:5173');
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) throw new Error();
    } catch { console.error('Invalid HTTP origin; credentials and query strings are not accepted.'); return 3; }
    try {
      const response = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) });
      report.http = { reachable: response.status === 200, status: response.status, scope: 'frontend HEAD / only' };
      unavailable ||= !report.http.reachable;
    } catch { report.http = { reachable: false, error: 'HTTP_UNAVAILABLE' }; unavailable = true; }
  }
  if (!args['--http-only']) {
    let client;
    try {
      client = new pg.Client({ connectionString: databaseUrl(), connectionTimeoutMillis: 5000, application_name: 'trade-kit-ops-readonly' });
      client.on('error', () => {});
      await client.connect();
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5000ms'");
      const metadata = await client.query("SELECT current_setting('transaction_read_only') AS readonly, current_setting('server_version') AS version, to_regclass('public.workspace_state') IS NOT NULL AS state_schema, to_regclass('public.pdf_jobs') IS NOT NULL AS jobs_schema, to_regclass('public.localizations') IS NOT NULL AS translation_schema, to_regclass('public.translation_budgets') IS NOT NULL AS budget_schema");
      const info = metadata.rows[0];
      report.database = { reachable: true, readOnlyTransaction: info.readonly === 'on', serverVersion: info.version, stateSchema: info.state_schema, jobsSchema: info.jobs_schema, translationSchema: info.translation_schema, budgetSchema: info.budget_schema };
      if (!info.state_schema || !info.jobs_schema || !info.translation_schema || !info.budget_schema) {
        report.database.error = 'SCHEMA_NOT_INITIALIZED'; unavailable = true;
      } else {
        const workspace = process.env.QUOTE_WORKSPACE_ID || 'local';
        const jobs = await client.query(`SELECT
          count(*) FILTER (WHERE status='queued')::integer AS queued,
          count(*) FILTER (WHERE status='running')::integer AS running,
          count(*) FILTER (WHERE status='failed')::integer AS failed,
          count(*) FILTER (WHERE status='succeeded')::integer AS succeeded,
          count(*) FILTER (WHERE status='running' AND lease_until<now())::integer AS expired_running,
          count(*) FILTER (WHERE status='queued' AND created_at<now()-($2*interval '1 second'))::integer AS stale_queued,
          coalesce(max(extract(epoch FROM now()-created_at)) FILTER (WHERE status='queued'),0)::integer AS oldest_queued_seconds
          FROM pdf_jobs WHERE workspace_id=$1`, [workspace, seconds]);
        report.database.jobs = jobs.rows[0];
        report.database.workspaceStatePresent = (await client.query('SELECT EXISTS(SELECT 1 FROM workspace_state WHERE workspace_id=$1) AS present', [workspace])).rows[0].present;
        report.warnings.push(...queueWarnings(jobs.rows[0]));
        const translations = await client.query(`SELECT
          count(*) FILTER (WHERE status='queued')::integer AS queued,
          count(*) FILTER (WHERE status='running')::integer AS running,
          count(*) FILTER (WHERE status='failed')::integer AS failed,
          count(*) FILTER (WHERE status='succeeded')::integer AS succeeded,
          count(*) FILTER (WHERE status='running' AND lease_until<now())::integer AS expired_running,
          count(*) FILTER (WHERE status='queued' AND created_at<now()-($2*interval '1 second'))::integer AS stale_queued,
          coalesce(max(extract(epoch FROM now()-created_at)) FILTER (WHERE status='queued'),0)::integer AS oldest_queued_seconds,
          coalesce(sum(CASE WHEN jsonb_typeof(usage->'requests')='number' THEN (usage->>'requests')::numeric ELSE 0 END),0) AS recorded_requests,
          coalesce(sum(CASE WHEN jsonb_typeof(usage->'input')='number' THEN (usage->>'input')::numeric ELSE 0 END),0) AS recorded_input_tokens,
          coalesce(sum(CASE WHEN jsonb_typeof(usage->'output')='number' THEN (usage->>'output')::numeric ELSE 0 END),0) AS recorded_output_tokens,
          coalesce(sum(pg_column_size(quote)+pg_column_size(entries)+pg_column_size(usage)),0)::text AS stored_payload_bytes
          FROM localizations WHERE workspace_id=$1`, [workspace, seconds]);
        report.database.translations = translations.rows[0];
        report.warnings.push(...queueWarnings(translations.rows[0]).map(code => `TRANSLATION_${code}`));
        // Payload sizes only, scoped to this workspace. Excludes indexes, filesystem caches and other spaces.
        const storage = await client.query(`SELECT
          (SELECT count(*)::integer FROM assets WHERE workspace_id=$1) AS original_assets,
          (SELECT coalesce(sum(octet_length(bytes)),0)::text FROM assets WHERE workspace_id=$1) AS original_asset_bytes,
          (SELECT coalesce(sum(octet_length(bytes)),0)::text FROM asset_previews WHERE workspace_id=$1) AS asset_preview_bytes,
          (SELECT count(*)::integer FROM pdf_exports WHERE workspace_id=$1) AS pdf_exports,
          (SELECT coalesce(sum(octet_length(f.bytes)),0)::text FROM pdf_files f JOIN pdf_exports e ON e.id=f.export_id WHERE e.workspace_id=$1) AS pdf_file_bytes`, [workspace]);
        report.database.storage = storage.rows[0];
        const budget = (await client.query(`SELECT
          CASE WHEN day_start=(now() AT TIME ZONE 'UTC')::date THEN day_used ELSE 0 END AS day_used,
          CASE WHEN month_start=date_trunc('month',now() AT TIME ZONE 'UTC')::date THEN month_used ELSE 0 END AS month_used
          FROM translation_budgets WHERE workspace_id=$1`, [workspace])).rows[0];
        const dayUsed = Number(budget?.day_used || 0), monthUsed = Number(budget?.month_used || 0);
        report.database.translationBudget = { rowPresent: Boolean(budget), dailyUsed: dayUsed, monthlyUsed: monthUsed, dailyLimit: limits.daily, monthlyLimit: limits.monthly, blocked: (limits.daily !== null && dayUsed >= limits.daily) || (limits.monthly !== null && monthUsed >= limits.monthly), periodTimezone: 'UTC' };
        if (report.database.translationBudget.blocked) report.warnings.push('TRANSLATION_BUDGET_BLOCKED');
      }
      await client.query('ROLLBACK');
    } catch {
      report.database = { reachable: false, error: 'DATABASE_CHECK_FAILED' }; unavailable = true;
    } finally { await client?.end().catch(() => {}); }
  }
  report.passed = !unavailable && !report.warnings.length;
  console.log(JSON.stringify(report, null, 2));
  return unavailable ? 1 : report.warnings.length ? 2 : 0;
}
process.exitCode = await main();
