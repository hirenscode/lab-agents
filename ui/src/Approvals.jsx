import React, { useState } from "react";
import { Button, Card, Empty, ErrorText, Heading, Status } from "./common.jsx";

export function ApprovalCard({ approval, runId, agentName, pending, busy, update, compact = false }) {
  const [allowFutureUpdates, setAllowFutureUpdates] = useState(false);
  const { proposal } = approval;
  const path = `/runs/${runId}/approvals/${approval.id}`;
  const fileMove = proposal.kind === "quarantine";
  const fileWrite = proposal.kind === "file_write";
  const newDecision = pending && approval.status === "pending";
  const preview = !fileMove && <>
    {proposal.previous && <details>
      <summary>Previous text</summary>
      <pre className="proposal-text">{proposal.previous.content}</pre>
    </details>}
    <pre className="proposal-text">{proposal.content}</pre>
  </>;
  return <Card className="panel approval">
    <div className="card-top">
      <h2>{pending ? "Approval required" : "Approval"}</h2>
      <Status state={pending ? "awaiting_approval" : "idle"}>
        {approval.restored ? "Restored" : approval.automatic ? "Standing approval" : approval.status}
      </Status>
    </div>
    {agentName && <p className="muted"><a href={`#runs/${runId}`}>{agentName} · Run #{runId}</a></p>}
    {fileMove ? <><p>Move <strong>{proposal.path}</strong> to quarantine.</p>
      {proposal.keep && <p className="muted">Keep {proposal.keep.path}</p>}</> : fileWrite
      ? <p>{proposal.previous ? "Update" : "Create"} <strong>{[proposal.scope.mountId, proposal.scope.folder, proposal.path].filter(Boolean).join("/")}</strong>.</p>
      : <p>{["memory", "learning"].includes(proposal.name) ? "Add to" : "Update"} <strong>{proposal.name}.md</strong>{proposal.source === "web" && " from web reference data"}.</p>}
    {preview && (compact ? <details><summary>Review proposed text</summary>{preview}</details> : preview)}
    <ErrorText message={approval.error} />
    {newDecision && fileWrite && <label className="checkbox">
      <input type="checkbox" checked={allowFutureUpdates} disabled={busy}
        onChange={(event) => setAllowFutureUpdates(event.target.checked)} />
      Allow this agent to update this file in the future
    </label>}
    {pending && <div className="actions">
      {approval.status !== "rejected" && <Button variant="primary" disabled={busy}
        onClick={() => update(path, { decision: "approved", ...(allowFutureUpdates && newDecision && { allowFutureUpdates }) })}>
        {approval.status === "approved" ? "Retry approved action" : allowFutureUpdates ? "Approve and allow future updates" : "Approve"}
      </Button>}
      {approval.status !== "approved" && <Button disabled={busy} onClick={() => update(path, { decision: "rejected" })}>
        {approval.status === "rejected" ? "Finish rejecting" : "Reject"}
      </Button>}
    </div>}
    {!pending && fileMove && approval.status === "approved" && !approval.restored &&
      <Button disabled={busy} onClick={() => update(path + "/restore")}>Restore original file</Button>}
  </Card>;
}

export function PendingApproval({ approval, api, refresh, compact }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide(path, body) {
    setBusy(true);
    setError("");
    try {
      await api(path, { method: "POST", body });
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <div className="stack">
    <ErrorText message={error} />
    <ApprovalCard approval={approval} runId={approval.runId} agentName={approval.agentName} pending
      busy={busy} update={decide} compact={compact} />
  </div>;
}

export function ApprovalInbox({ inbox, api, refresh }) {
  const [revoking, setRevoking] = useState(null);
  const [error, setError] = useState("");
  async function revoke(id) {
    setRevoking(id);
    setError("");
    try {
      await api(`/approvals/standing/${id}`, { method: "DELETE" });
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setRevoking(null); }
  }
  return <>
    <Heading title="Approval inbox" />
    <div className="stack">
      {inbox.pending.length ? inbox.pending.map((approval) =>
        <PendingApproval key={approval.id} approval={approval} api={api} refresh={refresh} />)
        : <Card className="panel"><Empty title="No approvals waiting" /></Card>}
      {inbox.standing.length > 0 && <Card className="panel">
        <h2>Standing file approvals</h2>
        <ErrorText message={error} />
        <ul className="approval-grants">
          {inbox.standing.map((grant) => <li className="list-row" key={grant.id}>
            <div><strong>{grant.agentName}</strong><div>{grant.mountId}/{grant.path}</div></div>
            <Button disabled={revoking !== null} onClick={() => revoke(grant.id)}>Revoke</Button>
          </li>)}
        </ul>
      </Card>}
    </div>
  </>;
}
