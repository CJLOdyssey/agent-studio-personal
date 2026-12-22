-- Project workspaces: projects, project files, project memories and knowledge base links.
-- All rows are owner-scoped with RLS; composite foreign keys keep object ownership aligned.

CREATE TYPE project_status AS ENUM ('active', 'archived');

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(30) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  description varchar(80) NULL CHECK (description IS NULL OR char_length(description) <= 80),
  instructions varchar(1000) NULL CHECK (instructions IS NULL OR char_length(instructions) <= 1000),
  icon varchar(20) NOT NULL CHECK (char_length(icon) BETWEEN 1 AND 20),
  tone varchar(16) NOT NULL CHECK (tone IN ('blue', 'green', 'amber', 'purple')),
  status project_status NOT NULL DEFAULT 'active',
  archived_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_id_user_key UNIQUE (id, user_id),
  CONSTRAINT projects_archived_at_check CHECK ((status = 'archived') = (archived_at IS NOT NULL))
);
CREATE UNIQUE INDEX projects_user_name_ci_idx ON projects (user_id, lower(btrim(name)));
CREATE INDEX projects_user_updated_idx ON projects (user_id, updated_at DESC, id DESC);
CREATE INDEX projects_user_created_idx ON projects (user_id, created_at DESC, id DESC);
CREATE INDEX projects_user_status_idx ON projects (user_id, status);

ALTER TABLE files
  ADD CONSTRAINT files_id_user_key UNIQUE (id, user_id);

CREATE TABLE project_files (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  file_id uuid NOT NULL,
  name varchar(255) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 255),
  ext varchar(16) NOT NULL CHECK (char_length(ext) BETWEEN 1 AND 16),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 0 AND 524288),
  excerpt text NOT NULL DEFAULT '' CHECK (char_length(excerpt) <= 6000),
  readable boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_files_project_fk FOREIGN KEY (project_id, user_id)
    REFERENCES projects (id, user_id) ON DELETE CASCADE,
  CONSTRAINT project_files_file_fk FOREIGN KEY (file_id, user_id)
    REFERENCES files (id, user_id) ON DELETE CASCADE,
  CONSTRAINT project_files_file_key UNIQUE (file_id)
);
CREATE UNIQUE INDEX project_files_project_name_ci_idx ON project_files (project_id, lower(btrim(name)));
CREATE INDEX project_files_project_created_idx ON project_files (project_id, created_at ASC, id ASC);

CREATE TABLE project_memories (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  content varchar(160) NOT NULL CHECK (char_length(btrim(content)) BETWEEN 3 AND 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_memories_project_fk FOREIGN KEY (project_id, user_id)
    REFERENCES projects (id, user_id) ON DELETE CASCADE
);
CREATE INDEX project_memories_project_created_idx ON project_memories (project_id, created_at ASC, id ASC);

CREATE TABLE project_kbs (
  project_id uuid NOT NULL,
  kb_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, kb_id),
  CONSTRAINT project_kbs_project_fk FOREIGN KEY (project_id, user_id)
    REFERENCES projects (id, user_id) ON DELETE CASCADE,
  CONSTRAINT project_kbs_kb_fk FOREIGN KEY (kb_id, user_id)
    REFERENCES knowledge_bases (id, user_id) ON DELETE CASCADE
);
CREATE INDEX project_kbs_kb_idx ON project_kbs (kb_id, user_id);
CREATE INDEX project_kbs_user_idx ON project_kbs (user_id, project_id);

ALTER TABLE conversations
  ADD CONSTRAINT conversations_project_fk FOREIGN KEY (project_id, user_id)
    REFERENCES projects (id, user_id) ON DELETE SET NULL (project_id);
CREATE INDEX conversations_project_updated_idx ON conversations (project_id, updated_at DESC, id DESC)
  WHERE project_id IS NOT NULL;

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
CREATE POLICY projects_owner ON projects FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE project_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_files_owner ON project_files FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE project_memories ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_memories_owner ON project_memories FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE project_kbs ENABLE ROW LEVEL SECURITY;
CREATE POLICY project_kbs_owner ON project_kbs FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE projects, project_files, project_memories, project_kbs TO agentstudio_app;
  END IF;
END $$;