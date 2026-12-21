-- 0007_chat: conversations, messages and the append-only usage ledger for M2-05.
-- All rows are owner-scoped by user_id with RLS; messages enforce same-owner conversation via composite FK.
CREATE TYPE conversation_status AS ENUM ('idle', 'replying', 'replied', 'failed');
CREATE TYPE message_role AS ENUM ('user', 'assistant');
CREATE TYPE message_status AS ENUM ('streaming', 'complete', 'stopped', 'failed');
CREATE TYPE message_finish_reason AS ENUM ('stop', 'stopped', 'length', 'error');
CREATE TYPE usage_source AS ENUM (
  'chat',
  'agent_trial',
  'scheduled_task',
  'model_test',
  'kb_ingest_embedding',
  'kb_ingest_llm',
  'kb_query_embedding',
  'kb_rerank',
  'kb_query_optimize'
);
CREATE TYPE usage_status AS ENUM ('succeeded', 'failed');

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid NULL,
  agent_id uuid NULL,
  model_id uuid NULL REFERENCES models(id) ON DELETE SET NULL,
  agent_name_snapshot varchar(30) NULL,
  model_name_snapshot varchar(100) NULL,
  task_id uuid NULL,
  source_todo_id uuid NULL,
  title varchar(60) NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 60),
  status conversation_status NOT NULL DEFAULT 'idle',
  last_message_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversations_id_user_key UNIQUE (id, user_id)
);

CREATE INDEX conversations_user_updated_idx ON conversations (user_id, updated_at DESC, id DESC);
CREATE INDEX conversations_user_project_updated_idx ON conversations (
  user_id,
  project_id,
  updated_at DESC,
  id DESC
);

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  role message_role NOT NULL,
  content text NOT NULL DEFAULT '' CHECK (char_length(content) <= 200000),
  status message_status NOT NULL,
  finish_reason message_finish_reason NULL,
  model_name_snapshot varchar(100) NULL,
  agent_name_snapshot varchar(30) NULL,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  citations jsonb NOT NULL DEFAULT '[]'::jsonb,
  run_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  input_tokens integer NULL CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer NULL CHECK (output_tokens IS NULL OR output_tokens >= 0),
  usage_estimated boolean NOT NULL DEFAULT false,
  attempt smallint NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT messages_conversation_owner_fk FOREIGN KEY (conversation_id, user_id)
    REFERENCES conversations (id, user_id) ON DELETE CASCADE
);

CREATE INDEX messages_conversation_created_idx ON messages (conversation_id, created_at ASC, id ASC);
CREATE INDEX messages_user_created_idx ON messages (user_id, created_at DESC);
CREATE INDEX messages_streaming_idx ON messages (status) WHERE status = 'streaming';

CREATE TABLE usage_events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id varchar(64) NULL,
  ts timestamptz NOT NULL DEFAULT now(),
  model_id uuid NULL REFERENCES models(id) ON DELETE SET NULL,
  model_name varchar(100) NOT NULL,
  provider_name varchar(40) NOT NULL,
  source usage_source NOT NULL,
  agent_id uuid NULL,
  task_id uuid NULL,
  conversation_id uuid NULL REFERENCES conversations(id) ON DELETE SET NULL,
  input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  calls integer NOT NULL DEFAULT 1 CHECK (calls >= 1),
  usage_estimated boolean NOT NULL DEFAULT false,
  cost_estimate numeric(18, 6) NOT NULL DEFAULT 0 CHECK (cost_estimate >= 0),
  price_version varchar(30) NULL,
  status usage_status NOT NULL DEFAULT 'succeeded',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX usage_events_user_ts_idx ON usage_events (user_id, ts DESC);
CREATE INDEX usage_events_user_model_ts_idx ON usage_events (user_id, model_name, ts DESC);
CREATE INDEX usage_events_user_source_ts_idx ON usage_events (user_id, source, ts DESC);

ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY conversations_owner ON conversations FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY messages_owner ON messages FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY usage_events_owner ON usage_events FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE conversations, messages, usage_events FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE conversations, messages, usage_events
      TO agentstudio_app;
  END IF;
END
$$;