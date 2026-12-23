-- 0020_message_tool_calls: persist real tool-call summaries on assistant messages so
-- reloading a conversation restores pending/decided/executed states without raw arguments or
-- untruncated results.
ALTER TABLE messages
  ADD COLUMN tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE messages
  ADD CONSTRAINT messages_tool_calls_array_check CHECK (jsonb_typeof(tool_calls) = 'array');
