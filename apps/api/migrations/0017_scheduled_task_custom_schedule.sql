-- 0017: allow user-defined schedule rules alongside the five fixed presets.
ALTER TABLE scheduled_tasks
  DROP CONSTRAINT scheduled_tasks_schedule_preset_check;
ALTER TABLE scheduled_tasks
  ADD CONSTRAINT scheduled_tasks_schedule_preset_check CHECK (
    schedule_preset IN (
      'daily_0830', 'weekdays_0900', 'weekly_mon_0900', 'weekly_fri_1700', 'monthly_1_0900',
      'custom', 'custom_recovered'
    )
  );
