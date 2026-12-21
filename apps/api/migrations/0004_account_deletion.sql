-- 0004_account_deletion: async job foundation and account deletion queue (M1-07).
CREATE TYPE job_status AS ENUM ('queued', 'running', 'succeeded', 'failed', 'canceled');
CREATE TYPE async_job_type AS ENUM (
  'kb_ingest',
  'kb_reindex',
  'kb_export',
  'kb_import',
  'backup_import',
  'user_export',
  'usage_export',
  'audit_export',
  'data_clear',
  'account_delete'
);

CREATE TABLE async_jobs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type async_job_type NOT NULL,
  status job_status NOT NULL DEFAULT 'queued',
  progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb,
  error_code varchar(40),
  error_message varchar(300),
  attempt smallint NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  max_attempts smallint NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  run_after timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX async_jobs_status_run_after_idx ON async_jobs (status, run_after);
CREATE INDEX async_jobs_user_type_created_idx ON async_jobs (user_id, type, created_at DESC);
CREATE UNIQUE INDEX async_jobs_account_delete_active_uidx
  ON async_jobs (user_id)
  WHERE type = 'account_delete' AND status IN ('queued', 'running');

ALTER TABLE async_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY async_jobs_owner ON async_jobs FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE async_jobs FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE async_jobs TO agentstudio_app;
  END IF;
END
$$;