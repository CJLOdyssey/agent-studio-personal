-- 0003_audit_rls: audit foundation, user-scoped memories and RLS policies (M1-06).
-- Runtime uses a non-owner role without SUPERUSER/BYPASSRLS (local: agentstudio_app);
-- migrations run as the table owner. Role provisioning/passwords stay outside the repo.
CREATE TYPE audit_result AS ENUM ('success', 'blocked', 'failed');

CREATE TABLE assistant_memories (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content varchar(120) NOT NULL CHECK (char_length(btrim(content)) BETWEEN 3 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT assistant_memories_user_content_key UNIQUE (user_id, content)
);

CREATE INDEX assistant_memories_user_created_idx ON assistant_memories (user_id, created_at DESC, id DESC);

-- Append-only audit ledger. No foreign key to users: audit records outlive account deletion
-- for the configured retention period (D06/D07/D21).
CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL,
  ts timestamptz NOT NULL DEFAULT now(),
  category varchar(20) NOT NULL CHECK (
    category IN (
      '项目',
      '任务',
      '模型服务',
      '智能体',
      '知识库与资源',
      '工具与外部服务',
      '助手',
      '安全',
      '用量统计',
      '账号',
      '系统'
    )
  ),
  action varchar(40) NOT NULL CHECK (char_length(action) > 0),
  target varchar(200),
  result audit_result NOT NULL,
  ip_hash bytea,
  user_agent_hash bytea,
  request_id varchar(64) NOT NULL CHECK (char_length(request_id) > 0),
  metadata jsonb
);

CREATE INDEX audit_logs_user_ts_idx ON audit_logs (user_id, ts DESC, id DESC);
CREATE INDEX audit_logs_user_category_ts_idx ON audit_logs (user_id, category, ts DESC);

-- RLS: user data is isolated by app.user_id. Auth flows additionally scope the initial lookup
-- by HMAC-derived identifiers (email_hash / refresh_token_hash) before app.user_id is known.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_self_select ON users FOR SELECT
  USING (id = nullif(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY users_self_update ON users FOR UPDATE
  USING (id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY users_email_lookup ON users FOR SELECT
  USING (email_hash = decode(nullif(current_setting('app.email_hash', true), ''), 'hex'));
CREATE POLICY users_email_insert ON users FOR INSERT
  WITH CHECK (email_hash = decode(nullif(current_setting('app.email_hash', true), ''), 'hex'));
CREATE POLICY users_email_update ON users FOR UPDATE
  USING (email_hash = decode(nullif(current_setting('app.email_hash', true), ''), 'hex'))
  WITH CHECK (email_hash = decode(nullif(current_setting('app.email_hash', true), ''), 'hex'));

ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY auth_sessions_owner ON auth_sessions FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY auth_sessions_token_lookup ON auth_sessions FOR SELECT
  USING (
    refresh_token_hash = decode(nullif(current_setting('app.session_token_hash', true), ''), 'hex')
  );

ALTER TABLE assistant_memories ENABLE ROW LEVEL SECURITY;
CREATE POLICY assistant_memories_owner ON assistant_memories FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_owner_select ON audit_logs FOR SELECT
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY audit_logs_owner_insert ON audit_logs FOR INSERT
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

-- Least-privilege grants when the runtime role exists (created by local/cloud provisioning).
-- audit_logs is INSERT/SELECT only so the application role can never mutate audit history.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE users, auth_sessions, assistant_memories, audit_logs FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE users TO agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE auth_sessions TO agentstudio_app;
    GRANT SELECT, INSERT, DELETE ON TABLE assistant_memories TO agentstudio_app;
    GRANT SELECT, INSERT ON TABLE audit_logs TO agentstudio_app;
  END IF;
END
$$;