import { listFileUpdateGrants } from "../safety/file-update-grants.mjs";

export function createApprovalInbox(database) {
  const pending = database.prepare(`
    SELECT p.id,p.status,p.proposal_json,r.id AS runId,a.name AS agentName,r.error,
      coalesce(json_extract(root.resume_json,'$.followUp.rootRunId'),
        json_extract(root.resume_json,'$.followUp.sourceRunId'),root.id) AS chatRunId
    FROM runs r JOIN agents a ON a.id=r.agent_id
    JOIN approvals p ON p.run_id=r.id AND p.id=json_extract(r.resume_json,'$.approvalId')
    LEFT JOIN agent_messages m ON m.child_run_id=r.id
    JOIN runs root ON root.id=coalesce(m.root_run_id,r.id)
    WHERE r.owner_id=? AND r.state='awaiting_approval' AND p.status IN ('pending','approved','rejected')
    ORDER BY p.id
  `);
  return (userId) => ({
    pending: pending.all(userId).map(({ proposal_json, ...row }) => ({ ...row, proposal: JSON.parse(proposal_json) })),
    standing: listFileUpdateGrants(database, userId),
  });
}
