#!/usr/bin/env node
// No application Store import: all database queries run inside BEGIN READ ONLY.
import { constants } from 'node:fs';
import { access, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { databaseUrl, options, queueWarnings } from './common.mjs';

const usage = `Usage: node --env-file-if-exists=.env ops/check.mjs [--url http://127.0.0.1:5173] [--db-only | --http-only] [--chat-media-root dir]
Environment: DATABASE_URL (or QUOTE_DATABASE_URL_FILE), QUOTE_WORKSPACE_ID (default local),
QUOTE_OPS_BACKLOG_SECONDS (default 300), QUOTE_CHAT_MEDIA_ROOT, QUOTE_OPEN_ACCESS, QUOTE_SECURE_COOKIE.
Reads HTTP HEAD /, workspace-scoped DB aggregates and media directory permissions without writing.
Exit: 0 checks pass; 1 unavailable/schema missing; 2 operational warnings; 3 configuration error.
HTTP reachability and queue metrics do not prove authenticated API behavior or an idle worker's liveness.`;

// Both worker queues report the same status and lease metrics.
const queueColumns = `
  count(*) FILTER (WHERE status='queued')::integer AS queued,
  count(*) FILTER (WHERE status='running')::integer AS running,
  count(*) FILTER (WHERE status='failed')::integer AS failed,
  count(*) FILTER (WHERE status='succeeded')::integer AS succeeded,
  count(*) FILTER (WHERE status='running' AND lease_until<now())::integer AS expired_running,
  count(*) FILTER (WHERE status='queued' AND created_at<now()-($2*interval '1 second'))::integer AS stale_queued,
  coalesce(max(extract(epoch FROM now()-created_at)) FILTER (WHERE status='queued'),0)::integer AS oldest_queued_seconds`;

async function main() {
  let args;
  try {
    args = options(process.argv.slice(2), ['--url', '--db-only', '--http-only', '--chat-media-root', '--help']);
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
  const openAccess = (process.env.QUOTE_OPEN_ACCESS || '1') === '1';
  const secureCookie = process.env.QUOTE_SECURE_COOKIE === '1';
  report.accessMode = { openAccess, secureCookie };
  if (openAccess && secureCookie) report.warnings.push('OPEN_ACCESS_WITH_SECURE_COOKIE');
  const mediaRoot = args['--chat-media-root'] || process.env.QUOTE_CHAT_MEDIA_ROOT;
  if (mediaRoot) {
    try {
      const dir = resolve(mediaRoot);
      if (!(await lstat(dir)).isDirectory()) throw new Error();
      await access(dir, constants.R_OK | constants.W_OK | constants.X_OK);
      report.chatMedia = { writable: true };
    } catch {
      report.chatMedia = { writable: false, error: 'CHAT_MEDIA_UNAVAILABLE' };
      unavailable = true;
    }
  }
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
        const chat = (await client.query(`SELECT
          to_regclass('public.chat_media') IS NOT NULL AS media,
          to_regclass('public.wa_accounts') IS NOT NULL AS accounts`)).rows[0];
        report.database.chat = { accounts: null, uploadedAttachments: null };
        if (chat.accounts) {
          report.database.chat.accounts = (await client.query(
            'SELECT count(*)::integer AS n FROM public.wa_accounts WHERE workspace_id=$1', [workspace])).rows[0].n;
        }
        if (chat.media) {
          report.database.chat.uploadedAttachments = (await client.query(
            "SELECT count(*)::integer AS n FROM public.chat_media WHERE workspace_id=$1 AND status='uploaded'", [workspace])).rows[0].n;
        }
        const jobs = await client.query(`SELECT ${queueColumns}
          FROM pdf_jobs WHERE workspace_id=$1`, [workspace, seconds]);
        report.database.jobs = jobs.rows[0];
        report.database.workspaceStatePresent = (await client.query('SELECT EXISTS(SELECT 1 FROM workspace_state WHERE workspace_id=$1) AS present', [workspace])).rows[0].present;
        report.warnings.push(...queueWarnings(jobs.rows[0]));
        const translations = await client.query(`SELECT ${queueColumns},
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
