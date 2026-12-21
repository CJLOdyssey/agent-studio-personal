-- 0006_models: providers, models and user_settings for M2-01.
-- Secrets are stored as AES-256-GCM ciphertext with a random per-credential DEK wrapped by
-- Vault Transit (credential_dek_wrapped + credential_kms_key_id); plaintext keys never hit SQL.
CREATE TYPE provider_key_status AS ENUM ('active', 'disabled', 'invalid');
CREATE TYPE model_type AS ENUM ('chat', 'embedding', 'rerank');
CREATE TYPE model_status AS ENUM ('enabled', 'disabled');

CREATE TABLE providers (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(40) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  alias varchar(24) NULL CHECK (alias IS NULL OR char_length(btrim(alias)) BETWEEN 1 AND 24),
  vendor_option varchar(40) NOT NULL CHECK (
    vendor_option IN (
      'deepseek', 'qwen', 'zhipu', 'moonshot', 'openai', 'anthropic',
      'custom_openai_compatible'
    )
  ),
  base_url varchar(2048) NULL CHECK (base_url IS NULL OR base_url LIKE 'https://%'),
  credential_ciphertext bytea NULL,
  credential_iv bytea NULL CHECK (credential_iv IS NULL OR octet_length(credential_iv) = 12),
  credential_tag bytea NULL CHECK (credential_tag IS NULL OR octet_length(credential_tag) = 16),
  credential_dek_wrapped text NULL,
  credential_kms_key_id varchar(100) NULL,
  key_hint varchar(24) NULL,
  key_status provider_key_status NOT NULL DEFAULT 'active',
  verified_at timestamptz NULL,
  last_error_code varchar(40) NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT providers_id_user_key UNIQUE (id, user_id),
  CONSTRAINT providers_credential_envelope_check CHECK (
    (
      credential_ciphertext IS NULL
      AND credential_iv IS NULL
      AND credential_tag IS NULL
      AND credential_dek_wrapped IS NULL
      AND credential_kms_key_id IS NULL
    )
    OR (
      credential_ciphertext IS NOT NULL
      AND credential_iv IS NOT NULL
      AND credential_tag IS NOT NULL
      AND credential_dek_wrapped IS NOT NULL
      AND credential_kms_key_id IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX providers_user_name_ci_idx ON providers (user_id, lower(name));
CREATE INDEX providers_user_created_idx ON providers (user_id, created_at ASC, id ASC);

CREATE TABLE models (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id uuid NOT NULL,
  name varchar(100) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  model_key varchar(128) NOT NULL CHECK (char_length(btrim(model_key)) BETWEEN 1 AND 128),
  type model_type NOT NULL,
  status model_status NOT NULL DEFAULT 'enabled',
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  embedding_dim integer NULL,
  tested_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT models_provider_owner_fk FOREIGN KEY (provider_id, user_id)
    REFERENCES providers (id, user_id) ON DELETE CASCADE,
  CONSTRAINT models_embedding_dim_check CHECK (
    (type = 'embedding' AND embedding_dim IS NOT NULL AND embedding_dim BETWEEN 1 AND 16384)
    OR (type <> 'embedding' AND embedding_dim IS NULL)
  )
);

CREATE UNIQUE INDEX models_user_name_ci_idx ON models (user_id, lower(name));
CREATE UNIQUE INDEX models_provider_model_key_uidx ON models (provider_id, model_key);
CREATE INDEX models_user_type_idx ON models (user_id, type, status);
CREATE INDEX models_provider_idx ON models (provider_id);

CREATE TABLE user_settings (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme varchar(10) NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark', 'system')),
  default_model_id uuid NULL REFERENCES models(id) ON DELETE SET NULL,
  global_instructions text NOT NULL DEFAULT '',
  memory_enabled boolean NOT NULL DEFAULT true,
  sensitive_filter_enabled boolean NOT NULL DEFAULT true,
  auto_cleanup_enabled boolean NOT NULL DEFAULT false,
  auto_cleanup_days smallint NOT NULL DEFAULT 180 CHECK (auto_cleanup_days IN (90, 180, 365)),
  monthly_token_budget bigint NOT NULL DEFAULT 0
    CHECK (monthly_token_budget BETWEEN 0 AND 100000000000),
  budget_hard_limit boolean NOT NULL DEFAULT false,
  audit_retention_days smallint NOT NULL DEFAULT 180
    CHECK (audit_retention_days IN (90, 180, 365)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_settings_instructions_len CHECK (char_length(global_instructions) <= 2000),
  CONSTRAINT user_settings_budget_hard_limit_check CHECK (
    monthly_token_budget > 0 OR budget_hard_limit = false
  )
);

ALTER TABLE providers ENABLE ROW LEVEL SECURITY;
CREATE POLICY providers_owner ON providers FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE models ENABLE ROW LEVEL SECURITY;
CREATE POLICY models_owner ON models FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE user_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_settings_owner ON user_settings FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE providers, models, user_settings FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE providers, models, user_settings
      TO agentstudio_app;
  END IF;
END
$$;