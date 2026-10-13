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
