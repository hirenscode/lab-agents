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

function TradePreview({ ledger, trade }) {
  const { tradedAt, tradeId, platform, assetClass, instrument, currency, side, quantity, unitPrice, fee, feeCurrency, totalAmount } = trade;
  return <>
    <p>Record an investment trade in <strong>{ledger}</strong>.</p>
    <dl className="ledger-preview">
      <dt>Trade date and time</dt><dd><time dateTime={tradedAt.replace(" ", "T")}>{tradedAt}</time></dd>
      {tradeId && <><dt>Trade ID</dt><dd>{tradeId}</dd></>}
      <dt>Platform</dt><dd>{platform}</dd>
      <dt>Asset class</dt><dd>{assetClass}</dd>
      <dt>Instrument</dt><dd>{instrument}</dd>
      <dt>Side</dt><dd>{side}</dd>
      <dt>Quantity</dt><dd>{quantity}</dd>
      <dt>Unit price</dt><dd>{unitPrice} {currency}</dd>
      <dt>Fee</dt><dd>{fee} {feeCurrency}</dd>
      <dt>Reported total</dt><dd>{totalAmount} {currency}</dd>
    </dl>
  </>;
}

export function ApprovalCard({ approval, runId, agentName, pending, busy, update, compact = false }) {
  const [allowFutureUpdates, setAllowFutureUpdates] = useState(false);
  const { proposal } = approval;
  const path = `/runs/${runId}/approvals/${approval.id}`;
  const fileMove = proposal.kind === "quarantine";
  const fileWrite = proposal.kind === "file_write";
  const ledgerEntry = proposal.kind === "ledger_transaction";
  const tradeEntry = proposal.kind === "investment_trade";
  const newDecision = pending && approval.status === "pending";
  const preview = !fileMove && !ledgerEntry && !tradeEntry && <>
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
    {tradeEntry ? <TradePreview ledger={proposal.ledger} trade={proposal.trade} />
      : ledgerEntry ? <LedgerPreview ledger={proposal.ledger} transaction={proposal.transaction} /> : fileMove ? <><p>Move <strong>{proposal.path}</strong> to quarantine.</p>
      {proposal.keep && <p className="muted">Keep {proposal.keep.path}</p>}</> : fileWrite
      ? <p>{proposal.previous ? "Update" : "Create"} <strong>{[proposal.scope.mountId, proposal.scope.folder, proposal.path].filter(Boolean).join("/")}</strong>.</p>
      : <p>{["memory", "learning"].includes(proposal.name) ? "Add to" : "Update"} <strong>{proposal.name}.md</strong>{proposal.source === "web" && " from web reference data"}.</p>}
    {preview && (compact ? <Details title="Review proposed text">{preview}</Details> : preview)}
    <ErrorText message={approval.error} />
    {newDecision && fileWrite && <Checkbox className="checkbox" label="Allow this agent to update this file in the future"
      checked={allowFutureUpdates} disabled={busy} onChange={(event) => setAllowFutureUpdates(event.target.checked)} />}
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
