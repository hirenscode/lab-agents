CREATE TABLE file_update_grants (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  agent_id INTEGER NOT NULL,
  mount_id TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (owner_id, agent_id, mount_id, relative_path),
  FOREIGN KEY (agent_id, owner_id) REFERENCES agents(id, owner_id)
) STRICT;

ALTER TABLE approvals ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1));

CREATE INDEX runs_owner_approval ON runs(owner_id, id) WHERE state='awaiting_approval';
