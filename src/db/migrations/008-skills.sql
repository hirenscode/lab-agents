CREATE TABLE skills (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 240),
  instructions TEXT NOT NULL CHECK (length(instructions) BETWEEN 1 AND 3000),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  UNIQUE (id, owner_id)
) STRICT;
CREATE INDEX skills_owner ON skills(owner_id, archived, name COLLATE NOCASE);

CREATE TABLE agent_skills (
  agent_id INTEGER NOT NULL,
  skill_id INTEGER NOT NULL,
  owner_id INTEGER NOT NULL,
  PRIMARY KEY (agent_id, skill_id),
  FOREIGN KEY (agent_id, owner_id) REFERENCES agents(id, owner_id),
  FOREIGN KEY (skill_id, owner_id) REFERENCES skills(id, owner_id)
) STRICT;
