ALTER TABLE runs ADD COLUMN outcome TEXT CHECK (outcome IS NULL OR outcome IN (
  'completed', 'proposed', 'awaiting_approval', 'answered', 'no_action',
  'blocked', 'unverified_claim', 'partial', 'failed', 'skipped'
));

CREATE TABLE run_effects (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES runs(id),
  approval_id INTEGER REFERENCES approvals(id),
  tool_instance_id INTEGER REFERENCES tool_instances(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'applied', 'verified', 'rejected', 'failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  verified_at TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json))
) STRICT;

CREATE INDEX run_effects_run ON run_effects(run_id, id);
CREATE UNIQUE INDEX run_effects_approval ON run_effects(approval_id) WHERE approval_id IS NOT NULL;

UPDATE runs SET outcome = 'awaiting_approval' WHERE state = 'awaiting_approval';
UPDATE runs SET outcome = 'failed' WHERE state = 'failed';
UPDATE runs SET outcome = 'completed'
  WHERE state = 'done' AND EXISTS (SELECT 1 FROM approvals a WHERE a.run_id = runs.id AND a.status = 'approved')
    AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.run_id = runs.id AND a.status != 'approved');
UPDATE runs SET outcome = 'answered'
  WHERE state = 'done' AND outcome IS NULL
    AND EXISTS (SELECT 1 FROM agent_messages m WHERE m.child_run_id = runs.id AND m.mode = 'question');
UPDATE runs SET outcome = 'no_action'
  WHERE state = 'done' AND outcome IS NULL
    AND EXISTS (SELECT 1 FROM agent_messages m WHERE m.child_run_id = runs.id AND m.mode = 'task')
    AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.run_id = runs.id AND a.status = 'approved');
