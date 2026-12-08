-- A person's answer to a recall check: this unit is, or is not, affected by a Health
-- Canada notice. Stops the weekly recall job repeating it. Changes no stock and no
-- price. Also created at runtime by ensureStockSchema() in lib/manager-next-stock.js.
CREATE TABLE IF NOT EXISTS manager_recall_reviews (
  sku text NOT NULL,
  notice_id text NOT NULL,
  verdict text NOT NULL,        -- cleared | affected
  note text,
  reviewed_by text,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sku, notice_id)
);
