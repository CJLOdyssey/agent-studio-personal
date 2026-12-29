-- 0024: 知识库资料文件夹与自定义问答提示词。
CREATE TABLE kb_doc_folders (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kb_id uuid NOT NULL,
  name varchar(100) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kb_doc_folders_kb_owner_fk FOREIGN KEY (kb_id, user_id)
    REFERENCES knowledge_bases (id, user_id) ON DELETE CASCADE,
  CONSTRAINT kb_doc_folders_id_user_key UNIQUE (id, user_id)
);
CREATE UNIQUE INDEX kb_doc_folders_kb_name_ci_idx ON kb_doc_folders (kb_id, lower(btrim(name)));
CREATE INDEX kb_doc_folders_kb_updated_idx ON kb_doc_folders (kb_id, updated_at DESC, id DESC);

ALTER TABLE kb_documents ADD COLUMN folder_id uuid NULL;
ALTER TABLE kb_documents ADD CONSTRAINT kb_documents_folder_fk
  FOREIGN KEY (folder_id, user_id) REFERENCES kb_doc_folders (id, user_id)
  ON DELETE SET NULL (folder_id);
CREATE INDEX kb_documents_kb_folder_idx ON kb_documents (kb_id, user_id, folder_id);

ALTER TABLE knowledge_bases ADD COLUMN qa_prompt varchar(2000) NULL;

ALTER TABLE kb_doc_folders ENABLE ROW LEVEL SECURITY;
CREATE POLICY kb_doc_folders_owner ON kb_doc_folders FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE kb_doc_folders FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE kb_doc_folders TO agentstudio_app;
  END IF;
END
$$;