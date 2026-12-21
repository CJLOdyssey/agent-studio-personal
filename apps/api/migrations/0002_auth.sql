-- 0002_auth: users and server-side sessions for email-code authentication (M1-04).
CREATE TYPE user_status AS ENUM ('active', 'disabled', 'pending_deletion', 'deleted');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  email text NOT NULL,
  email_hash bytea NOT NULL UNIQUE,
  status user_status NOT NULL DEFAULT 'active',
  terms_version varchar(20),
  privacy_version varchar(20),
  ai_notice_version varchar(20),
  agreed_at timestamptz,
  disabled_reason varchar(200),
  deletion_requested_at timestamptz,
  deletion_due_at timestamptz,
  last_login_at timestamptz,
  failed_attempts smallint NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_sessions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  ip_hash bytea,
  user_agent_hash bytea,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX auth_sessions_user_active_idx ON auth_sessions (user_id, revoked_at, expires_at);
