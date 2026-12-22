-- 0013_agents: reusable resources, personal agents, bindings and history snapshot integrity.
CREATE TYPE resource_type AS ENUM ('skill', 'prompt', 'tool', 'mcp');
CREATE TYPE resource_status AS ENUM ('enabled', 'disabled');

CREATE TABLE resources (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type resource_type NOT NULL,
  name varchar(30) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  description varchar(200) NULL CHECK (description IS NULL OR char_length(description) <= 200),
  content text NULL,
  status resource_status NOT NULL DEFAULT 'enabled',
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resources_id_user_key UNIQUE (id, user_id),
  CONSTRAINT resources_content_length_check CHECK (
    (type = 'skill' AND content IS NOT NULL AND char_length(content) <= 20000)
    OR (type = 'prompt' AND content IS NOT NULL AND char_length(content) <= 8000)
    OR (type IN ('tool', 'mcp') AND content IS NULL)
  )
);
CREATE UNIQUE INDEX resources_user_type_name_ci_idx
  ON resources (user_id, type, lower(btrim(name)));
CREATE INDEX resources_user_type_updated_idx
  ON resources (user_id, type, updated_at DESC, id DESC);

CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(30) NOT NULL CHECK (
    char_length(btrim(name)) BETWEEN 1 AND 30
    AND name !~ '[[:cntrl:]"''<>`]'
  ),
  description varchar(200) NULL CHECK (description IS NULL OR char_length(description) <= 200),
  icon varchar(20) NULL CHECK (icon IS NULL OR char_length(icon) <= 20),
  system_prompt text NOT NULL DEFAULT '' CHECK (char_length(system_prompt) <= 8000),
  model_id uuid NULL REFERENCES models(id) ON DELETE SET NULL,
  model_params jsonb NOT NULL DEFAULT '{}'::jsonb,
  history_turns smallint NOT NULL DEFAULT 6 CHECK (history_turns BETWEEN 0 AND 50),
  kb_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  skill_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  tool_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  mcp_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  prompt_id uuid NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agents_id_user_key UNIQUE (id, user_id),
  CONSTRAINT agents_model_params_object_check CHECK (jsonb_typeof(model_params) = 'object'),
  CONSTRAINT agents_kb_ids_limit_check CHECK (cardinality(kb_ids) <= 10),
  CONSTRAINT agents_tool_ids_limit_check CHECK (cardinality(tool_ids) <= 20),
  CONSTRAINT agents_mcp_ids_limit_check CHECK (cardinality(mcp_ids) <= 10),
  CONSTRAINT agents_prompt_owner_fk FOREIGN KEY (prompt_id, user_id)
    REFERENCES resources (id, user_id) ON DELETE SET NULL (prompt_id)
);
CREATE UNIQUE INDEX agents_user_name_ci_idx ON agents (user_id, lower(btrim(name)));
CREATE INDEX agents_user_updated_idx ON agents (user_id, updated_at DESC, id DESC);

-- Preserve historical conversation/message names when an agent is renamed or deleted.
ALTER TABLE conversations
  ADD CONSTRAINT conversations_agent_owner_fk FOREIGN KEY (agent_id, user_id)
    REFERENCES agents (id, user_id) ON DELETE SET NULL (agent_id);
ALTER TABLE usage_events
  ADD CONSTRAINT usage_events_agent_fk FOREIGN KEY (agent_id)
    REFERENCES agents (id) ON DELETE SET NULL;

ALTER TABLE resources ENABLE ROW LEVEL SECURITY;
CREATE POLICY resources_owner ON resources FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
CREATE POLICY agents_owner ON agents FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE resources TO agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE agents TO agentstudio_app;
  END IF;
END
$$;