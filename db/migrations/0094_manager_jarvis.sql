-- The Manager: texting, the spoken PIN, marketing posts and chased tasks.
-- The same statements run at first use (lib/manager-call, -chase, -marketing).
ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS pin_wanted boolean NOT NULL DEFAULT false;
ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS pin_ok_at timestamptz;

CREATE TABLE IF NOT EXISTS manager_texts (
  sid text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_tasks (
  id serial PRIMARY KEY, title text NOT NULL, owner_name text NOT NULL, owner_email text,
  due_on date NOT NULL, status text NOT NULL DEFAULT 'open', outcome text, created_by text,
  chase_day date, chases integer NOT NULL DEFAULT 0, last_chased_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz
);

CREATE TABLE IF NOT EXISTS marketing_posts (
  id serial PRIMARY KEY, ref text UNIQUE, brand text NOT NULL, channel text NOT NULL, title text NOT NULL,
  caption text, image_url text, planned_for text, status text NOT NULL DEFAULT 'pending', note text,
  decided_by text, decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
