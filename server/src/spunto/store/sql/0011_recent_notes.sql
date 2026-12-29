-- Recent lists and unranked searches ignore pin state and may include archived notes.
CREATE INDEX note_recent ON note (trashed_at, created_at DESC, id DESC);
