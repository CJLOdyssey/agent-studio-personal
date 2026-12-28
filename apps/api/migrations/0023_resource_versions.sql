-- 0023_resource_versions: immutable prompt template versions and agent prompt version bindings.
CREATE TABLE resource_versions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  name varchar(30) NOT NULL,
  description varchar(200) NULL,
  content text NOT NULL CHECK (char_length(content) <= 8000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resource_versions_unique UNIQUE (resource_id, version)
);
CREATE INDEX resource_versions_resource_idx ON resource_versions (resource_id, version DESC);

ALTER TABLE resource_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY resource_versions_owner ON resource_versions FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE agents ADD COLUMN prompt_version integer NULL CHECK (prompt_version >= 1);

INSERT INTO resource_versions (user_id, resource_id, version, name, description, content)
SELECT user_id, id, version, name, description, content
  FROM resources WHERE type = 'prompt'
ON CONFLICT (resource_id, version) DO NOTHING;

UPDATE agents a SET prompt_version = r.version
  FROM resources r
 WHERE a.prompt_id = r.id AND a.user_id = r.user_id AND a.prompt_version IS NULL;

-- History rows are append-only: the application role may read and insert, never rewrite or delete.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    GRANT SELECT, INSERT ON TABLE resource_versions TO agentstudio_app;
  END IF;
END
$$;