-- Competitor prices somebody told the Manager. Nothing is scraped. Append-only in
-- practice: the report reads the latest per store and item.
-- Mirrors ensureCompetitorSchema() in lib/manager-brain-sales.js.
CREATE TABLE IF NOT EXISTS manager_competitor_prices (
  id           serial PRIMARY KEY,
  competitor   text NOT NULL,
  item         text NOT NULL,
  price        numeric(10,2) NOT NULL CHECK (price > 0),
  tax_included boolean NOT NULL DEFAULT false,
  condition    text,
  seen_on      date NOT NULL,
  note         text,
  recorded_by  text,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);
