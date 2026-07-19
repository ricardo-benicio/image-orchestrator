ALTER TABLE image_jobs
  ADD COLUMN IF NOT EXISTS callback_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS callback_last_status INT,
  ADD COLUMN IF NOT EXISTS callback_last_error TEXT;
