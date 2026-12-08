-- Two small records for the Manager's website checks. Also created at runtime by
-- ensureWebSchema() in lib/manager-third-web.js.
--
-- manager_web_ads: an ad somebody says points at one unit, so it can be listed once
-- that unit has gone. Nothing here touches an ad account.
CREATE TABLE IF NOT EXISTS manager_web_ads (
  id serial PRIMARY KEY,
  sku text NOT NULL,
  ad_name text,
  noted_by text,
  noted_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);

-- site_search_misses: words typed in the shop search that matched nothing, counted by
-- day. No visitor, address, session or time of day is kept.
CREATE TABLE IF NOT EXISTS site_search_misses (
  day date NOT NULL,
  term text NOT NULL,
  hits int NOT NULL DEFAULT 1,
  PRIMARY KEY (day, term)
);
