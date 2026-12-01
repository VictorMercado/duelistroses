-- The card scout's standby queue: cards an administrator picked from the
-- card library (the whole outside card database) for the scout to adapt
-- next, before its own list. A card leaves the queue once it is scouted.
--   source: JSON of the card as found (text, stats, image links).
--   note: the administrator's notes for Claude on how it should work.
CREATE TABLE card_scout_queue (
    source_id  INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    source     TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    added_by   TEXT NOT NULL DEFAULT '',
    added_at   TEXT NOT NULL
);
