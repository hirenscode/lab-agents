import React, { useState } from "react";
import { Checkbox } from "@hirenscode/hexagon-ui";
import { Button, Card, Details, Empty, ErrorText, Heading, Status, Link } from "./common.jsx";

function LedgerPreview({ ledger, transaction }) {
  const { occurredOn, amountMinor, currency, description, category, reference } = transaction;
  const format = new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "code" });
  const displayAmount = format.format(amountMinor / 10 ** format.resolvedOptions().maximumFractionDigits);
  return <>
    <p>Record a transaction in <strong>{ledger}</strong>.</p>
    <dl className="ledger-preview">
      <dt>Date</dt><dd><time dateTime={occurredOn}>{occurredOn}</time></dd>
      <dt>Amount</dt><dd>{displayAmount}</dd>
      <dt>Description</dt><dd>{description}</dd>
      {category && <><dt>Category</dt><dd>{category}</dd></>}
      {reference && <><dt>Reference</dt><dd>{reference}</dd></>}
    </dl>
  </>;
}

function SqlitePreview({ proposal }) {
  if (proposal.kind === "sqlite_create_table") return <>
    <p>Create SQLite table <strong>{proposal.schema.name}</strong>.</p>
    <pre className="proposal-text">{proposal.sql}</pre>
  </>;
  if (proposal.kind === "sqlite_drop_table") {
    return <p>Permanently drop SQLite table <strong>{proposal.tableName}</strong> and delete {proposal.rowCount}
      {proposal.rowCount === 1 ? " row" : " rows"}.</p>;
  }
  const { operation, tableName, rowId, previous, values } = proposal;
  const action = { insert: "Insert a row", update: "Update row", delete: "Delete row" }[operation];
  return <>
    <p>{action}{rowId !== undefined && " " + rowId} in <strong>{tableName}</strong>.</p>
    {previous && <><h3>Current values</h3><pre className="proposal-text">{JSON.stringify(previous, null, 2)}</pre></>}
    {operation !== "delete" && <><h3>{operation === "insert" ? "New row" : "Proposed values"}</h3>
      <pre className="proposal-text">{JSON.stringify(values, null, 2)}</pre></>}
  </>;
}

export function ApprovalCard({ approval, runId, agentName, pending, busy, update, compact = false }) {
  const [allowFutureUpdates, setAllowFutureUpdates] = useState(false);
  const { proposal } = approval;
  const path = `/runs/${runId}/approvals/${approval.id}`;
  const fileMove = proposal.kind === "quarantine";
  const fileWrite = proposal.kind === "file_write";
  const ledgerEntry = proposal.kind === "ledger_transaction";
  const sqliteChange = ["sqlite_create_table", "sqlite_drop_table", "sqlite_change_row"].includes(proposal.kind);
  const sqliteDrop = proposal.kind === "sqlite_drop_table";
  const newDecision = pending && approval.status === "pending";
  const preview = !fileMove && !ledgerEntry && !sqliteChange && <>
    {proposal.previous && <Details title="Previous text"><pre className="proposal-text">{proposal.previous.content}</pre></Details>}
    <pre className="proposal-text">{proposal.content}</pre>
  </>;
  return <Card className="panel approval">
    <div className="card-top">
      <h2>{pending ? "Approval required" : "Approval"}</h2>
      <Status state={pending ? "awaiting_approval" : "idle"}>
        {approval.restored ? "Restored" : approval.automatic ? "Standing approval" : approval.status}
      </Status>
    </div>
    {agentName && <p className="muted"><Link href={`#runs/${runId}`}>{agentName} · Run #{runId}</Link></p>}
    {sqliteChange ? <SqlitePreview proposal={proposal} />
      : ledgerEntry ? <LedgerPreview ledger={proposal.ledger} transaction={proposal.transaction} /> : fileMove ? <><p>Move <strong>{proposal.path}</strong> to quarantine.</p>
      {proposal.keep && <p className="muted">Keep {proposal.keep.path}</p>}</> : fileWrite
      ? <p>{proposal.previous ? "Update" : "Create"} <strong>{[proposal.scope.mountId, proposal.scope.folder, proposal.path].filter(Boolean).join("/")}</strong>.</p>
      : <p>{["memory", "learning"].includes(proposal.name) ? "Add to" : "Update"} <strong>{proposal.name}.md</strong>{proposal.source === "web" && " from web reference data"}.</p>}
    {preview && (compact ? <Details title="Review proposed text">{preview}</Details> : preview)}
    <ErrorText message={approval.error} />
    {newDecision && fileWrite && <Checkbox className="checkbox" label="Allow this agent to update this file in the future"
      checked={allowFutureUpdates} disabled={busy} onChange={(event) => setAllowFutureUpdates(event.target.checked)} />}
    {pending && <div className="actions">
      {approval.status !== "rejected" && <Button variant={sqliteDrop || proposal.operation === "delete" ? "danger" : "primary"} disabled={busy}
        onClick={() => update(path, { decision: "approved", ...(allowFutureUpdates && newDecision && { allowFutureUpdates }) })}>
        {approval.status === "approved" ? "Retry approved action" : allowFutureUpdates ? "Approve and allow future updates" : sqliteDrop ? "Approve table drop" : "Approve"}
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
