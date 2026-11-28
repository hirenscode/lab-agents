CREATE TABLE agent_written_files (
  mount_id TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  agent_id INTEGER NOT NULL,
  owner_id INTEGER NOT NULL,
  marker_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (mount_id, relative_path),
  FOREIGN KEY (agent_id, owner_id) REFERENCES agents(id, owner_id)
) STRICT;
