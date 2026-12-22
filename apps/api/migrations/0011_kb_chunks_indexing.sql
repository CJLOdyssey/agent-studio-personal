CREATE TABLE kb_chunks (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kb_id uuid NOT NULL,
  document_id uuid NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  generation integer NOT NULL CHECK (generation >= 1),
  seq integer NOT NULL CHECK (seq >= 1),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 16000),
  token_count integer NOT NULL CHECK (token_count >= 1),
  enabled boolean NOT NULL DEFAULT true,
  embedding_model_id uuid NOT NULL REFERENCES models(id) ON DELETE RESTRICT,
  embedding_dim integer NOT NULL CHECK (embedding_dim BETWEEN 1 AND 16384),
  embedding vector NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  search_tsv tsvector NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kb_chunks_doc_gen_seq_key UNIQUE (document_id, generation, seq) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT kb_chunks_kb_owner_fk FOREIGN KEY (kb_id, user_id)
    REFERENCES knowledge_bases (id, user_id) ON DELETE CASCADE,
  CONSTRAINT kb_chunks_embedding_vector_dim_check CHECK (vector_dims(embedding) = embedding_dim)
);

CREATE INDEX kb_chunks_kb_doc_enabled_idx ON kb_chunks (kb_id, document_id, enabled);
CREATE INDEX kb_chunks_user_kb_model_dim_idx
  ON kb_chunks (user_id, kb_id, embedding_model_id, embedding_dim);
CREATE INDEX kb_chunks_search_tsv_gin_idx ON kb_chunks USING gin (search_tsv);

ALTER TABLE kb_chunks ENABLE ROW LEVEL SECURITY;
CREATE POLICY kb_chunks_owner_policy ON kb_chunks
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON kb_chunks TO agentstudio_app;

CREATE TABLE kb_test_history (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kb_id uuid NOT NULL,
  query varchar(512) NOT NULL CHECK (char_length(btrim(query)) > 0),
  config_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config_snapshot) = 'object'),
  results jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(results) = 'array'),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kb_test_history_kb_owner_fk FOREIGN KEY (kb_id, user_id)
    REFERENCES knowledge_bases (id, user_id) ON DELETE CASCADE
);

CREATE INDEX kb_test_history_kb_created_idx
  ON kb_test_history (kb_id, created_at DESC, id DESC);

ALTER TABLE kb_test_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY kb_test_history_owner_policy ON kb_test_history
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON kb_test_history TO agentstudio_app;

CREATE UNIQUE INDEX async_jobs_active_kb_reindex_kb_uidx
  ON async_jobs (user_id, (payload->>'kb_id'))
  WHERE type = 'kb_reindex' AND status IN ('queued', 'running') AND payload ? 'kb_id';