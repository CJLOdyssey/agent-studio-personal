-- 0009_knowledge_base_files: knowledge base folders, KBs, upload documents, transactional outbox
-- and object-cleanup compensation jobs for M3-01.
CREATE TYPE kb_status AS ENUM ('ready', 'reindexing');
CREATE TYPE document_status AS ENUM ('pending', 'processing', 'indexed', 'failed');
CREATE TYPE document_source_type AS ENUM ('upload', 'blank', 'csv_import', 'backup_import');
CREATE TYPE document_chunk_mode AS ENUM ('auto', 'custom', 'qa');
CREATE TYPE outbox_status AS ENUM ('pending', 'published', 'failed');
CREATE TYPE cleanup_resource_type AS ENUM ('file', 'chunk', 'vector', 'export', 'backup');
CREATE TYPE cleanup_job_status AS ENUM ('pending', 'processing', 'succeeded', 'failed');

CREATE TABLE kb_folders (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  description varchar(200) NULL CHECK (description IS NULL OR char_length(description) <= 200),
  parent_id uuid NULL REFERENCES kb_folders(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kb_folders_single_level_check CHECK (parent_id IS NULL),
  CONSTRAINT kb_folders_id_user_key UNIQUE (id, user_id)
);
CREATE UNIQUE INDEX kb_folders_user_name_ci_idx ON kb_folders (user_id, lower(btrim(name)));
CREATE INDEX kb_folders_user_updated_idx ON kb_folders (user_id, updated_at DESC, id DESC);

CREATE TABLE knowledge_bases (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder_id uuid NULL REFERENCES kb_folders(id) ON DELETE SET NULL,
  name varchar(30) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  description varchar(200) NULL CHECK (description IS NULL OR char_length(description) <= 200),
  embedding_model_id uuid NOT NULL REFERENCES models(id) ON DELETE RESTRICT,
  agent_model_id uuid NULL REFERENCES models(id) ON DELETE SET NULL,
  vlm_model_id uuid NULL REFERENCES models(id) ON DELETE SET NULL,
  status kb_status NOT NULL DEFAULT 'ready',
  reindex_job_id uuid NULL,
  reindex_from_model_id uuid NULL REFERENCES models(id) ON DELETE SET NULL,
  search_config jsonb NOT NULL DEFAULT
    '{"search_mode":"mixed","embedding_weight":0.5,"using_rerank":false,"rerank_model_id":null,"rerank_candidate_num":30,"rerank_weight":0.5,"limit":5000,"similarity":0,"query_extension":false,"query_extension_model_id":null,"query_extension_prompt":null}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT knowledge_bases_id_user_key UNIQUE (id, user_id),
  CONSTRAINT knowledge_bases_search_config_object_check CHECK (jsonb_typeof(search_config) = 'object')
);
CREATE UNIQUE INDEX knowledge_bases_user_name_ci_idx ON knowledge_bases (user_id, lower(btrim(name)));
CREATE INDEX knowledge_bases_user_updated_idx ON knowledge_bases (user_id, updated_at DESC, id DESC);
CREATE INDEX knowledge_bases_user_folder_idx ON knowledge_bases (user_id, folder_id);

CREATE TABLE kb_documents (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kb_id uuid NOT NULL,
  file_id uuid NULL REFERENCES files(id) ON DELETE SET NULL,
  name varchar(80) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  source_type document_source_type NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 0 AND 524288000),
  status document_status NOT NULL DEFAULT 'pending',
  enabled boolean NOT NULL DEFAULT true,
  chunk_mode document_chunk_mode NOT NULL DEFAULT 'auto',
  chunk_size integer NULL,
  chunk_overlap integer NULL,
  chunk_count integer NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  char_count integer NOT NULL DEFAULT 0 CHECK (char_count >= 0),
  error_code varchar(40) NULL,
  error_message varchar(300) NULL,
  generation integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kb_documents_kb_owner_fk FOREIGN KEY (kb_id, user_id)
    REFERENCES knowledge_bases (id, user_id) ON DELETE CASCADE,
  CONSTRAINT kb_documents_chunk_config_check CHECK (
    (
      chunk_mode = 'custom'
      AND chunk_size BETWEEN 200 AND 4000
      AND chunk_overlap BETWEEN 0 AND LEAST(500, chunk_size / 2)
    )
    OR (
      chunk_mode <> 'custom'
      AND chunk_size IS NULL
      AND chunk_overlap IS NULL
    )
  )
);
CREATE UNIQUE INDEX kb_documents_kb_name_ci_idx ON kb_documents (kb_id, lower(btrim(name)));
CREATE UNIQUE INDEX kb_documents_file_uidx ON kb_documents (file_id) WHERE file_id IS NOT NULL;
CREATE INDEX kb_documents_kb_created_idx ON kb_documents (kb_id, created_at DESC, id DESC);
CREATE INDEX kb_documents_user_status_idx ON kb_documents (user_id, status);

CREATE TABLE outbox (
  id bigserial PRIMARY KEY,
  aggregate_type varchar(40) NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type varchar(60) NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status outbox_status NOT NULL DEFAULT 'pending',
  attempt smallint NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz NULL,
  last_error varchar(300) NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_status_available_idx ON outbox (status, available_at);

CREATE TABLE cleanup_jobs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_type cleanup_resource_type NOT NULL,
  resource_id varchar(120) NOT NULL,
  object_key varchar(512) NULL,
  status cleanup_job_status NOT NULL DEFAULT 'pending',
  attempt smallint NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_error varchar(300) NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cleanup_jobs_status_next_run_idx ON cleanup_jobs (status, next_run_at);
CREATE INDEX cleanup_jobs_user_created_idx ON cleanup_jobs (user_id, created_at DESC);

ALTER TABLE kb_folders ENABLE ROW LEVEL SECURITY;
CREATE POLICY kb_folders_owner ON kb_folders FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE knowledge_bases ENABLE ROW LEVEL SECURITY;
CREATE POLICY knowledge_bases_owner ON knowledge_bases FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE kb_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY kb_documents_owner ON kb_documents FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE cleanup_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY cleanup_jobs_owner ON cleanup_jobs FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE kb_folders, knowledge_bases, kb_documents, outbox, cleanup_jobs FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE kb_folders, knowledge_bases, kb_documents TO agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE outbox, cleanup_jobs TO agentstudio_app;
    GRANT USAGE, SELECT ON SEQUENCE outbox_id_seq TO agentstudio_app;
  END IF;
END
$$;