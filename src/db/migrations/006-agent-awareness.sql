CREATE TABLE triggers_next (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agents(id),
  kind TEXT NOT NULL CHECK (kind IN ('once', 'schedule', 'interval', 'file_appears', 'manual', 'agent_aware')),
  spec_json TEXT NOT NULL CHECK (json_valid(spec_json)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  next_run_at TEXT,
  cursor_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(cursor_json))
) STRICT;
INSERT INTO triggers_next SELECT id, agent_id, kind, spec_json, enabled, next_run_at, cursor_json FROM triggers;
DROP TABLE triggers;
ALTER TABLE triggers_next RENAME TO triggers;
CREATE INDEX triggers_due ON triggers(enabled, next_run_at);
CREATE UNIQUE INDEX agent_aware_trigger ON triggers(agent_id) WHERE kind = 'agent_aware';

CREATE TABLE runs_next (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  owner_id INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'running', 'waiting_for_brain', 'waiting_for_agent', 'awaiting_approval', 'done', 'failed', 'killed')),
  started_at TEXT,
  ended_at TEXT,
  brain_id INTEGER REFERENCES brains(id),
  step INTEGER NOT NULL DEFAULT 0 CHECK (step >= 0),
  tokens_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tokens_json)),
  error TEXT,
  created_at TEXT,
  task TEXT NOT NULL DEFAULT '',
  resume_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(resume_json)),
  trigger_id INTEGER REFERENCES triggers(id) ON DELETE SET NULL,
  occurrence TEXT,
  FOREIGN KEY (agent_id, owner_id) REFERENCES agents(id, owner_id),
  UNIQUE (id, owner_id)
) STRICT;
INSERT INTO runs_next
  SELECT id, agent_id, owner_id, state, started_at, ended_at, brain_id, step, tokens_json, error,
    created_at, task, resume_json, trigger_id, occurrence FROM runs;
DROP TABLE runs;
ALTER TABLE runs_next RENAME TO runs;
CREATE INDEX runs_owner_agent ON runs(owner_id, agent_id, id);
CREATE UNIQUE INDEX runs_occurrence ON runs(trigger_id, occurrence) WHERE trigger_id IS NOT NULL;

CREATE TABLE agent_message_workflows (
  root_run_id INTEGER PRIMARY KEY REFERENCES runs(id),
  web_access INTEGER NOT NULL CHECK (web_access IN (0, 1)),
  file_changes INTEGER NOT NULL CHECK (file_changes IN (0, 1)),
  CHECK (web_access + file_changes <= 1)
) STRICT;

CREATE TABLE agent_messages (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  root_run_id INTEGER NOT NULL REFERENCES agent_message_workflows(root_run_id),
  parent_run_id INTEGER NOT NULL,
  child_run_id INTEGER NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('question', 'task')),
  input_web INTEGER NOT NULL CHECK (input_web IN (0, 1)),
  CHECK (root_run_id <= parent_run_id AND parent_run_id < child_run_id),
  FOREIGN KEY (root_run_id, owner_id) REFERENCES runs(id, owner_id),
  FOREIGN KEY (parent_run_id, owner_id) REFERENCES runs(id, owner_id),
  FOREIGN KEY (child_run_id, owner_id) REFERENCES runs(id, owner_id)
) STRICT;
CREATE INDEX agent_messages_root ON agent_messages(root_run_id);
CREATE INDEX agent_messages_parent ON agent_messages(parent_run_id);
