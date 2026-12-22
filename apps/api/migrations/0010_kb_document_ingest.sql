-- 0010_kb_document_ingest: parsed text staging for M3-02/M3-03 pipeline and active kb_ingest uniqueness.
CREATE TABLE kb_document_staging (
  document_id uuid PRIMARY KEY REFERENCES kb_documents(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kb_id uuid NOT NULL,
  generation integer NOT NULL CHECK (generation >= 1),
  extracted_text text NOT NULL,
  char_count integer NOT NULL CHECK (char_count >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  parser varchar(40) NOT NULL,
  parser_version varchar(40) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kb_document_staging_kb_owner_fk FOREIGN KEY (kb_id, user_id)
    REFERENCES knowledge_bases (id, user_id) ON DELETE CASCADE
);
CREATE INDEX kb_document_staging_user_kb_idx ON kb_document_staging (user_id, kb_id);

CREATE UNIQUE INDEX async_jobs_active_kb_ingest_doc_uidx
  ON async_jobs (user_id, (payload->>'document_id'))
  WHERE type = 'kb_ingest'
    AND status IN ('queued', 'running')
    AND payload ? 'document_id';

ALTER TABLE kb_document_staging ENABLE ROW LEVEL SECURITY;
CREATE POLICY kb_document_staging_owner ON kb_document_staging FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE kb_document_staging FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE kb_document_staging TO agentstudio_app;
  END IF;
END
$$;