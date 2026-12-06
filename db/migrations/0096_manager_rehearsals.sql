-- Practice calls for the Manager: a model plays the owner, the real Manager answers, a marker scores it.
CREATE TABLE IF NOT EXISTS manager_rehearsals (
  id serial PRIMARY KEY, scenario text NOT NULL, score int, passed boolean, transcript jsonb NOT NULL, verdict jsonb,
  cost_usd numeric(8,4) NOT NULL DEFAULT 0, first_word_ms int, created_at timestamptz NOT NULL DEFAULT now()
);
