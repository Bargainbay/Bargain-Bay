-- A picture on a team chat message. The file is in the PRIVATE Blob store; these
-- rows only say where it is and its shape. Served by /api/team?photo=<id>, which
-- checks the reader can see the channel.
ALTER TABLE team_messages ADD COLUMN IF NOT EXISTS photo_path text;
ALTER TABLE team_messages ADD COLUMN IF NOT EXISTS photo_w int;
ALTER TABLE team_messages ADD COLUMN IF NOT EXISTS photo_h int;
