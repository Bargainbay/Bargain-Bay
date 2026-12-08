-- The numbered lists the Manager texts him, so a reply of "2" can be matched to
-- item two even after the text thread has gone cold. Also ensured at runtime by
-- lib/manager-third-team.js.
CREATE TABLE IF NOT EXISTS manager_text_lists (
  id         serial PRIMARY KEY,
  caller     text NOT NULL,
  call_id    int,
  items      jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
