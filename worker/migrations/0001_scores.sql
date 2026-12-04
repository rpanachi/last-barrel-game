-- One row per finished run that a player put a name on.
CREATE TABLE scores (
  id    TEXT PRIMARY KEY,   -- made up by the game, one per run: a score sent twice is stored once
  name  TEXT NOT NULL,
  wave  INTEGER NOT NULL,   -- the wave the run ended on
  kills INTEGER NOT NULL,   -- raiders stopped
  secs  INTEGER NOT NULL,   -- game-seconds played
  bcols INTEGER NOT NULL,   -- board size
  brows INTEGER NOT NULL,
  rules INTEGER NOT NULL,   -- W.RULES of the game that played it; each rules version has its own board
  at    INTEGER NOT NULL    -- when it arrived (ms)
);
-- The ranking, in order: the top list reads its first rows, a run's place is a count along it.
CREATE INDEX scores_rank ON scores (rules, wave DESC, kills DESC, secs, at);

-- Who added a score in the last day, as a salted hash, so one sender cannot flood the board. Rows older than a
-- day are deleted whenever a new score comes in.
CREATE TABLE hits (
  sender TEXT NOT NULL,
  at     INTEGER NOT NULL
);
CREATE INDEX hits_sender ON hits (sender, at);
CREATE INDEX hits_at ON hits (at);
