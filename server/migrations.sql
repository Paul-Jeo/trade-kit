CREATE TABLE IF NOT EXISTS workspace_state (
 workspace_id text PRIMARY KEY, revision bigint NOT NULL DEFAULT 0, data jsonb
);
CREATE TABLE IF NOT EXISTS quote_revisions (
 workspace_id text NOT NULL, quote_id text NOT NULL, revision bigint NOT NULL,
 content_hash text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,quote_id,revision)
);
CREATE TABLE IF NOT EXISTS assets (
 workspace_id text NOT NULL, hash text NOT NULL, mime text NOT NULL, bytes bytea NOT NULL,
 PRIMARY KEY(workspace_id,hash)
);
CREATE TABLE IF NOT EXISTS pdf_exports (
 workspace_id text NOT NULL, cache_key text NOT NULL, id uuid NOT NULL UNIQUE,
 quote_id text NOT NULL, revision bigint NOT NULL, manifest jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,cache_key),
 FOREIGN KEY(workspace_id,quote_id,revision) REFERENCES quote_revisions(workspace_id,quote_id,revision)
);
CREATE TABLE IF NOT EXISTS pdf_files (
 export_id uuid NOT NULL REFERENCES pdf_exports(id), name text NOT NULL, bytes bytea NOT NULL,
 PRIMARY KEY(export_id,name)
);
CREATE TABLE IF NOT EXISTS members (
 id uuid PRIMARY KEY, workspace_id text NOT NULL, name text NOT NULL, role text NOT NULL CHECK(role IN ('admin','member')),
 password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(workspace_id,name)
);
-- Legacy accounts and standalone automatic administrators may have no phone.
ALTER TABLE members ADD COLUMN IF NOT EXISTS phone text;
CREATE UNIQUE INDEX IF NOT EXISTS members_workspace_phone_idx
 ON members(workspace_id, phone) WHERE phone IS NOT NULL;
CREATE TABLE IF NOT EXISTS sessions (
 token_hash text PRIMARY KEY, member_id uuid NOT NULL REFERENCES members(id), expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS template_versions (
 workspace_id text NOT NULL, template_id text NOT NULL, version bigint NOT NULL, content_hash text NOT NULL, data jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,template_id,version)
);
CREATE TABLE IF NOT EXISTS pdf_jobs (
 id uuid PRIMARY KEY, workspace_id text NOT NULL, cache_key text NOT NULL,
 quote_id text NOT NULL, revision bigint NOT NULL, quote jsonb NOT NULL, renderer_hash text NOT NULL,
 status text NOT NULL CHECK(status IN ('queued','running','succeeded','failed')), attempts integer NOT NULL DEFAULT 0,
 lease_token uuid, lease_until timestamptz, result jsonb, error text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,cache_key),
 FOREIGN KEY(workspace_id,quote_id,revision) REFERENCES quote_revisions(workspace_id,quote_id,revision)
);
CREATE INDEX IF NOT EXISTS pdf_jobs_claim ON pdf_jobs(workspace_id,status,created_at);
ALTER TABLE pdf_jobs ADD COLUMN IF NOT EXISTS cycle_attempts integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS pdf_job_events (
 id bigserial PRIMARY KEY, job_id uuid NOT NULL REFERENCES pdf_jobs(id), event text NOT NULL,
 detail text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS asset_previews (
 workspace_id text NOT NULL, asset_hash text NOT NULL, version text NOT NULL,
 metadata jsonb NOT NULL, bytes bytea NOT NULL,
 PRIMARY KEY(workspace_id,asset_hash,version),
 FOREIGN KEY(workspace_id,asset_hash) REFERENCES assets(workspace_id,hash)
);
CREATE TABLE IF NOT EXISTS localizations (
 id uuid PRIMARY KEY, workspace_id text NOT NULL, quote_id text NOT NULL, revision bigint NOT NULL,
 strategy text NOT NULL, quote jsonb NOT NULL, entries jsonb NOT NULL DEFAULT '[]',
 status text NOT NULL CHECK(status IN ('queued','running','succeeded','failed')),
 version integer NOT NULL DEFAULT 1, lease_token uuid, lease_until timestamptz,
 usage jsonb NOT NULL DEFAULT '{}', error text, model text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,quote_id,revision,strategy),
 FOREIGN KEY(workspace_id,quote_id,revision) REFERENCES quote_revisions(workspace_id,quote_id,revision)
);
CREATE INDEX IF NOT EXISTS localization_claim ON localizations(workspace_id,status,created_at);
ALTER TABLE pdf_jobs ADD COLUMN IF NOT EXISTS localization jsonb;
-- Which of an order's documents a job renders; NULL for a legacy quotation.
ALTER TABLE pdf_jobs ADD COLUMN IF NOT EXISTS view text;
CREATE TABLE IF NOT EXISTS translation_budgets (
 workspace_id text PRIMARY KEY,
 day_start date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC')::date),
 month_start date NOT NULL DEFAULT (date_trunc('month',now() AT TIME ZONE 'UTC')::date),
 day_used bigint NOT NULL DEFAULT 0 CHECK(day_used>=0),
 month_used bigint NOT NULL DEFAULT 0 CHECK(month_used>=0)
);
-- Current quote pointers keep quote-only writes independent of the large workspace JSON.
-- Existing workspace snapshots remain intact; the API overlays these revision records.
CREATE TABLE IF NOT EXISTS quote_heads (
 workspace_id text NOT NULL, quote_id text NOT NULL, revision bigint NOT NULL,
 metadata jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(workspace_id,quote_id),
 FOREIGN KEY(workspace_id,quote_id,revision) REFERENCES quote_revisions(workspace_id,quote_id,revision)
);
ALTER TABLE quote_heads ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}';
INSERT INTO quote_heads(workspace_id,quote_id,revision,metadata)
 SELECT w.workspace_id, q.value->>'id', (q.value->>'revision')::bigint,
   jsonb_strip_nulls(jsonb_build_object('updated',q.value->'updated','previewRevision',q.value->'previewRevision'))
 FROM workspace_state w
 CROSS JOIN LATERAL jsonb_array_elements(w.data->'quotes') q(value)
 JOIN quote_revisions r ON r.workspace_id=w.workspace_id
   AND r.quote_id=q.value->>'id' AND r.revision=(q.value->>'revision')::bigint
 ON CONFLICT DO NOTHING;
UPDATE quote_heads h SET metadata=jsonb_strip_nulls(jsonb_build_object('updated',r.data->'updated','previewRevision',r.data->'previewRevision'))
 FROM quote_revisions r WHERE h.metadata='{}'::jsonb AND r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision;
CREATE TABLE IF NOT EXISTS public_shares (
 token text PRIMARY KEY,
 workspace_id text NOT NULL,
 quote_id text NOT NULL,
 doc_type text NOT NULL,
 payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wa_accounts (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 member_id uuid NOT NULL REFERENCES members(id),
 wa_jid text NOT NULL,
 display_phone text NOT NULL DEFAULT '',
 label text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','disabled')),
 last_cursor bigint NOT NULL DEFAULT 0,
 last_seen_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,wa_jid)
);
CREATE INDEX IF NOT EXISTS wa_accounts_member_idx ON wa_accounts(workspace_id,member_id);

CREATE TABLE IF NOT EXISTS chat_threads (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 wa_account_id uuid NOT NULL REFERENCES wa_accounts(id),
 peer_jid text NOT NULL,
 peer_phone text NOT NULL DEFAULT '',
 peer_name text NOT NULL DEFAULT '',
 is_group boolean NOT NULL DEFAULT false,
 customer_id text,
 detected_lang text NOT NULL DEFAULT '',
 last_message_at timestamptz,
 last_direction text NOT NULL DEFAULT '' CHECK(last_direction IN ('','in','out')),
 last_preview text NOT NULL DEFAULT '',
 needs_reply boolean NOT NULL DEFAULT false,
 message_count integer NOT NULL DEFAULT 0 CHECK(message_count>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,wa_account_id,peer_jid),
 UNIQUE(id,wa_account_id)
);
CREATE INDEX IF NOT EXISTS chat_threads_recent_idx ON chat_threads(workspace_id,last_message_at DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS chat_messages (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 thread_id uuid NOT NULL,
 wa_account_id uuid NOT NULL,
 external_msg_id text,
 canonical_key text,
 direction text NOT NULL CHECK(direction IN ('in','out')),
 msg_type text NOT NULL DEFAULT 'chat',
 body_text text NOT NULL DEFAULT '',
 translated_text text NOT NULL DEFAULT '',
 translated_lang text NOT NULL DEFAULT '',
 ack integer,
 sent_at timestamptz NOT NULL,
 first_sent_at timestamptz,
 edited_at timestamptz,
 deleted_at timestamptz,
 raw_meta jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(thread_id,wa_account_id) REFERENCES chat_threads(id,wa_account_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_ext_uniq
 ON chat_messages(wa_account_id,thread_id,direction,external_msg_id) WHERE external_msg_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_canon_uniq
 ON chat_messages(wa_account_id,thread_id,direction,canonical_key) WHERE external_msg_id IS NULL AND canonical_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS chat_messages_thread_time_idx ON chat_messages(thread_id,sent_at DESC,created_at DESC);
CREATE INDEX IF NOT EXISTS chat_messages_greeting_idx ON chat_messages(wa_account_id,thread_id,sent_at)
 WHERE direction='out' AND msg_type='automated_greeting_message';

CREATE TABLE IF NOT EXISTS chat_message_aliases (
 wa_account_id uuid NOT NULL,
 thread_id uuid NOT NULL,
 external_msg_id text NOT NULL,
 message_id uuid NOT NULL REFERENCES chat_messages(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(wa_account_id,thread_id,external_msg_id)
);
CREATE TABLE IF NOT EXISTS chat_message_revisions (
 id uuid PRIMARY KEY,
 message_id uuid NOT NULL REFERENCES chat_messages(id),
 prev_body_text text NOT NULL,
 new_body_text text NOT NULL,
 edited_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_message_revisions_msg_idx ON chat_message_revisions(message_id);

CREATE TABLE IF NOT EXISTS chat_media (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 wa_account_id uuid NOT NULL REFERENCES wa_accounts(id),
 message_id uuid NOT NULL REFERENCES chat_messages(id),
 sha256 text CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 detected_mime text NOT NULL DEFAULT 'application/octet-stream',
 client_mime text NOT NULL DEFAULT '',
 filename text NOT NULL DEFAULT '',
 size_bytes bigint NOT NULL DEFAULT 0 CHECK(size_bytes>=0),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','uploaded','failed','too_large')),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status<>'uploaded' OR sha256 IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS chat_media_msg_idx ON chat_media(message_id);
CREATE INDEX IF NOT EXISTS chat_media_account_sha_idx ON chat_media(wa_account_id,sha256)
 WHERE sha256 IS NOT NULL AND status='uploaded';

CREATE TABLE IF NOT EXISTS chat_ai_suggestions (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 thread_id uuid NOT NULL,
 wa_account_id uuid NOT NULL,
 trigger_message_id uuid REFERENCES chat_messages(id),
 member_id uuid NOT NULL REFERENCES members(id),
 user_intent text NOT NULL DEFAULT '',
 target_lang text NOT NULL DEFAULT '',
 suggestions jsonb NOT NULL DEFAULT '[]',
 adopted_index integer,
 provider text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(thread_id,wa_account_id) REFERENCES chat_threads(id,wa_account_id)
);

CREATE TABLE IF NOT EXISTS crm_profiles (
 workspace_id text NOT NULL, customer_id text NOT NULL, tier text CHECK(tier IN ('A','B','C')),
 archived_at text, do_not_contact boolean NOT NULL DEFAULT false, owner text, next_followup text, next_action text,
 city_port text, cycle text, needs text, latest_summary text, legacy_silent_activate boolean NOT NULL DEFAULT false,
 stage_needs_confirm boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,customer_id)
);
CREATE TABLE IF NOT EXISTS crm_opportunities (
 workspace_id text NOT NULL, id text NOT NULL, customer_id text NOT NULL, title text NOT NULL,
 is_primary boolean NOT NULL, stage text NOT NULL CHECK(stage IN ('S1','S2','S3','S4','S5')),
 status text NOT NULL CHECK(status IN ('open','paused','won','lost')), paused_resume_date text,
 won_at timestamptz, won_basis text, historical_won boolean NOT NULL DEFAULT false,
 lost_at timestamptz, lost_from_stage text, loss_reason_tag_ids text[] NOT NULL DEFAULT '{}',
 linked_order_ids text[] NOT NULL DEFAULT '{}', next_followup text, next_action text,
 version integer NOT NULL DEFAULT 1 CHECK(version>0), PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,customer_id) REFERENCES crm_profiles(workspace_id,customer_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS crm_primary_opportunity ON crm_opportunities(workspace_id,customer_id) WHERE is_primary;
CREATE TABLE IF NOT EXISTS crm_catalog_meta (
 workspace_id text PRIMARY KEY, version integer NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS crm_tag_catalog (
 workspace_id text NOT NULL, id text NOT NULL, dimension text NOT NULL, label text NOT NULL,
 aliases jsonb NOT NULL DEFAULT '[]', tone text NOT NULL, is_system boolean NOT NULL DEFAULT false,
 disabled boolean NOT NULL DEFAULT false, PRIMARY KEY(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS crm_tag_links (
 workspace_id text NOT NULL, entity_type text NOT NULL CHECK(entity_type IN ('customer','opportunity')),
 entity_id text NOT NULL, tag_id text NOT NULL, source text NOT NULL, acceptance text NOT NULL, evidence_version text NOT NULL,
 PRIMARY KEY(workspace_id,entity_type,entity_id,tag_id),
 FOREIGN KEY(workspace_id,tag_id) REFERENCES crm_tag_catalog(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS crm_events (
 workspace_id text NOT NULL, id text NOT NULL, customer_id text, opportunity_id text, kind text NOT NULL,
 actor text NOT NULL, actor_id text, occurred_at timestamptz, recorded_at timestamptz NOT NULL DEFAULT now(),
 op_id text NOT NULL, evidence_refs jsonb NOT NULL DEFAULT '[]',
 visibility text NOT NULL CHECK(visibility IN ('workspace_shared','account_scoped')), account_id uuid,
 summary text NOT NULL, detail text, channel text, raw_legacy jsonb, PRIMARY KEY(workspace_id,id),
 CHECK(visibility='workspace_shared' OR account_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS crm_events_customer ON crm_events(workspace_id,customer_id,occurred_at DESC NULLS LAST,id);
CREATE INDEX IF NOT EXISTS crm_events_recent ON crm_events(workspace_id,recorded_at DESC,id);
CREATE TABLE IF NOT EXISTS crm_action_receipts (
 workspace_id text NOT NULL, actor_id text NOT NULL, op_id text NOT NULL, request_hash text NOT NULL,
 receipt jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,actor_id,op_id)
);
CREATE TABLE IF NOT EXISTS crm_reply_resolutions (
 workspace_id text NOT NULL, thread_id uuid NOT NULL, wa_account_id uuid NOT NULL,
 resolved_inbound_message_id uuid NOT NULL, resolved_by text NOT NULL, resolved_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,thread_id), FOREIGN KEY(thread_id,wa_account_id) REFERENCES chat_threads(id,wa_account_id)
);
CREATE TABLE IF NOT EXISTS crm_ai_suggestions (
 workspace_id text NOT NULL, id text NOT NULL, entity_type text NOT NULL CHECK(entity_type IN ('customer','opportunity')),
 entity_id text NOT NULL, tag_id text NOT NULL, dedupe_key text NOT NULL, evidence_version text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','invalidated')),
 payload jsonb NOT NULL DEFAULT '{}', evidence_refs jsonb NOT NULL DEFAULT '[]', account_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz, decided_by text, PRIMARY KEY(workspace_id,id)
);
CREATE TABLE IF NOT EXISTS crm_migration_state (
 workspace_id text PRIMARY KEY, mapping_version text NOT NULL, migrated_at timestamptz NOT NULL DEFAULT now(),
 summary jsonb NOT NULL, anomalies jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS crm_extraction_watermarks (
 workspace_id text NOT NULL, wa_account_id uuid NOT NULL, thread_id uuid NOT NULL,
 binding_generation text NOT NULL, extractor_version text NOT NULL, customer_id text NOT NULL,
 content_digest text NOT NULL, message_ids jsonb NOT NULL DEFAULT '[]', media_ids jsonb NOT NULL DEFAULT '[]',
 last_job_id text, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,wa_account_id,thread_id,binding_generation,extractor_version)
);
CREATE TABLE IF NOT EXISTS crm_extraction_jobs (
 workspace_id text NOT NULL, id text NOT NULL, account_id uuid NOT NULL, thread_id uuid NOT NULL,
 customer_id text NOT NULL, binding_generation text NOT NULL, extractor_version text NOT NULL,
 status text NOT NULL CHECK(status IN ('completed','failed','skipped_up_to_date')),
 model_name text NOT NULL DEFAULT '', input_digest text NOT NULL, summary_draft jsonb,
 profile_hints jsonb NOT NULL DEFAULT '{}', stage_hint jsonb, uncovered_scope jsonb NOT NULL DEFAULT '[]',
 error_message text, actor_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
 PRIMARY KEY(workspace_id,id)
);
CREATE INDEX IF NOT EXISTS crm_extraction_jobs_recent_idx ON crm_extraction_jobs(workspace_id,created_at DESC);
CREATE INDEX IF NOT EXISTS crm_extraction_jobs_customer_idx ON crm_extraction_jobs(workspace_id,customer_id,created_at DESC);
CREATE TABLE IF NOT EXISTS crm_document_parse_cache (
 workspace_id text NOT NULL, account_id uuid NOT NULL, sha256 text NOT NULL, parser_version text NOT NULL,
 detected_mime text NOT NULL, status text NOT NULL
   CHECK(status IN ('parsed','metadata_only','oversized','encrypted','unsupported','failed')),
 excerpt text NOT NULL DEFAULT '', metadata jsonb NOT NULL DEFAULT '{}', uncovered_reason text,
 parsed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,account_id,sha256,parser_version)
);
CREATE INDEX IF NOT EXISTS crm_ai_suggestions_entity_status_idx
 ON crm_ai_suggestions(workspace_id,entity_type,entity_id,status);
CREATE INDEX IF NOT EXISTS crm_ai_suggestions_dedupe_idx
 ON crm_ai_suggestions(workspace_id,entity_type,entity_id,dedupe_key,evidence_version);

CREATE INDEX IF NOT EXISTS chat_threads_account_recent_idx
 ON chat_threads(workspace_id,wa_account_id,last_message_at DESC NULLS LAST,id);
CREATE INDEX IF NOT EXISTS chat_threads_needs_reply_idx
 ON chat_threads(workspace_id,wa_account_id,last_message_at DESC NULLS LAST,id) WHERE needs_reply;
CREATE INDEX IF NOT EXISTS chat_ai_suggestions_thread_recent_idx
 ON chat_ai_suggestions(workspace_id,thread_id,wa_account_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);

ALTER TABLE chat_media ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0 CHECK(position>=0);
DO $$
BEGIN
-- Recover device order only when every ID matches syncMessage's message:index scheme.
-- Otherwise keep the old reader's order for the entire message.
WITH unpositioned AS (
 SELECT message_id FROM chat_media GROUP BY message_id HAVING count(*)>1 AND max(position)=0
), ranked AS (
 SELECT id,message_id,row_number() OVER (PARTITION BY message_id ORDER BY created_at,id)-1 AS ordinal
 FROM chat_media JOIN unpositioned USING(message_id)
), expected AS (
 SELECT message_id,ordinal,
   left(encode(sha256(convert_to(message_id::text || ':' || ordinal,'UTF8')),'hex'),32)::uuid AS id
 FROM ranked
), resolved AS (
 SELECT r.id,CASE WHEN bool_and(e.id IS NOT NULL) OVER (PARTITION BY r.message_id)
   THEN e.ordinal ELSE r.ordinal END AS ordinal
 FROM ranked r LEFT JOIN expected e USING(message_id,id)
)
UPDATE chat_media m SET position=r.ordinal FROM resolved r WHERE m.id=r.id AND r.ordinal>0;
END $$;
CREATE INDEX IF NOT EXISTS chat_media_message_position_idx ON chat_media(message_id,position,id);

ALTER TABLE wa_accounts ADD COLUMN IF NOT EXISTS reminder_enabled_at timestamptz;
ALTER TABLE wa_accounts ADD COLUMN IF NOT EXISTS reminder_delay_seconds integer NOT NULL DEFAULT 600;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='wa_accounts'::regclass
   AND conname='wa_accounts_reminder_delay_check') THEN
   ALTER TABLE wa_accounts ADD CONSTRAINT wa_accounts_reminder_delay_check CHECK(reminder_delay_seconds BETWEEN 60 AND 7200);
 END IF;
END $$;
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS activity_epoch bigint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS chat_reply_reminders (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 wa_account_id uuid NOT NULL,
 thread_id uuid NOT NULL,
 trigger_message_id uuid NOT NULL,
 meta_page_id text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','due','draft_ready','dismissed','cancelled','expired','auto_sent')),
 first_inbound_at timestamptz NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT now(),
 due_at timestamptz NOT NULL,
 activity_epoch bigint NOT NULL DEFAULT 0,
 draft_text text NOT NULL DEFAULT '',
 draft_lang text NOT NULL DEFAULT '',
 draft_source text NOT NULL DEFAULT '',
 cancel_reason text NOT NULL DEFAULT '',
 audit_meta jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(thread_id,wa_account_id) REFERENCES chat_threads(id,wa_account_id),
 FOREIGN KEY(trigger_message_id) REFERENCES chat_messages(id),
 UNIQUE(workspace_id,wa_account_id,thread_id,trigger_message_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_reply_reminders_one_active_idx
 ON chat_reply_reminders(workspace_id,wa_account_id,thread_id) WHERE status IN ('pending','due','draft_ready');
CREATE INDEX IF NOT EXISTS chat_reply_reminders_due_idx
 ON chat_reply_reminders(workspace_id,due_at,id) WHERE status IN ('pending','due','draft_ready');

ALTER TABLE chat_ai_suggestions ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS kb_companies (
 workspace_id text NOT NULL, company_id text NOT NULL, revision integer NOT NULL DEFAULT 0,
 pricing_config jsonb NOT NULL DEFAULT '{}', guard_config jsonb NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,company_id)
);
CREATE TABLE IF NOT EXISTS kb_entries (
 workspace_id text NOT NULL, company_id text NOT NULL, id uuid NOT NULL, data jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,company_id,id),
 FOREIGN KEY(workspace_id,company_id) REFERENCES kb_companies(workspace_id,company_id),
 CHECK(data->>'kind' IN ('rule','fact') AND data->>'status' IN ('active','deprecated'))
);
CREATE TABLE IF NOT EXISTS kb_quote_rows (
 workspace_id text NOT NULL, company_id text NOT NULL, id uuid NOT NULL, data jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,company_id,id),
 FOREIGN KEY(workspace_id,company_id) REFERENCES kb_companies(workspace_id,company_id),
 CHECK(data->>'formulaMode' IN ('markup','direct_fx','fixed_usd'))
);
CREATE TABLE IF NOT EXISTS kb_assets (
 workspace_id text NOT NULL, company_id text NOT NULL, id uuid NOT NULL, data jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,company_id,id),
 FOREIGN KEY(workspace_id,company_id) REFERENCES kb_companies(workspace_id,company_id),
 CHECK(data->>'sendPolicy' IN ('allow','restricted','forbidden'))
);
CREATE TABLE IF NOT EXISTS kb_import_runs (
 workspace_id text NOT NULL, company_id text NOT NULL, id uuid NOT NULL, base_revision integer NOT NULL,
 status text NOT NULL CHECK(status IN ('draft','applied','discarded')),
 source_files jsonb NOT NULL, source_ops jsonb NOT NULL, proposed_diff jsonb NOT NULL, conflicts jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), applied_at timestamptz,
 PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,company_id) REFERENCES kb_companies(workspace_id,company_id)
);
CREATE INDEX IF NOT EXISTS kb_import_runs_company_idx ON kb_import_runs(workspace_id,company_id,created_at DESC);

CREATE TABLE IF NOT EXISTS bot_policies (
 workspace_id text NOT NULL, owner_member_id uuid NOT NULL REFERENCES members(id),
 kind text NOT NULL CHECK(kind IN ('crm_daily')), enabled boolean NOT NULL DEFAULT false,
 local_time text NOT NULL DEFAULT '12:00', time_zone text NOT NULL DEFAULT 'Asia/Shanghai',
 next_due_at timestamptz, version integer NOT NULL DEFAULT 1 CHECK(version>0),
 approved_accounts jsonb NOT NULL DEFAULT '[]', attachment_mode text NOT NULL DEFAULT 'off' CHECK(attachment_mode IN ('off','authorized')),
 allowed_devices jsonb NOT NULL DEFAULT '[]', daily_cap integer NOT NULL DEFAULT 15 CHECK(daily_cap BETWEEN 1 AND 200),
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,owner_member_id,kind)
);
CREATE INDEX IF NOT EXISTS bot_policies_due_idx ON bot_policies(workspace_id,next_due_at,owner_member_id)
 WHERE enabled AND next_due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS bot_runs (
 workspace_id text NOT NULL, owner_member_id uuid NOT NULL, id uuid NOT NULL, kind text NOT NULL,
 trigger text NOT NULL CHECK(trigger IN ('manual','scheduled')), slot_key text NOT NULL, policy_version integer NOT NULL,
 scheduled_at timestamptz NOT NULL, cutoff_at timestamptz,
 state text NOT NULL CHECK(state IN ('waiting_device','leased','retry_wait','completed','skipped_no_change','needs_review','failed','cancelled','expired')),
 next_attempt_at timestamptz, lease_generation integer NOT NULL DEFAULT 0, lease_hash text, holder_device text,
 session_binding text, lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, step_seq integer NOT NULL DEFAULT 0,
 last_step_receipt jsonb, target_thread_id uuid, operation_id text, request_hash text,
 completed_count integer NOT NULL DEFAULT 0, skipped_count integer NOT NULL DEFAULT 0,
 failed_count integer NOT NULL DEFAULT 0, remaining_count integer NOT NULL DEFAULT 0, terminal_reason text NOT NULL DEFAULT '',
 last_heartbeat_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz, PRIMARY KEY(workspace_id,owner_member_id,id), UNIQUE(workspace_id,owner_member_id,kind,slot_key),
 FOREIGN KEY(workspace_id,owner_member_id,kind) REFERENCES bot_policies(workspace_id,owner_member_id,kind)
);
CREATE UNIQUE INDEX IF NOT EXISTS bot_runs_one_leased_idx ON bot_runs(workspace_id,owner_member_id) WHERE state='leased';
CREATE INDEX IF NOT EXISTS bot_runs_due_idx ON bot_runs(workspace_id,owner_member_id,next_attempt_at,scheduled_at)
 WHERE state IN ('waiting_device','retry_wait');
CREATE INDEX IF NOT EXISTS bot_runs_lease_idx ON bot_runs(workspace_id,lease_until) WHERE state='leased';

ALTER TABLE wa_accounts ADD COLUMN IF NOT EXISTS acl_epoch bigint NOT NULL DEFAULT 1;
ALTER TABLE chat_threads
 ADD COLUMN IF NOT EXISTS binding_epoch bigint NOT NULL DEFAULT 1,
 ADD COLUMN IF NOT EXISTS source_rev bigint NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS dirty_since timestamptz,
 ADD COLUMN IF NOT EXISTS retry_at timestamptz;
CREATE INDEX IF NOT EXISTS chat_threads_dirty_idx ON chat_threads(workspace_id,wa_account_id,dirty_since,id)
 WHERE dirty_since IS NOT NULL AND NOT is_group AND customer_id IS NOT NULL;

ALTER TABLE crm_extraction_jobs
 ADD COLUMN IF NOT EXISTS run_id uuid,
 ADD COLUMN IF NOT EXISTS owner_member_id uuid,
 ADD COLUMN IF NOT EXISTS run_generation integer,
 ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'legacy',
 ADD COLUMN IF NOT EXISTS operation_id text,
 ADD COLUMN IF NOT EXISTS request_hash text,
 ADD COLUMN IF NOT EXISTS acl_epoch bigint,
 ADD COLUMN IF NOT EXISTS binding_epoch bigint,
 ADD COLUMN IF NOT EXISTS source_rev bigint,
 ADD COLUMN IF NOT EXISTS context_digest text,
 ADD COLUMN IF NOT EXISTS manifest jsonb,
 ADD COLUMN IF NOT EXISTS expires_at timestamptz,
 ADD COLUMN IF NOT EXISTS result_hash text,
 ADD COLUMN IF NOT EXISTS receipt jsonb,
 ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT '';
ALTER TABLE crm_extraction_watermarks
 ADD COLUMN IF NOT EXISTS checked_rev bigint NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS acl_epoch bigint NOT NULL DEFAULT 1;
ALTER TABLE crm_ai_suggestions ADD COLUMN IF NOT EXISTS source_job_id text;
DO $$
DECLARE old_check text;
BEGIN
 FOR old_check IN SELECT conname FROM pg_constraint
   WHERE conrelid='crm_extraction_jobs'::regclass AND contype='c'
   AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='crm_extraction_jobs'::regclass AND attname='status')]
   AND pg_get_constraintdef(oid) NOT LIKE '%reserved%'
 LOOP
   EXECUTE format('ALTER TABLE crm_extraction_jobs DROP CONSTRAINT %I',old_check);
 END LOOP;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='crm_extraction_jobs'::regclass AND conname='crm_jobs_status_check') THEN
   ALTER TABLE crm_extraction_jobs ADD CONSTRAINT crm_jobs_status_check
    CHECK(status IN ('reserved','prepared','running','completed','failed','skipped_up_to_date'));
 END IF;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='crm_extraction_jobs'::regclass AND conname='crm_jobs_origin_check') THEN
   ALTER TABLE crm_extraction_jobs ADD CONSTRAINT crm_jobs_origin_check
    CHECK(origin IN ('legacy','server_manual','desktop_manual','desktop_scheduled')),
    ADD CONSTRAINT crm_jobs_owner_check CHECK(origin IN ('legacy','server_manual') OR (run_id IS NOT NULL AND owner_member_id IS NOT NULL)),
    ADD CONSTRAINT crm_jobs_run_fk FOREIGN KEY(workspace_id,owner_member_id,run_id) REFERENCES bot_runs(workspace_id,owner_member_id,id);
 END IF;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='crm_ai_suggestions'::regclass AND conname='crm_suggestions_job_fk') THEN
   ALTER TABLE crm_ai_suggestions ADD CONSTRAINT crm_suggestions_job_fk
    FOREIGN KEY(workspace_id,source_job_id) REFERENCES crm_extraction_jobs(workspace_id,id);
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS crm_extraction_jobs_active_thread_idx ON crm_extraction_jobs(workspace_id,account_id,thread_id)
 WHERE status IN ('reserved','prepared','running');
CREATE UNIQUE INDEX IF NOT EXISTS crm_extraction_jobs_op_idx ON crm_extraction_jobs(workspace_id,actor_id,operation_id)
 WHERE operation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_extraction_jobs_run_idx ON crm_extraction_jobs(workspace_id,owner_member_id,run_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crm_extraction_jobs_expiry_idx ON crm_extraction_jobs(workspace_id,expires_at)
 WHERE status IN ('reserved','prepared','running');
CREATE UNIQUE INDEX IF NOT EXISTS crm_ai_suggestions_job_dedupe_idx ON crm_ai_suggestions(workspace_id,source_job_id,dedupe_key)
 WHERE source_job_id IS NOT NULL;

-- Quick customer creation also binds a thread, without going through linkCustomer.
CREATE OR REPLACE FUNCTION crm_thread_binding_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.binding_epoch := OLD.binding_epoch + 1;
 NEW.source_rev := OLD.source_rev + 1;
 NEW.dirty_since := CASE WHEN NEW.customer_id IS NOT NULL AND NOT NEW.is_group THEN COALESCE(OLD.dirty_since,now()) END;
 NEW.retry_at := NULL;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER crm_thread_binding_changed BEFORE UPDATE OF customer_id ON chat_threads
 FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id AND OLD.binding_epoch=NEW.binding_epoch)
 EXECUTE FUNCTION crm_thread_binding_changed();

ALTER TABLE bot_runs
 ADD COLUMN IF NOT EXISTS prefill_company_id text,
 ADD COLUMN IF NOT EXISTS prefill_customer_id text,
 ADD COLUMN IF NOT EXISTS prefill_reserved_quote_id text,
 ADD COLUMN IF NOT EXISTS prefill_applied_quote_id text,
 ADD COLUMN IF NOT EXISTS prefill_context_digest text,
 ADD COLUMN IF NOT EXISTS prefill_manifest jsonb,
 ADD COLUMN IF NOT EXISTS prefill_source_digest text,
 ADD COLUMN IF NOT EXISTS prefill_payload jsonb,
 ADD COLUMN IF NOT EXISTS prefill_expires_at timestamptz,
 ADD COLUMN IF NOT EXISTS prefill_applied_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS bot_runs_prefill_reserved_quote_idx ON bot_runs(workspace_id,prefill_reserved_quote_id)
 WHERE prefill_reserved_quote_id IS NOT NULL;

DO $$
DECLARE rel regclass; old_check text; kind_column smallint;
BEGIN
 FOREACH rel IN ARRAY ARRAY['bot_policies'::regclass,'bot_runs'::regclass] LOOP
   SELECT attnum INTO kind_column FROM pg_attribute WHERE attrelid=rel AND attname='kind';
   FOR old_check IN SELECT conname FROM pg_constraint WHERE conrelid=rel AND contype='c'
     AND conkey=ARRAY[kind_column] AND pg_get_constraintdef(oid) NOT LIKE '%order_prefill%'
   LOOP
     EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',rel,old_check);
   END LOOP;
   IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=rel AND contype='c' AND conkey=ARRAY[kind_column]) THEN
     EXECUTE format('ALTER TABLE %s ADD CHECK(kind IN (''crm_daily'',''order_prefill''))',rel);
   END IF;
 END LOOP;
END $$;

ALTER TABLE bot_policies
 ADD COLUMN IF NOT EXISTS workspace_seeded boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS bot_profiles (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 owner_member_id uuid NOT NULL REFERENCES members(id),
 name text NOT NULL,
 description text NOT NULL DEFAULT '',
 avatar text NOT NULL DEFAULT 'robot',
 preset_kind text NOT NULL DEFAULT 'custom' CHECK(preset_kind IN ('custom','crm')),
 agent text NOT NULL DEFAULT 'codex',
 model text NOT NULL DEFAULT '',
 reasoning_effort text NOT NULL DEFAULT 'medium' CHECK(reasoning_effort IN ('low','medium','high')),
 paused boolean NOT NULL DEFAULT false,
 soul text NOT NULL DEFAULT '',
 memory text NOT NULL DEFAULT '',
 enabled_mcps jsonb NOT NULL DEFAULT '[]',
 capabilities jsonb NOT NULL DEFAULT '{"crmSync":false,"orderPrefill":false}',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_profiles_owner_idx ON bot_profiles(workspace_id,owner_member_id,created_at);

CREATE TABLE IF NOT EXISTS bot_chats (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 owner_member_id uuid NOT NULL REFERENCES members(id),
 bot_id uuid NOT NULL REFERENCES bot_profiles(id) ON DELETE CASCADE,
 title text NOT NULL,
 is_home boolean NOT NULL DEFAULT false,
 codex_thread_id text,
 last_message_preview text NOT NULL DEFAULT '',
 last_message_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_chats_bot_idx ON bot_chats(workspace_id,owner_member_id,bot_id,is_home DESC,created_at);

CREATE TABLE IF NOT EXISTS bot_chat_messages (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 owner_member_id uuid NOT NULL REFERENCES members(id),
 bot_id uuid NOT NULL REFERENCES bot_profiles(id) ON DELETE CASCADE,
 chat_id uuid NOT NULL REFERENCES bot_chats(id) ON DELETE CASCADE,
 role text NOT NULL CHECK(role IN ('user','assistant','system')),
 content text NOT NULL,
 status text NOT NULL DEFAULT 'done' CHECK(status IN ('done','error','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_chat_messages_chat_idx ON bot_chat_messages(workspace_id,owner_member_id,chat_id,created_at);

CREATE TABLE IF NOT EXISTS bot_automations (
 id uuid PRIMARY KEY,
 workspace_id text NOT NULL,
 owner_member_id uuid NOT NULL REFERENCES members(id),
 bot_id uuid NOT NULL REFERENCES bot_profiles(id) ON DELETE CASCADE,
 name text NOT NULL,
 prompt text NOT NULL DEFAULT '',
 kind text NOT NULL DEFAULT 'custom_prompt' CHECK(kind IN ('crm_daily','custom_prompt')),
 schedule_kind text NOT NULL DEFAULT 'daily' CHECK(schedule_kind IN ('daily','manual')),
 local_time text NOT NULL DEFAULT '12:00',
 enabled boolean NOT NULL DEFAULT false,
 last_run_at timestamptz,
 last_status text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_automations_bot_idx ON bot_automations(workspace_id,owner_member_id,bot_id,created_at);

ALTER TABLE bot_profiles ADD COLUMN IF NOT EXISTS settings_json jsonb NOT NULL DEFAULT '{}';
ALTER TABLE bot_runs ADD COLUMN IF NOT EXISTS automation_id uuid,
 ADD COLUMN IF NOT EXISTS intake_stats jsonb, ADD COLUMN IF NOT EXISTS reported_state text;
ALTER TABLE bot_chat_messages ADD COLUMN IF NOT EXISTS meta_json jsonb NOT NULL DEFAULT '{}';
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bot_chat_messages'::regclass AND conname='bot_message_role_v4') THEN
  ALTER TABLE bot_chat_messages DROP CONSTRAINT IF EXISTS bot_chat_messages_role_check,
   ADD CONSTRAINT bot_message_role_v4 CHECK(role IN ('user','assistant','system','automation_result'));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bot_chat_messages'::regclass AND conname='bot_message_status_v4') THEN
  ALTER TABLE bot_chat_messages DROP CONSTRAINT IF EXISTS bot_chat_messages_status_check,
   ADD CONSTRAINT bot_message_status_v4 CHECK(status IN ('done','error','cancelled','running'));
 END IF;
END $$;

ALTER TABLE bot_profiles
 ADD COLUMN IF NOT EXISTS doc_revision bigint NOT NULL DEFAULT 1,
 ADD COLUMN IF NOT EXISTS profile_version bigint NOT NULL DEFAULT 1,
 ADD COLUMN IF NOT EXISTS core_grants jsonb NOT NULL DEFAULT '{}' CHECK(octet_length(core_grants::text)<=8192),
 ADD COLUMN IF NOT EXISTS scope_version bigint NOT NULL DEFAULT 1;
ALTER TABLE bot_automations
 ADD COLUMN IF NOT EXISTS interval_minutes smallint,
 ADD COLUMN IF NOT EXISTS config_version bigint NOT NULL DEFAULT 1,
 ADD COLUMN IF NOT EXISTS run_if_changed boolean NOT NULL DEFAULT true;
DO $$
DECLARE old_check text;
BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='bot_profiles'::regclass AND conname='bot_profiles_owned') THEN
  ALTER TABLE bot_profiles ADD CONSTRAINT bot_profiles_owned UNIQUE(workspace_id,owner_member_id,id);
 END IF;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='bot_automations'::regclass AND conname='bot_schedule_v2') THEN
  FOR old_check IN SELECT conname FROM pg_constraint WHERE conrelid='bot_automations'::regclass AND contype='c'
   AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='bot_automations'::regclass AND attname='schedule_kind')]
   AND pg_get_constraintdef(oid) LIKE '%daily%' AND pg_get_constraintdef(oid) LIKE '%manual%'
  LOOP
   EXECUTE format('ALTER TABLE bot_automations DROP CONSTRAINT %I',old_check);
  END LOOP;
  ALTER TABLE bot_automations ADD CONSTRAINT bot_schedule_v2 CHECK(
   (schedule_kind IN ('manual','daily') AND interval_minutes IS NULL) OR
   (schedule_kind='interval' AND kind='custom_prompt' AND interval_minutes IS NOT NULL AND interval_minutes BETWEEN 10 AND 1440));
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS bot_doc_history (
 workspace_id text NOT NULL, owner_member_id uuid NOT NULL, bot_id uuid NOT NULL,
 revision bigint NOT NULL, kind text NOT NULL CHECK(kind IN ('soul','memory')), body text NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT now(), reason text NOT NULL DEFAULT '', op_id uuid NOT NULL,
 request_hash text NOT NULL DEFAULT '', result_revision bigint NOT NULL DEFAULT 1,
 PRIMARY KEY(workspace_id,owner_member_id,bot_id,revision,kind),
 UNIQUE(workspace_id,owner_member_id,bot_id,op_id,kind),
 FOREIGN KEY(workspace_id,owner_member_id,bot_id) REFERENCES bot_profiles(workspace_id,owner_member_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bot_decisions (
 workspace_id text NOT NULL, owner_member_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('crm_propose','memory_tidy','orders_prefill_request','decision_propose')),
 op_id uuid NOT NULL, run_ref text NOT NULL DEFAULT '', semantic_key text NOT NULL DEFAULT '', request_hash text NOT NULL DEFAULT '',
 source_versions jsonb NOT NULL DEFAULT '{}' CHECK(octet_length(source_versions::text)<=4096),
 payload jsonb NOT NULL DEFAULT '{}', reason text NOT NULL DEFAULT '',
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','applied','rejected','superseded','expired','cancelled')),
 version bigint NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 decided_at timestamptz, decided_by uuid, receipt_ref text, resolution_op_id uuid,
 PRIMARY KEY(workspace_id,owner_member_id,id), UNIQUE(workspace_id,owner_member_id,op_id),
 UNIQUE(workspace_id,owner_member_id,resolution_op_id), UNIQUE(workspace_id,owner_member_id,bot_id,run_ref,semantic_key),
 FOREIGN KEY(workspace_id,owner_member_id,bot_id) REFERENCES bot_profiles(workspace_id,owner_member_id,id) ON DELETE CASCADE
);
DO $$
DECLARE old_check text;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='bot_decisions'::regclass AND conname='bot_decisions_payload_v2') THEN
  FOR old_check IN SELECT conname FROM pg_constraint WHERE conrelid='bot_decisions'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%octet_length(payload::text)%'
  LOOP
   EXECUTE format('ALTER TABLE bot_decisions DROP CONSTRAINT %I',old_check);
  END LOOP;
  ALTER TABLE bot_decisions ADD CONSTRAINT bot_decisions_payload_v2
   CHECK(octet_length(payload::text) <= CASE WHEN kind = 'memory_tidy' THEN 40960 ELSE 16384 END);
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS bot_decisions_pending ON bot_decisions(workspace_id,owner_member_id,created_at DESC,id) WHERE state='pending';
CREATE INDEX IF NOT EXISTS bot_decisions_expiring ON bot_decisions(expires_at,id) WHERE state='pending';

CREATE TABLE IF NOT EXISTS bot_task_state (
 workspace_id text NOT NULL, owner_member_id uuid NOT NULL, bot_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('look_around','tidy_up','custom_prompt')), source_id uuid NOT NULL,
 armed_version bigint, config_version bigint NOT NULL, next_due_at timestamptz, last_checked_at timestamptz,
 last_slot text, cursor jsonb NOT NULL DEFAULT '{}' CHECK(octet_length(cursor::text)<=4096), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(kind='custom_prompt' OR source_id=bot_id),
 PRIMARY KEY(workspace_id,owner_member_id,bot_id,kind,source_id),
 FOREIGN KEY(workspace_id,owner_member_id,bot_id) REFERENCES bot_profiles(workspace_id,owner_member_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bot_task_due ON bot_task_state(workspace_id,owner_member_id,next_due_at,bot_id,source_id) WHERE next_due_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS bot_task_runs (
 workspace_id text NOT NULL, owner_member_id uuid NOT NULL, bot_id uuid NOT NULL, id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('look_around','tidy_up','custom_prompt','reply_draft','silent_activate')), source_id uuid NOT NULL,
 slot_key text NOT NULL, trigger text NOT NULL CHECK(trigger IN ('scheduled','manual','event')),
 config_version bigint NOT NULL, policy_version integer NOT NULL, scope_version bigint NOT NULL, doc_revision bigint NOT NULL,
 state text NOT NULL CHECK(state IN ('waiting_device','leased','retry_wait','completed','skipped_no_change','needs_review','failed','cancelled','expired')),
 scheduled_at timestamptz NOT NULL, cutoff_at timestamptz, next_attempt_at timestamptz,
 generation bigint NOT NULL DEFAULT 0, device_id uuid, session_binding text, lease_hash text, lease_until timestamptz,
 attempts smallint NOT NULL DEFAULT 0, started_at timestamptz, input_digest text,
 receipt jsonb CHECK(octet_length(receipt::text)<=4096), finished_at timestamptz,
 PRIMARY KEY(workspace_id,owner_member_id,id), UNIQUE(workspace_id,owner_member_id,bot_id,kind,source_id,slot_key),
 FOREIGN KEY(workspace_id,owner_member_id,bot_id) REFERENCES bot_profiles(workspace_id,owner_member_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS bot_task_one_lease ON bot_task_runs(workspace_id,owner_member_id) WHERE state='leased';
CREATE INDEX IF NOT EXISTS bot_task_queue ON bot_task_runs(workspace_id,owner_member_id,next_attempt_at,scheduled_at,id) WHERE state IN ('waiting_device','retry_wait');
CREATE INDEX IF NOT EXISTS bot_task_lease ON bot_task_runs(lease_until) WHERE state='leased';
CREATE INDEX IF NOT EXISTS bot_task_finished ON bot_task_runs(finished_at) WHERE finished_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS bot_task_seen (
 workspace_id text NOT NULL, owner_member_id uuid NOT NULL, bot_id uuid NOT NULL, kind text NOT NULL, source_id uuid NOT NULL,
 entity_kind text NOT NULL, entity_id text NOT NULL, seen_version text NOT NULL, touched_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,owner_member_id,bot_id,kind,source_id,entity_kind,entity_id),
 FOREIGN KEY(workspace_id,owner_member_id,bot_id,kind,source_id) REFERENCES bot_task_state ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bot_seen_touched ON bot_task_seen(workspace_id,owner_member_id,touched_at);
CREATE TABLE IF NOT EXISTS bot_item_marks (
 workspace_id text NOT NULL, owner_member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 source_kind text NOT NULL, source_key text NOT NULL, source_version text NOT NULL, read_at timestamptz,
 notified_at timestamptz, resolution text, receipt_ref text, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,owner_member_id,source_kind,source_key,source_version)
);
CREATE INDEX IF NOT EXISTS bot_marks_updated ON bot_item_marks(updated_at);

ALTER TABLE wa_accounts
 ADD COLUMN IF NOT EXISTS takeover_mode text NOT NULL DEFAULT 'off' CHECK(takeover_mode IN ('off','draft_only','auto_guarded')),
 ADD COLUMN IF NOT EXISTS takeover_bot_id uuid,
 ADD COLUMN IF NOT EXISTS takeover_version bigint NOT NULL DEFAULT 1,
 ADD COLUMN IF NOT EXISTS takeover_policy jsonb NOT NULL DEFAULT '{}' CHECK(octet_length(takeover_policy::text)<=4096);
ALTER TABLE chat_reply_reminders
 ADD COLUMN IF NOT EXISTS draft_version bigint NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS draft_meta jsonb NOT NULL DEFAULT '{}' CHECK(octet_length(draft_meta::text)<=4096);
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='chat_reply_reminders'::regclass
   AND conname='chat_reply_reminders_status_check' AND pg_get_constraintdef(oid) NOT LIKE '%auto_sent%') THEN
   ALTER TABLE chat_reply_reminders DROP CONSTRAINT chat_reply_reminders_status_check,
     ADD CHECK (status IN ('pending','due','draft_ready','dismissed','cancelled','expired','auto_sent'));
 END IF;
 IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='bot_task_runs'::regclass
   AND conname='bot_task_runs_kind_check' AND pg_get_constraintdef(oid) NOT LIKE '%silent_activate%') THEN
   ALTER TABLE bot_task_runs DROP CONSTRAINT bot_task_runs_kind_check,
     ADD CHECK (kind IN ('look_around','tidy_up','custom_prompt','reply_draft','silent_activate'));
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS bot_silent_outbox (
 id uuid PRIMARY KEY, workspace_id text NOT NULL, owner_member_id uuid NOT NULL, bot_id uuid NOT NULL,
 account_id uuid NOT NULL, thread_id uuid NOT NULL, customer_id text NOT NULL, peer_jid text NOT NULL,
 peer_name text NOT NULL DEFAULT '', platform text NOT NULL, draft_text text NOT NULL,
 zh_reference text NOT NULL DEFAULT '', language text NOT NULL DEFAULT 'en', risk_flags jsonb NOT NULL DEFAULT '[]',
 status text NOT NULL DEFAULT 'draft_ready' CHECK(status IN ('draft_ready','auto_sent','cancelled','needs_review','failed')),
 scheduled_send_at timestamptz NOT NULL, activity_epoch bigint NOT NULL DEFAULT 0, version bigint NOT NULL DEFAULT 1,
 audit_meta jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,owner_member_id,bot_id) REFERENCES bot_profiles(workspace_id,owner_member_id,id) ON DELETE CASCADE,
 FOREIGN KEY(thread_id,account_id) REFERENCES chat_threads(id,wa_account_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS bot_silent_outbox_one_active_idx
 ON bot_silent_outbox(workspace_id,account_id,thread_id) WHERE status='draft_ready';
CREATE INDEX IF NOT EXISTS bot_silent_outbox_due_idx
 ON bot_silent_outbox(workspace_id,owner_member_id,scheduled_send_at) WHERE status='draft_ready';
CREATE INDEX IF NOT EXISTS chat_reply_account_due ON chat_reply_reminders(workspace_id,wa_account_id,due_at,id)
 WHERE status IN ('pending','due','draft_ready');
CREATE INDEX IF NOT EXISTS bot_messages_tidy ON bot_chat_messages(workspace_id,owner_member_id,bot_id,created_at,id)
 WHERE role IN ('user','assistant') AND status='done';

ALTER TABLE members ADD COLUMN IF NOT EXISTS disabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS bot_tool_receipts (
 workspace_id text NOT NULL,
 owner_member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 tool text NOT NULL,
 op_id text NOT NULL,
 request_hash text NOT NULL,
 result_json jsonb NOT NULL,
 receipt_json jsonb NOT NULL DEFAULT '{}',
 mutated_scopes jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id, owner_member_id, tool, op_id)
);
CREATE INDEX IF NOT EXISTS bot_tool_receipts_created_idx ON bot_tool_receipts(created_at);

-- M1: Unified CRM filing idempotency receipts & explicit scope isolation columns on bot_runs.
ALTER TABLE bot_runs
 ADD COLUMN IF NOT EXISTS scope_mode text,
 ADD COLUMN IF NOT EXISTS target_thread_ids jsonb,
 ADD COLUMN IF NOT EXISTS target_account_ids jsonb,
 ADD COLUMN IF NOT EXISTS skipped_thread_ids jsonb NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS crm_filing_receipts (
 workspace_id text NOT NULL,
 receipt_kind text NOT NULL CHECK(receipt_kind IN ('op','batch')),
 scope_key text NOT NULL,
 request_hash text NOT NULL,
 thread_id uuid,
 customer_id text,
 result_json jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id, receipt_kind, scope_key)
);
CREATE INDEX IF NOT EXISTS crm_filing_receipts_thread_idx
 ON crm_filing_receipts(workspace_id, thread_id, created_at DESC) WHERE thread_id IS NOT NULL;

-- M2: Object-scoped shared Bot chats for global right sidebar and chat fused panel.
ALTER TABLE bot_chats
 ADD COLUMN IF NOT EXISTS context_scope_key text;
CREATE UNIQUE INDEX IF NOT EXISTS bot_chats_context_scope_idx
 ON bot_chats(workspace_id, owner_member_id, bot_id, context_scope_key)
 WHERE context_scope_key IS NOT NULL;

-- M4: member-private research, acquisition and evidence. No CRM writes.
CREATE TABLE IF NOT EXISTS prospect_research_reports (
 workspace_id text NOT NULL, member_id uuid NOT NULL, id uuid NOT NULL,
 product_name text NOT NULL, region text NOT NULL, customer_profile text NOT NULL, keywords jsonb NOT NULL,
 hs_candidates_json jsonb NOT NULL, selected_hs_code text, hs_version integer NOT NULL,
 hs_history jsonb NOT NULL, stale boolean NOT NULL DEFAULT false, stale_reason text,
 sources_json jsonb NOT NULL, summary text NOT NULL, status text NOT NULL CHECK(status IN ('needs_review','ready')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,member_id,id)
);
CREATE INDEX IF NOT EXISTS prospect_reports_recent ON prospect_research_reports(workspace_id,member_id,created_at DESC);

CREATE TABLE IF NOT EXISTS prospect_batches (
 workspace_id text NOT NULL, member_id uuid NOT NULL, id uuid NOT NULL,
 query text NOT NULL, source_mode text NOT NULL CHECK(source_mode IN ('public_web','controlled_maps','optional_api')),
 effective_source text NOT NULL CHECK(effective_source IN ('public_web','controlled_maps','optional_api')),
 fallback_reason text, maps_url text, raw_hit_count integer NOT NULL DEFAULT 0, counts jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,member_id,id),
 CHECK(raw_hit_count = (counts->>'new_company')::int + (counts->>'known_new_evidence')::int +
   (counts->>'unchanged')::int + (counts->>'duplicate')::int + (counts->>'excluded')::int +
   (counts->>'pending_review')::int + (counts->>'error')::int)
);
CREATE INDEX IF NOT EXISTS prospect_batches_recent ON prospect_batches(workspace_id,member_id,created_at DESC);

CREATE TABLE IF NOT EXISTS prospect_leads (
 workspace_id text NOT NULL, member_id uuid NOT NULL, id uuid NOT NULL, source_batch_id uuid NOT NULL,
 company_name text NOT NULL, domain text, email text, country text, identity_keys text[] NOT NULL,
 crm_customer_id text, status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','withdrawn')),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,member_id,id),
 FOREIGN KEY(workspace_id,member_id,source_batch_id) REFERENCES prospect_batches(workspace_id,member_id,id)
);
CREATE INDEX IF NOT EXISTS prospect_leads_identity ON prospect_leads USING gin(identity_keys) WHERE status='active';

CREATE TABLE IF NOT EXISTS prospect_batch_hits (
 workspace_id text NOT NULL, member_id uuid NOT NULL, id uuid NOT NULL, batch_id uuid NOT NULL, ordinal integer NOT NULL,
 bucket text NOT NULL CHECK(bucket IN ('new_company','known_new_evidence','unchanged','duplicate','excluded','pending_review','error')),
 candidate jsonb NOT NULL, raw_source_url text NOT NULL, exclusion_reason text, hard_excluded boolean NOT NULL DEFAULT false,
 lead_id uuid, crm_customer_id text, duplicate_of uuid, restored_from_excluded boolean NOT NULL DEFAULT false,
 audit jsonb NOT NULL DEFAULT '[]', maps_url text, maps_reviews jsonb NOT NULL DEFAULT '[]',
 PRIMARY KEY(workspace_id,member_id,id), UNIQUE(workspace_id,member_id,batch_id,ordinal),
 FOREIGN KEY(workspace_id,member_id,batch_id) REFERENCES prospect_batches(workspace_id,member_id,id),
 FOREIGN KEY(workspace_id,member_id,lead_id) REFERENCES prospect_leads(workspace_id,member_id,id)
);
CREATE INDEX IF NOT EXISTS prospect_hits_lead ON prospect_batch_hits(workspace_id,member_id,lead_id);

CREATE TABLE IF NOT EXISTS prospect_evidences (
 workspace_id text NOT NULL, member_id uuid NOT NULL, id uuid NOT NULL, lead_id uuid NOT NULL, hit_id uuid NOT NULL,
 url text NOT NULL, excerpt text NOT NULL, line_ref text NOT NULL,
 source_type text NOT NULL CHECK(source_type IN ('public_web','controlled_maps','optional_api')),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,member_id,id),
 FOREIGN KEY(workspace_id,member_id,lead_id) REFERENCES prospect_leads(workspace_id,member_id,id),
 FOREIGN KEY(workspace_id,member_id,hit_id) REFERENCES prospect_batch_hits(workspace_id,member_id,id)
);
CREATE INDEX IF NOT EXISTS prospect_evidence_lead ON prospect_evidences(workspace_id,member_id,lead_id,status);

CREATE TABLE IF NOT EXISTS prospect_dnc_registry (
 workspace_id text NOT NULL, identity_key text NOT NULL, reason text NOT NULL DEFAULT '永久禁联',
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,identity_key)
);

-- M3: Owner-approved, sequential specialist jobs and short-lived confirmation snapshots.
CREATE TABLE IF NOT EXISTS bot_orchestration_plans (
 id uuid PRIMARY KEY, workspace_id text NOT NULL, member_id uuid NOT NULL, chat_id uuid NOT NULL,
 context_scope_key text, manager_bot_id uuid NOT NULL, decision_id uuid NOT NULL,
 status text NOT NULL CHECK(status IN ('draft','awaiting_approval','approved','running','partial_failed','completed','rejected','cancelled')),
 goal text NOT NULL, budget_limit integer NOT NULL CHECK(budget_limit BETWEEN 1 AND 32),
 max_depth integer NOT NULL CHECK(max_depth=1), approved_by uuid, approved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,member_id,decision_id),
 FOREIGN KEY(workspace_id,member_id,decision_id) REFERENCES bot_decisions(workspace_id,owner_member_id,id) ON DELETE CASCADE,
 CHECK(approved_by IS NULL OR approved_by=member_id)
);
CREATE INDEX IF NOT EXISTS bot_plans_by_chat ON bot_orchestration_plans(workspace_id,member_id,chat_id,created_at DESC);

CREATE TABLE IF NOT EXISTS bot_orchestration_steps (
 plan_id uuid NOT NULL REFERENCES bot_orchestration_plans(id) ON DELETE CASCADE,
 step_index integer NOT NULL CHECK(step_index>=0), specialist_bot_id uuid NOT NULL,
 target_module text NOT NULL, action_kind text NOT NULL CHECK(action_kind IN ('inspect','preview')),
 effective_grants_json jsonb NOT NULL DEFAULT '{}', input_json jsonb NOT NULL, output_json jsonb,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','succeeded','failed','skipped')),
 error_message text, attempt_count integer NOT NULL DEFAULT 0, started_at timestamptz, finished_at timestamptz,
 PRIMARY KEY(plan_id,step_index)
);
CREATE INDEX IF NOT EXISTS bot_steps_by_object ON bot_orchestration_steps(target_module,(input_json->>'objectId'),plan_id);

CREATE TABLE IF NOT EXISTS bot_quick_previews (
 id uuid PRIMARY KEY, workspace_id text NOT NULL, owner_member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 request_json jsonb NOT NULL, snapshot_hash text NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes'
);
CREATE INDEX IF NOT EXISTS bot_previews_by_owner ON bot_quick_previews(workspace_id,owner_member_id,expires_at);
CREATE INDEX IF NOT EXISTS bot_quick_receipts_by_version
 ON bot_tool_receipts(workspace_id,owner_member_id,(result_json->>'targetVersion')) WHERE tool='bot_quick_apply';

CREATE TABLE IF NOT EXISTS bot_permission_audit (
 workspace_id text NOT NULL, member_id uuid NOT NULL, operation text NOT NULL,
 plan_id uuid, step_index integer, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);

-- M5: existing acquisition hits are leads to check, never verified claims.
ALTER TABLE prospect_leads
 ADD COLUMN IF NOT EXISTS dimensions_json jsonb NOT NULL DEFAULT
  '{"company_identity":"pending","product_fit":"not_found","direct_import_signal":"not_found","contact_channel":"not_found"}',
 ADD COLUMN IF NOT EXISTS linked_crm_customer_id text,
 ADD COLUMN IF NOT EXISTS converted_at timestamptz,
 ADD COLUMN IF NOT EXISTS outreach_eligible boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS outreach_ineligible_reason text,
 ADD COLUMN IF NOT EXISTS dossier_updated_at timestamptz;
CREATE INDEX IF NOT EXISTS prospect_queue ON prospect_leads(workspace_id,member_id,created_at DESC) WHERE status='active';

ALTER TABLE prospect_evidences
 ALTER COLUMN hit_id DROP NOT NULL,
 ADD COLUMN IF NOT EXISTS dimension_key text NOT NULL DEFAULT 'company_identity'
   CHECK(dimension_key IN ('company_identity','product_fit','direct_import_signal','contact_channel')),
 ADD COLUMN IF NOT EXISTS source_kind text CHECK(source_kind IN
   ('public_web','maps','macro_trade_stats','company_registry','trade_record','optional_api')),
 ADD COLUMN IF NOT EXISTS verdict text NOT NULL DEFAULT 'pending' CHECK(verdict IN ('supports','contradicts','pending')),
 ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
 ADD COLUMN IF NOT EXISTS revoked_reason text,
 ADD COLUMN IF NOT EXISTS restored_at timestamptz,
 ADD COLUMN IF NOT EXISTS history jsonb NOT NULL DEFAULT '[]';
UPDATE prospect_evidences SET source_kind=CASE WHEN source_type='controlled_maps' THEN 'maps' ELSE source_type END
 WHERE source_kind IS NULL;

CREATE TABLE IF NOT EXISTS prospect_crm_conversions (
 workspace_id text NOT NULL, member_id uuid NOT NULL, lead_id uuid NOT NULL, crm_customer_id text NOT NULL,
 op_id text NOT NULL, mode text NOT NULL CHECK(mode IN ('create_new','link_existing')),
 decisions_json jsonb NOT NULL, applied_fields_json jsonb NOT NULL, request_hash text NOT NULL,
 workspace_revision bigint NOT NULL, dnc boolean NOT NULL, created_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,member_id,op_id), UNIQUE(workspace_id,member_id,lead_id),
 FOREIGN KEY(workspace_id,member_id,lead_id) REFERENCES prospect_leads(workspace_id,member_id,id),
 FOREIGN KEY(workspace_id,crm_customer_id) REFERENCES crm_profiles(workspace_id,customer_id)
);

-- M6: first-touch drafts, manual contact receipts and workday reminders.
ALTER TABLE crm_profiles
 ADD COLUMN IF NOT EXISTS do_not_contact boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS dnc_reason text,
 ADD COLUMN IF NOT EXISTS dnc_at timestamptz CHECK (dnc_at IS NULL OR do_not_contact);

CREATE TABLE IF NOT EXISTS prospect_outreach_drafts (
 workspace_id text NOT NULL, member_id uuid NOT NULL, id uuid NOT NULL, lead_id uuid NOT NULL,
 model_subject text NOT NULL, model_body text NOT NULL, edited_subject text NOT NULL, edited_body text NOT NULL,
 sender_company_id text NOT NULL, recipient_name text NOT NULL, recipient_email text NOT NULL, recipient_keys text[] NOT NULL,
 status text NOT NULL CHECK(status IN ('internal_draft','ready_for_manual_send','manually_sent','invalidated')),
 invalidated_reason text, gates_snapshot_json jsonb NOT NULL, version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,member_id,id), UNIQUE(workspace_id,member_id,lead_id),
 FOREIGN KEY(workspace_id,member_id,lead_id) REFERENCES prospect_leads(workspace_id,member_id,id)
);

CREATE TABLE IF NOT EXISTS prospect_contact_logs (
 workspace_id text NOT NULL, member_id uuid NOT NULL, id uuid NOT NULL, lead_id uuid NOT NULL, draft_id uuid,
 event_kind text NOT NULL CHECK(event_kind IN ('manual_first_touch','replied','bounced','out_of_office','unsubscribed','refused')),
 op_id text NOT NULL, request_hash text NOT NULL, contact_email text NOT NULL, note text NOT NULL,
 occurred_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,member_id,id), UNIQUE(workspace_id,member_id,op_id),
 FOREIGN KEY(workspace_id,member_id,lead_id) REFERENCES prospect_leads(workspace_id,member_id,id),
 FOREIGN KEY(workspace_id,member_id,draft_id) REFERENCES prospect_outreach_drafts(workspace_id,member_id,id)
);
CREATE INDEX IF NOT EXISTS prospect_contacts_lead ON prospect_contact_logs(workspace_id,member_id,lead_id);
CREATE INDEX IF NOT EXISTS prospect_contacts_email ON prospect_contact_logs(workspace_id,contact_email) WHERE contact_email<>'';

CREATE TABLE IF NOT EXISTS prospect_followups (
 workspace_id text NOT NULL, member_id uuid NOT NULL, id uuid NOT NULL, lead_id uuid NOT NULL, draft_id uuid NOT NULL,
 contact_log_id uuid NOT NULL, step_kind text NOT NULL CHECK(step_kind IN ('day_3','day_7')), due_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','completed','cancelled','blocked_dnc')),
 cancel_reason text, resolved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,member_id,id), UNIQUE(workspace_id,member_id,lead_id,step_kind),
 FOREIGN KEY(workspace_id,member_id,lead_id) REFERENCES prospect_leads(workspace_id,member_id,id),
 FOREIGN KEY(workspace_id,member_id,draft_id) REFERENCES prospect_outreach_drafts(workspace_id,member_id,id),
 FOREIGN KEY(workspace_id,member_id,contact_log_id) REFERENCES prospect_contact_logs(workspace_id,member_id,id)
);
CREATE INDEX IF NOT EXISTS prospect_followups_due ON prospect_followups(workspace_id,member_id,due_at);

-- PAUL-7: workflow provenance and provider receipts.
ALTER TABLE prospect_research_reports ADD COLUMN IF NOT EXISTS region_metrics_json jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE prospect_outreach_drafts
 ADD COLUMN IF NOT EXISTS sender_email text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS mail_channel text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS provider_message_id text,
 ADD COLUMN IF NOT EXISTS provider_thread_id text,
 ADD COLUMN IF NOT EXISTS sent_at timestamptz,
 ADD COLUMN IF NOT EXISTS send_op_id text,
 ADD COLUMN IF NOT EXISTS send_payload_hash text,
 ADD COLUMN IF NOT EXISTS send_claimed_at timestamptz,
 ADD COLUMN IF NOT EXISTS send_rejected boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS send_error text;
ALTER TABLE prospect_contact_logs
 ADD COLUMN IF NOT EXISTS provider_message_id text,
 ADD COLUMN IF NOT EXISTS provider_thread_id text,
 ADD COLUMN IF NOT EXISTS mail_channel text NOT NULL DEFAULT '';

DO $$
DECLARE
 old_check record;
BEGIN
 FOR old_check IN
  SELECT c.conrelid::regclass AS relation,c.conname
  FROM pg_constraint c
  WHERE c.contype='c' AND (c.conrelid,c.conname) IN (
   ('prospect_batches'::regclass,'prospect_batches_source_mode_check'),
   ('prospect_batches'::regclass,'prospect_batches_effective_source_check'),
   ('prospect_evidences'::regclass,'prospect_evidences_source_type_check'),
   ('prospect_outreach_drafts'::regclass,'prospect_outreach_drafts_status_check'),
   ('prospect_contact_logs'::regclass,'prospect_contact_logs_event_kind_check'))
 LOOP
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',old_check.relation,old_check.conname);
 END LOOP;
 ALTER TABLE prospect_batches
  ADD CONSTRAINT prospect_batches_source_mode_check CHECK(source_mode IN
   ('public_web','controlled_maps','optional_api','agent_web','google_maps','customs_public','manual_import')),
  ADD CONSTRAINT prospect_batches_effective_source_check CHECK(effective_source IN
   ('public_web','controlled_maps','optional_api','agent_web','google_maps','customs_public','manual_import'));
 ALTER TABLE prospect_evidences ADD CONSTRAINT prospect_evidences_source_type_check CHECK(source_type IN
  ('public_web','controlled_maps','optional_api','agent_web','google_maps','customs_public','manual_import'));
 ALTER TABLE prospect_outreach_drafts ADD CONSTRAINT prospect_outreach_drafts_status_check CHECK(status IN
  ('internal_draft','ready_for_manual_send','ready_to_send','sending','sent','send_failed','manually_sent','invalidated'));
 ALTER TABLE prospect_contact_logs ADD CONSTRAINT prospect_contact_logs_event_kind_check CHECK(event_kind IN
  ('manual_first_touch','auto_sent','replied','bounced','out_of_office','unsubscribed','refused'));
END $$;

-- PAUL-12: rich contact fields, enrichment status, lead notes/ignore, and search provider provenance.
ALTER TABLE prospect_leads
 ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS whatsapp text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS contact_person text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS social_links_json jsonb NOT NULL DEFAULT '{}'::jsonb,
 ADD COLUMN IF NOT EXISTS source_url text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS enrichment_status text NOT NULL DEFAULT 'pending'
  CHECK(enrichment_status IN ('pending','enriched','partial','failed')),
 ADD COLUMN IF NOT EXISTS summary text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS ignored boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '';

ALTER TABLE prospect_batches
 ADD COLUMN IF NOT EXISTS search_provider text,
 ADD COLUMN IF NOT EXISTS search_degraded boolean NOT NULL DEFAULT false;

-- Customer itinerary planning, scheduling and offline meeting minutes bound to customers.
CREATE TABLE IF NOT EXISTS customer_itineraries (
 id uuid NOT NULL,
 workspace_id text NOT NULL,
 customer_id text,
 title text NOT NULL,
 visit_type text NOT NULL CHECK(visit_type IN ('visit','exhibition','dinner','factory_tour','follow_up','other')),
 status text NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','confirmed','completed','cancelled')),
 start_at timestamptz NOT NULL,
 end_at timestamptz NOT NULL,
 location text NOT NULL DEFAULT '',
 owner_name text NOT NULL DEFAULT '',
 attendees jsonb NOT NULL DEFAULT '[]',
 objective text NOT NULL DEFAULT '',
 travel_notes text NOT NULL DEFAULT '',
 created_by text NOT NULL,
 created_by_name text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id, id),
 CHECK(end_at > start_at)
);
CREATE INDEX IF NOT EXISTS customer_itineraries_time_idx
 ON customer_itineraries(workspace_id, start_at, end_at);
CREATE INDEX IF NOT EXISTS customer_itineraries_customer_idx
 ON customer_itineraries(workspace_id, customer_id, start_at DESC)
 WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_itineraries_owner_time_idx
 ON customer_itineraries(workspace_id, owner_name, start_at, end_at)
 WHERE status <> 'cancelled';

CREATE TABLE IF NOT EXISTS meeting_minutes (
 id uuid NOT NULL,
 workspace_id text NOT NULL,
 customer_id text NOT NULL,
 itinerary_id uuid,
 title text NOT NULL,
 met_at timestamptz NOT NULL,
 location text NOT NULL DEFAULT '',
 attendees jsonb NOT NULL DEFAULT '[]',
 summary text NOT NULL DEFAULT '',
 customer_needs text NOT NULL DEFAULT '',
 commercial_signals text NOT NULL DEFAULT '',
 action_items jsonb NOT NULL DEFAULT '[]',
 next_follow_up_at text,
 synced_crm_event_id text,
 created_by text NOT NULL,
 created_by_name text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id, id),
 FOREIGN KEY(workspace_id, itinerary_id) REFERENCES customer_itineraries(workspace_id, id) ON DELETE SET NULL (itinerary_id)
);
CREATE INDEX IF NOT EXISTS meeting_minutes_customer_idx
 ON meeting_minutes(workspace_id, customer_id, met_at DESC);
CREATE INDEX IF NOT EXISTS meeting_minutes_itinerary_idx
 ON meeting_minutes(workspace_id, itinerary_id, met_at DESC)
 WHERE itinerary_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS meeting_minutes_met_at_idx
 ON meeting_minutes(workspace_id, met_at DESC);

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE INDEX IF NOT EXISTS kb_entries_search_trgm_idx ON kb_entries USING gin (
 (coalesce(data->>'topic','') || ' ' || coalesce(data->>'title','') || ' ' ||
  coalesce(data->>'searchAliases','') || ' ' || coalesce(data->>'content','')) public.gin_trgm_ops
);
CREATE INDEX IF NOT EXISTS kb_entries_search_fts_idx ON kb_entries USING gin (
 to_tsvector('simple', coalesce(data->>'topic','') || ' ' || coalesce(data->>'title','') || ' ' ||
  coalesce(data->>'searchAliases','') || ' ' || coalesce(data->>'content',''))
);
CREATE INDEX IF NOT EXISTS kb_quote_rows_search_trgm_idx ON kb_quote_rows USING gin (
 (coalesce(data->>'brand','') || ' ' || coalesce(data->>'model','') || ' ' ||
  coalesce(data->>'spec','') || ' ' || coalesce(data->>'category','') || ' ' ||
  coalesce(data->>'restrictions','') || ' ' || coalesce(data->>'searchAliases','')) public.gin_trgm_ops
);
CREATE INDEX IF NOT EXISTS kb_quote_rows_search_fts_idx ON kb_quote_rows USING gin (
 to_tsvector('simple', coalesce(data->>'brand','') || ' ' || coalesce(data->>'model','') || ' ' ||
  coalesce(data->>'spec','') || ' ' || coalesce(data->>'category','') || ' ' ||
  coalesce(data->>'restrictions','') || ' ' || coalesce(data->>'searchAliases',''))
);

ALTER TABLE wa_accounts ADD COLUMN IF NOT EXISTS company_id text;
CREATE INDEX IF NOT EXISTS wa_accounts_company_idx ON wa_accounts(workspace_id,company_id) WHERE company_id IS NOT NULL;
ALTER TABLE bot_silent_outbox ADD COLUMN IF NOT EXISTS attachment_asset_ids jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE kb_assets ADD COLUMN IF NOT EXISTS asset_hash text;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='kb_assets'::regclass AND conname='kb_assets_asset_fk') THEN
  ALTER TABLE kb_assets ADD CONSTRAINT kb_assets_asset_fk FOREIGN KEY(workspace_id,asset_hash)
   REFERENCES assets(workspace_id,hash) ON DELETE SET NULL (asset_hash);
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS kb_assets_hash_idx ON kb_assets(workspace_id,asset_hash) WHERE asset_hash IS NOT NULL;

ALTER TABLE crm_opportunities
 ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS stage_entered_at timestamptz;
CREATE INDEX IF NOT EXISTS crm_events_stage_change_idx ON crm_events(workspace_id,opportunity_id)
 WHERE kind='stage_change';
UPDATE crm_opportunities o SET stage_entered_at=coalesce(
 (SELECT max(coalesce(e.occurred_at,e.recorded_at)) FROM crm_events e
  WHERE e.workspace_id=o.workspace_id AND e.opportunity_id=o.id AND e.kind='stage_change'),
 o.updated_at,o.created_at)
 WHERE o.stage_entered_at IS NULL;
ALTER TABLE crm_opportunities ALTER COLUMN stage_entered_at SET DEFAULT now();

ALTER TABLE crm_profiles ADD COLUMN IF NOT EXISTS cycle_days integer;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='crm_profiles'::regclass AND conname='crm_profiles_cycle_days_check') THEN
  ALTER TABLE crm_profiles ADD CONSTRAINT crm_profiles_cycle_days_check CHECK (cycle_days IS NULL OR cycle_days > 0);
 END IF;
END $$;
