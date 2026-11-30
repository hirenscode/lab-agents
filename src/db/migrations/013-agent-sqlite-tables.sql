CREATE TABLE agent_sqlite_tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  schema_json TEXT NOT NULL CHECK (json_valid(schema_json)),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX agent_sqlite_tables_owner ON agent_sqlite_tables(owner_id, name);
