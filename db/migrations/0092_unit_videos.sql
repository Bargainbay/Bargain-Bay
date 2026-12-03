-- One walk-around video per physical unit. The file is in the private Blob store;
-- this row is what makes it public (served through /api/video/<id>).
CREATE TABLE IF NOT EXISTS unit_videos (
  id           serial PRIMARY KEY,
  sku          text NOT NULL UNIQUE,
  path         text NOT NULL,
  content_type text,
  size_bytes   bigint,
  created_by   text,
  created_at   timestamptz DEFAULT now()
);
