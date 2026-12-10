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
