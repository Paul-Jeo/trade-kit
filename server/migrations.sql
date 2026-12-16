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
