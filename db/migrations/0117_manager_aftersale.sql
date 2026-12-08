-- Which new arrivals each reseller has already been emailed, so the same unit is
-- never sent to them twice. Also created at runtime by ensureAftersaleSchema().
CREATE TABLE IF NOT EXISTS manager_reseller_arrivals (
  user_id int NOT NULL,
  sku     text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, sku)
);
