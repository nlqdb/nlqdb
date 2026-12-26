// Window statements on `app.tickets`, whose `status` text column a CHECK
// closes to `LABELS`, for the enum-retype judge. The truth for each is
// Postgres's own: whether it still prepares once the column is that enum
// (and returns no array of it). The schema is `SCHEMA_SQL`. The judge refuses
// a statement holding a string literal unsent; each one here also breaks.

export const LABELS = ["cancelled", "pending", "shipped"];

export const SCHEMA_SQL = `
DROP SCHEMA IF EXISTS app CASCADE;
CREATE SCHEMA app;
CREATE TABLE app.tickets (
  id int PRIMARY KEY,
  status text DEFAULT 'pending' CHECK (status IN ('cancelled', 'pending', 'shipped')),
  note text, amount int, "my status" text, "note (old)" text, "it's" text, "x'y" text, "a--b" text
);
CREATE UNIQUE INDEX tickets_note_key ON app.tickets (note) WHERE note IS NOT NULL;
CREATE TABLE app.tickets_archive (LIKE app.tickets);
CREATE TABLE app.labels (label text, name text);
CREATE TABLE app.order_history (id int, status text);
CREATE TABLE app.history (status text);
CREATE TABLE app.shipments (order_id int, status text);
CREATE TABLE app.staging (id int, label text);
CREATE TABLE app.users (status text);
CREATE TABLE app.x (id int);
CREATE TABLE app.l (label text, id int);
`;

export const CORPUS: string[] = [
  // Compared with a parameter, a literal or itself; listed, grouped, counted.
  "SELECT id, status FROM tickets WHERE status = $1 AND amount > $2",
  "SELECT count(*) FROM tickets WHERE status IN ($1, $2, $3)",
  "SELECT * FROM tickets WHERE status <> $1 OR status IS NULL ORDER BY status DESC, id",
  "SELECT status, count(status) FROM tickets GROUP BY status",
  'INSERT INTO "app"."tickets" ("id", "status") VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status',
  "INSERT INTO app.tickets (id, note) VALUES ($1, $2) ON CONFLICT (note) WHERE note IS NOT NULL DO NOTHING",
  "UPDATE tickets SET status = $1 WHERE id = $2 RETURNING status",
  "SELECT o.id FROM tickets o WHERE o.status = ANY ($1)",
  "SELECT 1 FROM app.tickets AS a JOIN tickets b ON a.status = b.status WHERE a.status IN ($1 /*, ... */)",
  "SELECT 1 FROM tickets o JOIN shipments s ON s.order_id = o.id WHERE s.status = $1",
  "SELECT lower(status) FROM users",
  // Text the enum can't stand in for.
  "SELECT 1 FROM tickets WHERE status = $1::text",
  "SELECT 1 FROM tickets WHERE status = ANY ($1::text[])",
  "SELECT 1 FROM tickets o JOIN labels l ON l.name = o.status",
  "SELECT 1 FROM tickets o JOIN labels l ON o.status = l.name",
  "SELECT lower(status) FROM tickets",
  "SELECT 1 FROM tickets WHERE coalesce(status, note) = $1",
  "SELECT 1 FROM tickets o JOIN order_history h ON h.status = o.status",
  "SELECT 1 FROM tickets o JOIN order_history h ON o.status = h.status",
  "UPDATE tickets SET status = h.status FROM order_history h WHERE h.id = tickets.id",
  "SELECT 1 FROM tickets WHERE status IN ($1, $2::text)",
  "SELECT 1 FROM tickets WHERE note < status",
  "SELECT 1 FROM tickets WHERE status LIKE $1",
  "SELECT status || $1 FROM tickets",
  "INSERT INTO tickets (id, status) SELECT id, label FROM staging",
  "INSERT INTO tickets SELECT * FROM tickets_archive",
  // Text beside the comparison.
  "SELECT 1 FROM tickets WHERE status = $1 || $2",
  "SELECT 1 FROM tickets WHERE $1 || $2 = status",
  "SELECT 1 FROM tickets WHERE $1 ILIKE status",
  "SELECT 1 FROM tickets WHERE note BETWEEN status AND $1",
  "SELECT CASE WHEN id > $1 THEN note ELSE status END FROM tickets",
  "SELECT CASE note WHEN status THEN 1 END FROM tickets",
  "SELECT status FROM tickets UNION SELECT label FROM labels",
  "SELECT 1 FROM labels WHERE label IN (SELECT status FROM tickets)",
  "SELECT 1 FROM labels WHERE label = (SELECT status FROM tickets WHERE id = $1)",
  "WITH s AS (SELECT status AS st FROM tickets) SELECT 1 FROM s JOIN labels l ON l.label = s.st",
  "SELECT 1 FROM tickets WHERE (status, id) IN (SELECT label, id FROM l)",
  "SELECT 1 FROM tickets JOIN history USING (status)",
  "SELECT 1 FROM tickets WHERE note IN (status, $1)",
  "SELECT 1 FROM tickets o, labels l WHERE l.label = o . status",
  "SELECT strpos(')', status) FROM tickets",
  // Text given to the column without comparing it.
  "INSERT INTO tickets (id, status) VALUES ($1, lower($2))",
  "INSERT INTO tickets (id, status) VALUES ($1, $2), ($3, $4::text)",
  "INSERT INTO tickets VALUES ($1, $2::text, $3)",
  "WITH s AS (SELECT $1::text AS st) INSERT INTO tickets (id, status) SELECT 1, st FROM s",
  "/* app */ INSERT INTO tickets (id, status) SELECT $1, $2::text",
  "INSERT INTO tickets TABLE tickets_archive",
  "SELECT 1 FROM tickets WHERE ($1::text IS NULL OR status = $1)",
  "INSERT INTO tickets (id, status, note) VALUES ($2, $1, $1)",
  "SELECT * FROM tickets UNION ALL SELECT * FROM tickets_archive",
  "SELECT * FROM tickets NATURAL JOIN tickets_archive",
  "SELECT 1 FROM tickets o WHERE EXISTS (SELECT 1 FROM history WHERE status = o.status)",
  // Quoted names, comments, strings.
  `SELECT coalesce("note (old)", status) FROM tickets`,
  `SELECT "it's", upper(status), "x'y" FROM tickets`,
  `SELECT "a--b", upper(status) FROM tickets`,
  "SELECT /* /* */ ' */ upper(status) /* /* */ ' */ FROM tickets",
  "SELECT $$'$$, upper(status), $$'$$ FROM tickets",
  `SELECT "my status" FROM tickets WHERE status = $1 /* it's /* nested */ ok */`,
  "INSERT INTO tickets (id, status) VALUES ($1, DEFAULT), ($2, NULL), ($3, $4)",
  "INSERT INTO tickets (id) VALUES ($1)",
  "INSERT INTO tickets (id, note) VALUES ($1, lower($2))",
  'SELECT "app"."tickets"."id", "app"."tickets"."status" FROM "app"."tickets" WHERE ("app"."tickets"."status" = $1) LIMIT $2 OFFSET $3',
  "SELECT 1 FROM x WHERE id IN (SELECT id FROM tickets WHERE $1 = status)",
  "SELECT status, count(*) OVER (PARTITION BY status) FROM tickets",
  "SELECT 1 FROM tickets WHERE status = $1 -- or || note",
  "SELECT CASE WHEN status = $1 THEN $2 ELSE $3 END FROM tickets",
  // What an enum serves that reads as text: casts back, ordering, min / max.
  "SELECT 1 FROM tickets WHERE status::text = $1",
  "SELECT status::text AS status FROM tickets WHERE id = $1",
  'SELECT "app"."tickets"."status"::text FROM "app"."tickets" WHERE lower("app"."tickets"."status"::text) = $1',
  "SELECT min(status), max(status) FROM tickets",
  "SELECT 1 FROM tickets WHERE status > $1",
  "SELECT coalesce(status, $1) FROM tickets",
  "UPDATE tickets SET status = DEFAULT WHERE id = $1",
  "SELECT DISTINCT status FROM tickets ORDER BY 1",
  "SELECT jsonb_build_object($1::text, status) FROM tickets",
  // An array of the enum (a driver parses it as one string), a value outside
  // the set, a whole-row comparison, a text array.
  "SELECT array_agg(status) FROM tickets",
  "SELECT 1 FROM tickets WHERE status = 'lost'",
  "SELECT 1 FROM tickets WHERE status IN ('shipped', 'lost')",
  "SELECT string_agg(status, ',') FROM tickets",
  "SELECT 1 FROM tickets WHERE status = ANY (ARRAY[$1, $2]::text[])",
  "SELECT count(*) FILTER (WHERE status = $1) FROM tickets",
];
