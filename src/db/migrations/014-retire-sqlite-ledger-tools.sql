INSERT INTO run_events (run_id, ts, kind, payload_json)
SELECT r.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'failed',
  json_object('error', 'The legacy SQLite ledger tool was retired. Choose a managed SQLite table and start a new run.')
FROM runs r JOIN approvals a ON a.run_id=r.id AND a.id=json_extract(r.resume_json,'$.approvalId')
WHERE r.state='awaiting_approval' AND json_extract(a.proposal_json,'$.kind')='ledger_transaction';

UPDATE runs
SET state='failed', ended_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  error='The legacy SQLite ledger tool was retired. Choose a managed SQLite table and start a new run.'
WHERE state='awaiting_approval' AND EXISTS (
  SELECT 1 FROM approvals a WHERE a.run_id=runs.id AND a.id=json_extract(runs.resume_json,'$.approvalId')
    AND json_extract(a.proposal_json,'$.kind')='ledger_transaction'
);

UPDATE approvals
SET status='rejected', decided_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status='pending' AND json_extract(proposal_json,'$.kind')='ledger_transaction';

DELETE FROM agent_tools WHERE tool_instance_id IN (
  SELECT id FROM tool_instances WHERE type IN ('sqlite_ledger','sqlite_ledger_reader')
);
DELETE FROM tool_instances WHERE type IN ('sqlite_ledger','sqlite_ledger_reader');
