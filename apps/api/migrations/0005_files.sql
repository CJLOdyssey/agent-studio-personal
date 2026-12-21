-- 0005_files: object storage metadata for exports, backups and later uploads (M1-08).
CREATE TYPE file_purpose AS ENUM (
  'kb_document',
  'project_file',
  'chat_attachment',
  'export',
  'backup'
);
CREATE TYPE file_status AS ENUM ('uploading', 'ready', 'deleted', 'expired');

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose file_purpose NOT NULL,
  object_key varchar(512) NOT NULL UNIQUE,
  original_name varchar(255) NOT NULL,
  ext varchar(16) NOT NULL DEFAULT '',
  mime varchar(100) NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 char(64) NOT NULL,
  status file_status NOT NULL DEFAULT 'uploading',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX files_user_purpose_created_idx ON files (user_id, purpose, created_at DESC);
CREATE INDEX files_user_sha256_idx ON files (user_id, sha256, purpose, size_bytes);
CREATE INDEX files_status_expires_idx ON files (status, expires_at);

ALTER TABLE files ENABLE ROW LEVEL SECURITY;
CREATE POLICY files_owner ON files FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE files FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE files TO agentstudio_app;
  END IF;
END
$$;