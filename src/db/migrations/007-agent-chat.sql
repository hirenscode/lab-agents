CREATE TABLE agent_chat_turns (
  run_id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  agent_id INTEGER NOT NULL,
  FOREIGN KEY (run_id, owner_id) REFERENCES runs(id, owner_id),
  FOREIGN KEY (agent_id, owner_id) REFERENCES agents(id, owner_id)
) STRICT;
CREATE INDEX agent_chat_turns_thread ON agent_chat_turns(owner_id, agent_id, run_id);
