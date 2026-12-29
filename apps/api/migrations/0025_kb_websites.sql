-- 0025: 知识库网站抓取同步（站点配置、去重与增量同步状态）。
ALTER TYPE document_source_type ADD VALUE IF NOT EXISTS 'website';

CREATE TABLE kb_websites (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kb_id uuid NOT NULL,
  url varchar(2048) NOT NULL,
  normalized_url varchar(2048) NOT NULL,
  selector varchar(200) NULL,
  document_id uuid NULL REFERENCES kb_documents(id) ON DELETE SET NULL,
  content_hash varchar(64) NULL,
  last_status varchar(16) NULL CHECK (last_status IS NULL OR last_status IN ('synced', 'unchanged', 'empty', 'failed')),
  last_error_code varchar(40) NULL,
  last_error_message varchar(300) NULL,
  last_attempt_at timestamptz NULL,
  last_synced_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kb_websites_kb_owner_fk FOREIGN KEY (kb_id, user_id)
    REFERENCES knowledge_bases (id, user_id) ON DELETE CASCADE,
  CONSTRAINT kb_websites_id_user_key UNIQUE (id, user_id),
  CONSTRAINT kb_websites_kb_url_key UNIQUE (kb_id, normalized_url)
);
CREATE INDEX kb_websites_kb_updated_idx ON kb_websites (kb_id, user_id, updated_at DESC, id DESC);

ALTER TABLE kb_websites ENABLE ROW LEVEL SECURITY;
CREATE POLICY kb_websites_owner ON kb_websites FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE kb_websites FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON kb_websites TO agentstudio_app;
  END IF;
END
$$;
