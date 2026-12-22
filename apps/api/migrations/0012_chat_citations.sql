-- 0012_chat_citations: conversation KB binding (until M4 agent/project bindings land),
-- traceable citation snapshots and message owner enforcement.
ALTER TABLE conversations
  ADD COLUMN kb_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  ADD CONSTRAINT conversations_kb_ids_max_check CHECK (cardinality(kb_ids) <= 10);

ALTER TABLE messages
  ADD CONSTRAINT messages_id_user_key UNIQUE (id, user_id);

CREATE TABLE message_citations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  ref_index smallint NOT NULL CHECK (ref_index BETWEEN 1 AND 20),
  kb_id uuid NULL REFERENCES knowledge_bases(id) ON DELETE SET NULL,
  kb_name varchar(200) NOT NULL,
  doc_id uuid NULL REFERENCES kb_documents(id) ON DELETE SET NULL,
  doc_name varchar(400) NOT NULL,
  chunk_id uuid NULL REFERENCES kb_chunks(id) ON DELETE SET NULL,
  chunk_seq integer NOT NULL CHECK (chunk_seq >= 1),
  score numeric(7, 4) NOT NULL CHECK (score >= 0 AND score <= 1),
  excerpt varchar(500) NOT NULL CHECK (char_length(excerpt) >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT message_citations_message_owner_fk FOREIGN KEY (message_id, user_id)
    REFERENCES messages (id, user_id) ON DELETE CASCADE,
  CONSTRAINT message_citations_message_index_key UNIQUE (message_id, ref_index)
);

CREATE INDEX message_citations_user_message_idx ON message_citations (user_id, message_id);

ALTER TABLE message_citations ENABLE ROW LEVEL SECURITY;
CREATE POLICY message_citations_owner_policy ON message_citations FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE message_citations TO agentstudio_app;
  END IF;
END
$$;