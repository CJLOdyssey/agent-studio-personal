-- 0019_tool_mcp_resources: tool/mcp resource extension tables and encrypted credentials.
CREATE TYPE tool_kind AS ENUM ('builtin', 'sandbox', 'http_api', 'custom');
CREATE TYPE tool_source_type AS ENUM ('template', 'openapi_url', 'openapi_paste', 'manual');
CREATE TYPE tool_auth_type AS ENUM ('none', 'api_key', 'bearer');
CREATE TYPE auth_location AS ENUM ('header', 'query');
CREATE TYPE tool_test_status AS ENUM ('untested', 'succeeded', 'failed');
CREATE TYPE mcp_transport AS ENUM ('streamable_http', 'sse');
CREATE TYPE mcp_auth_type AS ENUM ('none', 'api_key', 'oauth2');
CREATE TYPE mcp_connection_status AS ENUM ('pending', 'connected', 'error');
CREATE TYPE oauth_status AS ENUM ('not_required', 'pending', 'authorized', 'revoked', 'error');
CREATE TYPE integration_credential_kind AS ENUM (
  'tool_api_key', 'mcp_api_key', 'mcp_client_secret', 'mcp_access_token', 'mcp_refresh_token'
);
CREATE TYPE integration_credential_status AS ENUM ('active', 'invalid', 'revoked');

CREATE TABLE tools (
  resource_id uuid PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind tool_kind NOT NULL,
  source_type tool_source_type NOT NULL,
  source_url varchar(2048) NULL,
  base_url varchar(2048) NULL,
  openapi_schema jsonb NULL,
  builtin_adapter varchar(40) NULL,
  auth_type tool_auth_type NOT NULL DEFAULT 'none',
  auth_location auth_location NULL,
  auth_key_name varchar(100) NULL,
  tool_definitions jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_test_status tool_test_status NOT NULL DEFAULT 'untested',
  last_tested_at timestamptz NULL,
  last_error_code varchar(40) NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tools_resource_user_fk FOREIGN KEY (resource_id, user_id)
    REFERENCES resources(id, user_id) ON DELETE CASCADE,
  CONSTRAINT tools_definitions_array CHECK (jsonb_typeof(tool_definitions) = 'array'),
  CONSTRAINT tools_openapi_object CHECK (openapi_schema IS NULL OR jsonb_typeof(openapi_schema) = 'object')
);
CREATE INDEX tools_user_idx ON tools (user_id);

CREATE TABLE mcp_servers (
  resource_id uuid PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transport mcp_transport NOT NULL DEFAULT 'streamable_http',
  endpoint_url varchar(2048) NOT NULL,
  auth_type mcp_auth_type NOT NULL DEFAULT 'none',
  auth_location auth_location NULL,
  auth_key_name varchar(100) NULL,
  oauth_client_id varchar(200) NULL,
  oauth_scopes varchar(500) NULL,
  oauth_authorize_url varchar(2048) NULL,
  oauth_token_url varchar(2048) NULL,
  oauth_status oauth_status NOT NULL DEFAULT 'not_required',
  connection_status mcp_connection_status NOT NULL DEFAULT 'pending',
  tools_cache jsonb NOT NULL DEFAULT '[]'::jsonb,
  tools_cached_at timestamptz NULL,
  server_name varchar(100) NULL,
  server_protocol_version varchar(30) NULL,
  last_connected_at timestamptz NULL,
  last_tested_at timestamptz NULL,
  last_error_code varchar(40) NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mcp_servers_resource_user_fk FOREIGN KEY (resource_id, user_id)
    REFERENCES resources(id, user_id) ON DELETE CASCADE,
  CONSTRAINT mcp_servers_tools_array CHECK (jsonb_typeof(tools_cache) = 'array')
);
CREATE INDEX mcp_servers_user_idx ON mcp_servers (user_id);

CREATE TABLE integration_credentials (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  kind integration_credential_kind NOT NULL,
  ciphertext bytea NOT NULL,
  iv bytea NOT NULL CHECK (octet_length(iv) = 12),
  tag bytea NOT NULL CHECK (octet_length(tag) = 16),
  dek_wrapped text NOT NULL,
  kms_key_id varchar(100) NOT NULL,
  key_hint varchar(20) NOT NULL,
  expires_at timestamptz NULL,
  status integration_credential_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT integration_credentials_resource_kind_key UNIQUE (resource_id, kind)
);
CREATE INDEX integration_credentials_user_idx ON integration_credentials (user_id);

ALTER TABLE tools ENABLE ROW LEVEL SECURITY;
CREATE POLICY tools_owner ON tools FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE mcp_servers ENABLE ROW LEVEL SECURITY;
CREATE POLICY mcp_servers_owner ON mcp_servers FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE integration_credentials ENABLE ROW LEVEL SECURITY;
CREATE POLICY integration_credentials_owner ON integration_credentials FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE tools TO agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE mcp_servers TO agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE integration_credentials TO agentstudio_app;
  END IF;
END
$$;
