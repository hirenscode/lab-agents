import React, { useEffect, useRef, useState } from "react";
import { TextArea } from "@hirenscode/hexagon-ui";
import { PendingApproval } from "./Approvals.jsx";
import { Button, Card, Choice, Empty, ErrorText, Field, Heading, ReceiptChip, Status, Warning, Loading, Link } from "./common.jsx";
import { MarkdownAnswer } from "./log-output.mjs";
import { activeStates, agentAwareTrigger, chatOutcomeWarning, outcomeLabels, runLabels } from "./model.mjs";

const chatDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

function ChatTime({ value }) {
  return value ? <time className="chat-time" dateTime={value}>{chatDateTime.format(new Date(value))}</time> : null;
}

function FollowUp({ reminder, cancel, cancelling }) {
  const awaiting = reminder.state === "scheduled";
  return <div className="chat-message">
    <div className="chat-meta">
      <strong>{awaiting ? "Follow-up scheduled" : "Follow-up"}</strong>
      <ChatTime value={reminder.repliedAt ?? reminder.runAt} />
      {!awaiting && <Status state={reminder.state}>{runLabels[reminder.state] ?? "Cancelled"}</Status>}
      {reminder.runId && <Link href={`#runs/${reminder.runId}`}>Follow-up run log</Link>}
    </div>
    <p>{reminder.task}</p>
    {awaiting && <Button variant="plain" disabled={cancelling} onClick={cancel}>Cancel follow-up</Button>}
    {reminder.reply && <MarkdownAnswer text={reminder.reply} label="Follow-up reply" />}
    {reminder.error && <p className="muted">{reminder.error}</p>}
  </div>;
}

export function AgentChat({ agent, api, data, go, inbox, refreshApprovals }) {
  const [turns, setTurns] = useState(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [cancelling, setCancelling] = useState(null);
  const list = useRef(null);
  const version = useRef(0);
  const id = agent?.id;
  const latest = turns?.at(-1);
  const pending = activeStates.has(latest?.state);
  const turnIds = new Set(turns?.map(({ id }) => id));
  const approvals = inbox?.pending ?? [];
  const chatApprovals = approvals.filter(({ chatRunId }) => turnIds.has(chatRunId));
  const otherApprovals = approvals.length - chatApprovals.length;
  const visibleApprovalIds = chatApprovals.map(({ id }) => id).join(",");
  const teammates = (agent?.config.teamIds ?? []).map((member) => data.agents.find(({ id }) => id === member))
    .filter((member) => member && agentAwareTrigger(data.triggers[member.id])?.enabled);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let timer;
    async function load() {
      const stamp = version.current;
      try {
        const snapshot = await api(`/agents/${id}/chat`, { signal: controller.signal });
        if (!controller.signal.aborted && stamp === version.current) setTurns(snapshot);
      } catch (err) {
        if (!controller.signal.aborted && stamp === version.current) setError(err.message);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 1500);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, api]);

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [latest?.id, latest?.reply, latest?.reminders?.map(({ reply, state }) => reply + state).join("\0"), visibleApprovalIds]);

  async function send(event) {
    event.preventDefault();
    if (pending || sending || !draft.trim()) return;
    setSending(true);
    setError("");
    try {
      const turn = await api(`/agents/${id}/chat`, { method: "POST", body: { message: draft } });
      version.current++;
      setTurns((current) => current.some(({ id }) => id === turn.id) ? current : [...current, turn]);
      setDraft("");
    } catch (err) { setError(err.message); }
    finally { setSending(false); }
  }

  async function cancelFollowUp(triggerId) {
    setCancelling(triggerId);
    setError("");
    try {
      await api(`/agents/${id}/triggers/${triggerId}`, { method: "DELETE" });
      version.current++;
      setTurns((current) => current.map((turn) => turn.reminders?.some((item) => item.triggerId === triggerId)
        ? { ...turn, reminders: turn.reminders.map((item) => item.triggerId === triggerId ? { ...item, state: "cancelled" } : item) } : turn));
    } catch (err) { setError(err.message); }
    finally { setCancelling(null); }
  }

  return <>
    <Heading title={agent ? `Chat with ${agent.name}` : "Chat"}
      action={agent && <><Link href={`#agents/${agent.id}/queue`}>Task queue</Link>
        <Link href={`#agents/${agent.id}/edit`}>Agent settings</Link></>} />
    <div className="chat-shell stack">
      <Card className="panel chat-controls">
        <Field label="Agent"><Choice value={id} onChange={(value) => go(`chat/${value}`)} placeholder="Choose an agent"
          options={data.agents.map(({ id, name }) => ({ value: id, label: name }))} /></Field>
        {teammates.length > 0 && <p className="muted">Team · {teammates.map(({ name }) => name).join(", ")}</p>}
      </Card>
      {otherApprovals > 0 && <Card className="panel">
        <p role="status"><Link href="#approvals">{otherApprovals} {otherApprovals === 1 ? "approval waiting" : "approvals waiting"} in Inbox</Link></p>
      </Card>}
      {!id ? <Card><Empty title="Choose an agent to message" action={!data.agents.length &&
        <Button variant="primary" onClick={() => go("agents/new")}>Create an agent</Button>} /></Card> : <>
        <ErrorText message={error} />
        {turns === null ? <Loading>Loading chat…</Loading> : <Card className="panel chat-panel">
          {turns.length ? <ol className="chat-thread" aria-label="Chat messages" ref={list}>
            {turns.map((turn) => <li key={turn.id}>
              <div className="chat-message human-message">
                <div className="chat-meta"><strong>You</strong><ChatTime value={turn.sentAt} /></div>
                <p>{turn.message}</p>
              </div>
              <div className="chat-message">
                <div className="chat-meta"><strong>{agent.name}</strong>
                  <ChatTime value={turn.repliedAt} />
                  <Link href={`#runs/${turn.id}`}>Run log</Link>
                  {turn.state !== "done" && <Status state={turn.state} />}</div>
                {turn.delegations.map((delegation) => <p className="chat-delegation" key={delegation.id}>
                  {delegation.mode === "task" ? "Delegated to " : "Asked "}
                  <Link href={`#runs/${delegation.id}`}>{delegation.name}</Link>
                  {delegation.state === "awaiting_approval" && ` · ${runLabels[delegation.state]}`}
                  {delegation.mode === "task" && delegation.state === "done" && delegation.outcome && ` · ${outcomeLabels[delegation.outcome] ?? delegation.outcome}`}
                </p>)}
                {turn.effects?.some(({ status }) => status === "applied" || status === "verified") && <div className="chat-receipts" aria-label="Verified receipts">
                  {turn.effects.filter(({ status }) => status === "applied" || status === "verified").map((effect) =>
                    <ReceiptChip key={effect.id} effect={effect} />)}
                </div>}
                {turn.state === "done" && <Warning message={chatOutcomeWarning(turn.outcome)} />}
                {turn.reply ? <MarkdownAnswer text={turn.reply} label={`Reply from ${agent.name}`} />
                  : turn.error ? <p className="muted">{turn.error}</p>
                    : turn.state === "done" && <p className="muted">This run finished without a reply.</p>}
              </div>
              {chatApprovals.filter(({ chatRunId }) => chatRunId === turn.id).map((approval) =>
                <PendingApproval key={approval.id} approval={approval} api={api} refresh={refreshApprovals} compact />)}
              {turn.reminders?.map((item) => <FollowUp key={item.triggerId} reminder={item} cancelling={cancelling !== null}
                cancel={() => cancelFollowUp(item.triggerId)} />)}
            </li>)}
          </ol> : <p className="muted">Send a message to start the conversation.</p>}
          <form className="chat-composer" onSubmit={send}>
            <Field label="Message"><TextArea rows="3" maxLength={4000} value={draft}
              onChange={(event) => setDraft(event.target.value)} required /></Field>
            <Button type="submit" variant="primary" disabled={sending || pending || !draft.trim()}>
              {sending ? "Sending…" : "Send"}
            </Button>
          </form>
        </Card>}
      </>}
    </div>
  </>;
}
