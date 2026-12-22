-- Manual todos, recurring instances, subtasks and request idempotency records.
-- Ownership is enforced with RLS and composite foreign keys; recurring instances are unique per source and due date.

CREATE TYPE todo_status AS ENUM ('todo', 'doing', 'done');
CREATE TYPE todo_priority AS ENUM ('high', 'medium', 'low');
CREATE TYPE todo_repeat AS ENUM ('none', 'daily', 'weekly', 'monthly');

CREATE TABLE todos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid NULL,
  title varchar(80) NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 80),
  notes varchar(1000) NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  status todo_status NOT NULL DEFAULT 'todo',
  priority todo_priority NOT NULL DEFAULT 'medium',
  due_date date NULL,
  repeat todo_repeat NOT NULL DEFAULT 'none',
  repeat_of uuid NULL REFERENCES todos(id) ON DELETE SET NULL,
  linked_conversation_id uuid NULL,
  completed_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT todos_id_user_key UNIQUE (id, user_id),
  CONSTRAINT todos_completed_at_check CHECK ((status = 'done') = (completed_at IS NOT NULL)),
  CONSTRAINT todos_project_fk FOREIGN KEY (project_id, user_id)
    REFERENCES projects (id, user_id) ON DELETE SET NULL (project_id),
  CONSTRAINT todos_linked_conversation_fk FOREIGN KEY (linked_conversation_id, user_id)
    REFERENCES conversations (id, user_id) ON DELETE SET NULL (linked_conversation_id)
);
CREATE UNIQUE INDEX todos_repeat_instance_uidx
  ON todos (repeat_of, due_date)
  WHERE repeat_of IS NOT NULL;
CREATE INDEX todos_user_updated_idx ON todos (user_id, updated_at DESC, id DESC);
CREATE INDEX todos_user_status_due_idx ON todos (user_id, status, due_date, priority);
CREATE INDEX todos_project_idx ON todos (project_id, user_id) WHERE project_id IS NOT NULL;
CREATE INDEX todos_linked_conversation_idx ON todos (linked_conversation_id, user_id)
  WHERE linked_conversation_id IS NOT NULL;

ALTER TABLE conversations
  ADD CONSTRAINT conversations_source_todo_fk FOREIGN KEY (source_todo_id, user_id)
    REFERENCES todos (id, user_id) ON DELETE SET NULL (source_todo_id);
CREATE INDEX conversations_source_todo_idx ON conversations (source_todo_id, user_id)
  WHERE source_todo_id IS NOT NULL;

CREATE TABLE todo_subtasks (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  todo_id uuid NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  title varchar(80) NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 80),
  done boolean NOT NULL DEFAULT false,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 19),
  CONSTRAINT todo_subtasks_todo_position_key UNIQUE (todo_id, position)
);
CREATE INDEX todo_subtasks_todo_idx ON todo_subtasks (todo_id, position ASC);

CREATE TABLE request_idempotency (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope varchar(40) NOT NULL,
  idempotency_key varchar(120) NOT NULL CHECK (char_length(btrim(idempotency_key)) BETWEEN 1 AND 120),
  request_hash char(64) NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, scope, idempotency_key)
);

ALTER TABLE todos ENABLE ROW LEVEL SECURITY;
CREATE POLICY todos_owner ON todos FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE todo_subtasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY todo_subtasks_owner ON todo_subtasks FOR ALL
  USING (EXISTS (
    SELECT 1 FROM todos t
    WHERE t.id = todo_id
      AND t.user_id = nullif(current_setting('app.user_id', true), '')::uuid
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM todos t
    WHERE t.id = todo_id
      AND t.user_id = nullif(current_setting('app.user_id', true), '')::uuid
  ));

ALTER TABLE request_idempotency ENABLE ROW LEVEL SECURITY;
CREATE POLICY request_idempotency_owner ON request_idempotency FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE todos, todo_subtasks, request_idempotency TO agentstudio_app;
  END IF;
END $$;
