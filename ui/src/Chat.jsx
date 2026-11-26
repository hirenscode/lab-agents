import React, { useEffect, useRef, useState } from "react";
import { Button, Card, Empty, ErrorText, Field, Heading, Status } from "./common.jsx";
import { MarkdownAnswer } from "./log-output.mjs";
import { activeStates, agentAwareTrigger, runLabels } from "./model.mjs";

const chatDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

function ChatTime({ value }) {
  return value ? <time className="chat-time" dateTime={value}>{chatDateTime.format(new Date(value))}</time> : null;
}

export function AgentChat({ agent, api, data, go }) {
  const [turns, setTurns] = useState(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const list = useRef(null);
  const version = useRef(0);
  const id = agent?.id;
  const latest = turns?.at(-1);
  const pending = activeStates.has(latest?.state);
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
  }, [latest?.id, latest?.reply]);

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

  return <>
    <Heading title={agent ? `Chat with ${agent.name}` : "Chat"}
      action={agent && <a href={`#agents/${agent.id}/edit`}>Agent settings</a>} />
    <div className="chat-shell stack">
      <Card className="panel chat-controls">
        <Field label="Agent"><select value={id ?? ""} onChange={(event) =>
          go(event.target.value ? `chat/${event.target.value}` : "chat")}>
          <option value="">Choose an agent</option>
          {data.agents.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select></Field>
        {teammates.length > 0 && <p className="muted">Team · {teammates.map(({ name }) => name).join(", ")}</p>}
      </Card>
      {!id ? <Card><Empty title="Choose an agent to message" action={!data.agents.length &&
        <Button variant="primary" onClick={() => go("agents/new")}>Create an agent</Button>} /></Card> : <>
        <ErrorText message={error} />
        {turns === null ? <p role="status">Loading chat…</p> : <Card className="panel chat-panel">
          {turns.length ? <ol className="chat-thread" aria-label="Chat messages" ref={list}>
            {turns.map((turn) => <li key={turn.id}>
              <div className="chat-message human-message">
                <div className="chat-meta"><strong>You</strong><ChatTime value={turn.sentAt} /></div>
                <p>{turn.message}</p>
              </div>
              <div className="chat-message">
                <div className="chat-meta"><strong>{agent.name}</strong>
                  <ChatTime value={turn.repliedAt} />
                  <a href={`#runs/${turn.id}`}>Run log</a>
                  {turn.state !== "done" && <Status state={turn.state} />}</div>
                {turn.delegations.map((delegation) => <p className="chat-delegation" key={delegation.id}>
                  {delegation.mode === "task" ? "Delegated to " : "Asked "}
                  <a href={`#runs/${delegation.id}`}>{delegation.name}</a>
                  {delegation.state === "awaiting_approval" && ` · ${runLabels[delegation.state]}`}
                </p>)}
                {turn.reply ? <MarkdownAnswer text={turn.reply} label={`Reply from ${agent.name}`} />
                  : turn.error ? <p className="muted">{turn.error}</p>
                    : turn.state === "done" && <p className="muted">This run finished without a reply.</p>}
              </div>
            </li>)}
          </ol> : <p className="muted">Send a message to start the conversation.</p>}
          <form className="chat-composer" onSubmit={send}>
            <Field label="Message"><textarea rows="3" maxLength={4000} value={draft}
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
