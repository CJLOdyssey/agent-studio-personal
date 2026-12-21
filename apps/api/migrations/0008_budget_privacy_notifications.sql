-- 0008_budget_privacy_notifications: budget counters, privacy settings version and in-app notifications (M2-06).
-- Adds optimistic-lock version to user_settings (D08 If-Match), atomic monthly budget counters (D11/D19)
-- and the notifications table used for daily-capped budget reminders (D11/D20/D07 §8.4).

ALTER TABLE user_settings
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version >= 1);

-- Per-user monthly token counter. `tokens_used` tracks completed billable usage, while
-- `reserved_tokens` holds in-flight preflight reservations so concurrent hard-limit calls
-- cannot all slip past the monthly budget. Month is computed in Asia/Shanghai (YYYY-MM).
CREATE TABLE usage_monthly_budget_counters (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month char(7) NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  tokens_used bigint NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
  reserved_tokens bigint NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  reserved_updated_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, month)
);

-- Notification types match D07/D08. `idempotency_key` supports daily-capped reminders
-- (unique per user when present) without restricting ordinary notifications.
CREATE TYPE notification_type AS ENUM ('success', 'info', 'warning', 'danger');

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type notification_type NOT NULL,
  title varchar(80) NOT NULL CHECK (char_length(btrim(title)) > 0),
  body varchar(300) NULL,
  read_at timestamptz NULL,
  link jsonb NULL CHECK (link IS NULL OR jsonb_typeof(link) = 'object'),
  idempotency_key varchar(120) NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX notifications_user_idempotency_uidx
  ON notifications (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX notifications_user_read_created_idx
  ON notifications (user_id, read_at, created_at DESC, id DESC);

CREATE INDEX notifications_user_created_idx
  ON notifications (user_id, created_at DESC, id DESC);

ALTER TABLE usage_monthly_budget_counters ENABLE ROW LEVEL SECURITY;
CREATE POLICY usage_monthly_budget_counters_owner ON usage_monthly_budget_counters FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notifications_owner ON notifications FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentstudio_app') THEN
    REVOKE ALL ON TABLE usage_monthly_budget_counters, notifications FROM agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE usage_monthly_budget_counters
      TO agentstudio_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE notifications TO agentstudio_app;
  END IF;
END
$$;