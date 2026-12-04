-- The 12 Days of Giveaways (Dec 2026). Entry happens on Instagram, which gives us
-- no feed of who followed, shared or tagged, so a person ticks each rule off here.
-- Each rule stores the DATE it was done: a draw only counts what was done by then.
CREATE TABLE IF NOT EXISTS twelve_days_entrants (
  id          serial PRIMARY KEY,
  handle      text NOT NULL,
  followed_on date,
  shared_on   date,
  tagged_on   date,
  fb_on       date,
  yt_on       date,
  note        text,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text,
  updated_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_twelve_days_handle ON twelve_days_entrants (lower(handle));

-- selected -> winner (answered the skill question) | forfeited (then redraw).
CREATE TABLE IF NOT EXISTS twelve_days_draws (
  id          serial PRIMARY KEY,
  draw_date   date NOT NULL,
  entrant_id  integer NOT NULL REFERENCES twelve_days_entrants(id),
  status      text NOT NULL DEFAULT 'selected' CHECK (status IN ('selected','winner','forfeited')),
  question    text NOT NULL,
  answer      integer NOT NULL,
  entries     integer NOT NULL,
  pot         integer NOT NULL,
  drawn_by    text,
  drawn_at    timestamptz NOT NULL DEFAULT now(),
  resolved_by text,
  resolved_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_twelve_days_one_live ON twelve_days_draws (draw_date) WHERE status <> 'forfeited';
