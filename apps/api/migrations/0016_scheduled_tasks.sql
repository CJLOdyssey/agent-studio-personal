-- 0016_scheduled_tasks: scheduled tasks, task runs, artifacts and version snapshots.
CREATE TYPE task_status AS ENUM ('active', 'paused');
CREATE TYPE task_run_status AS ENUM ('queued', 'running', 'succeeded', 'failed', 'canceled');
CREATE TYPE task_run_trigger AS ENUM ('schedule', 'manual', 'retry');
CREATE TYPE artifact_type AS ENUM ('markdown');
CREATE TYPE artifact_version_source AS ENUM ('create', 'edit', 'restore', 'import');

CREATE TABLE scheduled_tasks (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(30) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  project_id uuid NULL,
  agent_id uuid NULL,
  schedule_kind varchar(10) NOT NULL CHECK (schedule_kind IN ('daily', 'weekdays', 'weekly', 'monthly')),
  schedule_time char(5) NOT NULL CHECK (schedule_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  schedule_weekday smallint NULL CHECK (schedule_weekday BETWEEN 1 AND 7),
  schedule_day smallint NULL CHECK (schedule_day BETWEEN 1 AND 28),
  schedule_preset varchar(30) NOT NULL CHECK (
    schedule_preset IN ('daily_0830', 'weekdays_0900', 'weekly_mon_0900', 'weekly_fri_1700', 'monthly_1_0900', 'custom_recovered')
  ),
  timezone varchar(40) NOT NULL DEFAULT 'Asia/Shanghai' CHECK (timezone = 'Asia/Shanghai'),
  prompt varchar(1200) NOT NULL CHECK (char_length(btrim(prompt)) BETWEEN 1 AND 1200),
  status task_status NOT NULL DEFAULT 'active',
  paused_by_project_archive boolean NOT NULL DEFAULT false,
  next_run_at timestamptz NULL,
  last_run_at timestamptz NULL,
  last_run_status varchar(20) NULL CHECK (last_run_status IS NULL OR last_run_status IN ('succeeded', 'failed')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduled_tasks_id_user_key UNIQUE (id, user_id),
  CONSTRAINT scheduled_tasks_schedule_shape_check CHECK (
    (schedule_kind = 'weekly' AND schedule_weekday IS NOT NULL AND schedule_day IS NULL)
    OR (schedule_kind = 'monthly' AND schedule_day IS NOT NULL AND schedule_weekday IS NULL)
    OR (schedule_kind IN ('daily', 'weekdays') AND schedule_weekday IS NULL AND schedule_day IS NULL)
  ),
  CONSTRAINT scheduled_tasks_project_fk FOREIGN KEY (project_id, user_id)
    REFERENCES projects (id, user_id) ON DELETE SET NULL (project_id),
  CONSTRAINT scheduled_tasks_agent_fk FOREIGN KEY (agent_id, user_id)
    REFERENCES agents (id, user_id) ON DELETE SET NULL (agent_id)
);
CREATE UNIQUE INDEX scheduled_tasks_user_name_ci_idx ON scheduled_tasks (user_id, lower(btrim(name)));
CREATE INDEX scheduled_tasks_user_updated_idx ON scheduled_tasks (user_id, updated_at DESC, id DESC);
CREATE INDEX scheduled_tasks_due_idx ON scheduled_tasks (next_run_at) WHERE status = 'active' AND next_run_at IS NOT NULL;
CREATE INDEX scheduled_tasks_project_idx ON scheduled_tasks (project_id, user_id) WHERE project_id IS NOT NULL;

CREATE TABLE artifacts (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid NULL,
  source_conversation_id uuid NULL,
  source_todo_id uuid NULL,
  source_task_id uuid NULL,
  agent_id uuid NULL,
  agent_name_snapshot varchar(30) NULL,
  name varchar(60) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  type artifact_type NOT NULL DEFAULT 'markdown',
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  summary varchar(200) NULL,
  content text NOT NULL CHECK (char_length(content) <= 200000),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT artifacts_id_user_key UNIQUE (id, user_id),
  CONSTRAINT artifacts_project_fk FOREIGN KEY (project_id, user_id)
    REFERENCES projects (id, user_id) ON DELETE SET NULL (project_id),
  CONSTRAINT artifacts_source_conversation_fk FOREIGN KEY (source_conversation_id, user_id)
    REFERENCES conversations (id, user_id) ON DELETE SET NULL (source_conversation_id),
  CONSTRAINT artifacts_source_todo_fk FOREIGN KEY (source_todo_id, user_id)
    REFERENCES todos (id, user_id) ON DELETE SET NULL (source_todo_id),
  CONSTRAINT artifacts_source_task_fk FOREIGN KEY (source_task_id, user_id)
    REFERENCES scheduled_tasks (id, user_id) ON DELETE SET NULL (source_task_id),
  CONSTRAINT artifacts_agent_fk FOREIGN KEY (agent_id, user_id)
    REFERENCES agents (id, user_id) ON DELETE SET NULL (agent_id)
);
CREATE INDEX artifacts_user_updated_idx ON artifacts (user_id, updated_at DESC, id DESC);
CREATE INDEX artifacts_project_idx ON artifacts (project_id, user_id) WHERE project_id IS NOT NULL;
CREATE INDEX artifacts_source_task_idx ON artifacts (source_task_id, user_id) WHERE source_task_id IS NOT NULL;

CREATE TABLE artifact_versions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  artifact_id uuid NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision >= 1),
  content text NOT NULL CHECK (char_length(content) <= 200000),
  summary varchar(200) NULL,
  source artifact_version_source NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT artifact_versions_artifact_revision_key UNIQUE (artifact_id, revision)
);
CREATE INDEX artifact_versions_artifact_idx ON artifact_versions (artifact_id, revision DESC);

CREATE TABLE task_runs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id uuid NOT NULL,
  status task_run_status NOT NULL DEFAULT 'queued',
  trigger task_run_trigger NOT NULL,
  attempt smallint NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  idempotency_key varchar(120) NOT NULL CHECK (char_length(btrim(idempotency_key)) BETWEEN 1 AND 120),
  scheduled_for timestamptz NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz NULL,
  finished_at timestamptz NULL,
  duration_ms integer NULL CHECK (duration_ms IS NULL OR duration_ms >= 0),
  error_code varchar(40) NULL,
  error_message varchar(300) NULL,
  summary varchar(300) NULL,
  conversation_id uuid NULL,
  artifact_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_runs_id_user_key UNIQUE (id, user_id),
  CONSTRAINT task_runs_task_fk FOREIGN KEY (task_id, user_id)
    REFERENCES scheduled_tasks (id, user_id) ON DELETE CASCADE,
  CONSTRAINT task_runs_conversation_fk FOREIGN KEY (conversation_id, user_id)
    REFERENCES conversations (id, user_id) ON DELETE SET NULL (conversation_id),
  CONSTRAINT task_runs_artifact_fk FOREIGN KEY (artifact_id, user_id)
    REFERENCES artifacts (id, user_id) ON DELETE SET NULL (artifact_id),
  CONSTRAINT task_runs_task_idempotency_key UNIQUE (task_id, idempotency_key)
);
CREATE UNIQUE INDEX task_runs_task_active_uidx ON task_runs (task_id)
  WHERE status IN ('queued', 'running');
CREATE INDEX task_runs_task_created_idx ON task_runs (task_id, created_at DESC, id DESC);
CREATE INDEX task_runs_status_queued_idx ON task_runs (queued_at) WHERE status = 'queued';
CREATE INDEX task_runs_user_created_idx ON task_runs (user_id, created_at DESC);

ALTER TABLE conversations
  ADD CONSTRAINT conversations_task_fk FOREIGN KEY (task_id, user_id)
    REFERENCES scheduled_tasks (id, user_id) ON DELETE SET NULL (task_id);
CREATE INDEX conversations_task_idx ON conversations (task_id, user_id) WHERE task_id IS NOT NULL;
ALTER TABLE usage_events
  ADD CONSTRAINT usage_events_task_fk FOREIGN KEY (task_id)
    REFERENCES scheduled_tasks (id) ON DELETE SET NULL;

ALTER TABLE scheduled_tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY scheduled_tasks_owner ON scheduled_tasks FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE artifacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY artifacts_owner ON artifacts FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE artifact_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY artifact_versions_owner ON artifact_versions FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE task_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_runs_owner ON task_runs FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE scheduled_tasks, artifacts, artifact_versions, task_runs FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE scheduled_tasks, artifacts, artifact_versions, task_runs TO agentstudio_app;
  END IF;
END $$;
