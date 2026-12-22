-- 0018_tool_calls: tool-call audit foundation for trials and future tool execution loop (M4-08).
-- Formal conversations cascade-delete calls; trial calls keep conversation_id/message_id NULL and
-- are purged by the audit-retention sweep. Raw arguments and large results are never stored.
CREATE TYPE tool_call_source AS ENUM ('builtin', 'sandbox', 'http_api', 'custom', 'mcp');
CREATE TYPE tool_risk_level AS ENUM ('read_only', 'side_effect');
CREATE TYPE tool_call_status AS ENUM (
  'pending', 'approved', 'denied', 'expired', 'running', 'succeeded', 'failed', 'blocked', 'canceled'
);
CREATE TYPE tool_confirmation_status AS ENUM ('not_required', 'approved', 'denied', 'expired');

CREATE TABLE tool_calls (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid NULL REFERENCES messages(id) ON DELETE CASCADE,
  agent_id uuid NULL REFERENCES agents(id) ON DELETE SET NULL,
  task_run_id uuid NULL REFERENCES task_runs(id) ON DELETE SET NULL,
  source tool_call_source NOT NULL,
  tool_resource_id uuid NULL REFERENCES resources(id) ON DELETE SET NULL,
  mcp_resource_id uuid NULL REFERENCES resources(id) ON DELETE SET NULL,
  tool_name varchar(100) NOT NULL CHECK (char_length(btrim(tool_name)) > 0),
  risk_level tool_risk_level NOT NULL,
  status tool_call_status NOT NULL DEFAULT 'pending',
  confirmation_status tool_confirmation_status NOT NULL DEFAULT 'not_required',
  arguments_redacted jsonb NULL CHECK (
    arguments_redacted IS NULL OR octet_length(arguments_redacted::text) <= 2048
  ),
  arguments_hash char(64) NOT NULL CHECK (arguments_hash ~ '^[0-9a-f]{64}$'),
  result_summary varchar(500) NULL,
  result_bytes integer NOT NULL DEFAULT 0 CHECK (result_bytes >= 0),
  error_code varchar(40) NULL,
  duration_ms integer NULL CHECK (duration_ms IS NULL OR duration_ms >= 0),
  confirmed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz NULL
);

CREATE INDEX tool_calls_user_created_idx ON tool_calls (user_id, created_at DESC, id DESC);
CREATE INDEX tool_calls_conversation_created_idx ON tool_calls (conversation_id, created_at)
  WHERE conversation_id IS NOT NULL;
CREATE INDEX tool_calls_trial_created_idx ON tool_calls (user_id, created_at)
  WHERE conversation_id IS NULL;

ALTER TABLE tool_calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY tool_calls_owner ON tool_calls FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE tool_calls FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE tool_calls TO agentstudio_app;
  END IF;
END
$$;