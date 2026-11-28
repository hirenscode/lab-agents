import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button, Card, Empty, ErrorText, Heading, Status } from "./common.jsx";
import { activeStates, completedStates, formatDate, runLabels } from "./model.mjs";
import { LogOutput, MarkdownAnswer } from "./log-output.mjs";
import { appendLogEvent, filterLog, logFilters } from "./run-log.mjs";

const logLabels = {
  delta: "Response", weather_data: "Weather source", web_search_data: "Search source", agent_message: "Message sent",
  reminder_scheduled: "Follow-up scheduled",
  agent_received: "Message received", agent_reply: "Agent reply", agent_message_denied: "Delegation blocked",
};

function eventText(event, archiveSourceId) {
  const payload = event.payload;
  if (event.kind === "weather_data") return <>
    Weather by <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>
    {" · Location data by "}<a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a>
  </>;
  if (event.kind === "web_search_data") return <a href="https://search.brave.com/" target="_blank" rel="noreferrer">Brave Search</a>;
  if (event.kind === "reminder_scheduled" && typeof payload.runAt === "string" && Number.isFinite(Date.parse(payload.runAt))) {
    return [formatDate(payload.runAt), typeof payload.task === "string" && payload.task].filter(Boolean).join(" · ");
  }
  if (event.kind === "delta" || (event.kind === "done" && payload.result)) return <LogOutput event={event} />;
  if (["agent_message", "agent_received", "agent_reply", "waiting_for_agent"].includes(event.kind) && payload.runId) {
    return <>{archiveSourceId ? <>{payload.agentName} · Source run #{payload.runId}</>
      : <a href={`#runs/${payload.runId}`}>{payload.agentName} · Run #{payload.runId}</a>}
      {payload.mode && ` · ${payload.mode === "task" ? "Delegated task" : "Question"}`}
      {payload.state && ` · ${runLabels[payload.state]}`}
    </>;
  }
  if (event.kind === "tool_call") return payload.tool;
  if (event.kind === "agent_message_denied") return [payload.tool, payload.error].filter(Boolean).join(" · ");
  if (event.kind === "progress") return [payload.phase, `${payload.scanned ?? 0} scanned`,
    payload.hashed !== undefined && `${payload.hashed} hashed`].filter(Boolean).join(" · ");
  if (payload.error) return payload.error;
  if (payload.skipped) return "Skipped because the brain was unavailable";
  if (payload.model) return payload.model;
  if (payload.approvalId) return `Approval #${payload.approvalId}`;
  if (payload.position) return `Queue position ${payload.position}`;
  return "";
}

export function RunView({ id, api, data, refresh }) {
  const [run, setRun] = useState(null);
  const [events, setEvents] = useState([]);
  const [frozen, setFrozen] = useState(null);
  const [filter, setFilter] = useState("key");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const recent = useRef(0);
  const log = frozen ?? events;
  const shown = useMemo(() => filterLog(log, filter), [log, filter]);
  const agent = run && data.agents.find((entry) => entry.id === run.agent_id);
  const brain = run && data.brains.find((entry) => entry.id === run.brain_id);

  useEffect(() => {
    let live = true;
    const source = new EventSource(`/api/runs/${id}/stream`);
    let request = 0;
    const update = async () => {
      const version = ++request;
      try {
        const snapshot = await api(`/runs/${id}`);
        if (live && version === request) setRun(snapshot);
      } catch (err) {
        if (live && version === request) setError(err.message);
      }
    };
    const receive = (message) => {
      try {
        const event = JSON.parse(message.data);
        if (!live || recent.current >= event.id) return;
        recent.current = event.id;
        setEvents((previous) => appendLogEvent(previous, event));
        if (event.kind !== "delta" && event.kind !== "progress") void update();
        if (completedStates.has(event.kind)) source.close();
      } catch {}
    };
    source.addEventListener("run", receive);
    source.onerror = () => { if (live) void update(); };
    void update();
    const timer = setInterval(() => { setClock(Date.now()); }, 1000);
    return () => { live = false; source.close(); clearInterval(timer); };
  }, [api, id]);

  async function update(path, body) {
    setBusy(true);
    setError("");
    try {
      await api(path, { method: "POST", body });
      setRun(await api(`/runs/${id}`));
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  if (!run) return <><Heading title="Run" back={{ href: "#agents", label: "Agents" }} />
    <ErrorText message={error} />{!error && <p role="status">Loading run…</p>}</>;
  const steps = agent?.config.energy?.maxSteps ?? 12;
  const limit = agent?.config.energy?.maxSeconds ?? 300;
  const maxTokens = agent?.config.energy?.maxTokens ?? 16000;
  const elapsed = run.started_at ? Math.max(0, Math.floor(((run.ended_at ? Date.parse(run.ended_at) : clock)
    - Date.parse(run.started_at)) / 1000)) : 0;
  const tokens = (run.tokens?.prompt ?? 0) + (run.tokens?.output ?? 0);

  return <>
    <Heading title={agent?.name ?? `Run #${run.id}`} back={{ href: "#agents", label: "Agents" }}
      description={[`Run #${run.id}`, run.archiveSourceId && `Imported from run #${run.archiveSourceId}`,
        run.started_at && `Started ${formatDate(run.started_at)}`, brain?.name].filter(Boolean).join(" · ")}
      action={<><Status state={run.state} />
        <Button onClick={() => setFrozen(frozen ? null : events)}>{frozen ? "Resume log" : "Pause log"}</Button>
        {activeStates.has(run.state) && <Button variant="danger" disabled={busy}
          onClick={() => update(`/runs/${id}/kill`)}>Kill run</Button>}</>} />
    <ErrorText message={error || run.error} />
    <div className="run-grid">
      <div className="stack">
        {run.conversation?.length > 0 && <Conversation run={run} />}
        <Card className="panel log-panel">
          <div className="card-top log-header">
            <h2>Live log</h2>
            <div className="log-controls">
              {frozen && <Status state="idle">Paused</Status>}
              <label className="log-filter">Show
                <select aria-label="Log filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  {Object.entries(logFilters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </div>
          </div>
          {shown.length ? <ol className="log-list" aria-label="Run events">
            {shown.map((event) => <li key={event.id}
              className={event.kind === "done" && event.payload.result ? "completed-log-row" : undefined}>
              <time dateTime={event.ts}>{new Date(event.ts).toLocaleTimeString()}</time>
              <strong>{runLabels[event.kind] ?? logLabels[event.kind] ?? event.kind.replaceAll("_", " ")}</strong>
              <div className="log-text">{eventText(event, run.archiveSourceId)}</div>
            </li>)}
          </ol> : log.length ? <Empty title="No matching events" /> :
            <Empty title="Waiting for events">The run log will appear here.</Empty>}
        </Card>
      </div>
      <div className="stack">
        {run.skills?.length > 0 && <Card className="panel">
          <h2>Skills</h2>
          <ul>{run.skills.map(({ id, name, revision }) => <li key={id}>
            <a href={`#skills/${id}`}>{name}</a> <span className="muted">· v{revision}</span>
          </li>)}</ul>
        </Card>}
        <Card className="panel energy">
          <h2>Energy</h2>
          <Meter title="Steps" value={run.step} max={steps} />
          <Meter title="Elapsed time" value={elapsed} max={limit} unit="s" />
          <Meter title="Tokens" value={tokens} max={maxTokens} />
          {run.queuePosition && <p className="muted">Queue position {run.queuePosition}</p>}
        </Card>
        {run.approvals.map((approval) => <Approval key={approval.id} approval={approval} run={run} busy={busy} update={update} />)}
      </div>
    </div>
  </>;
}

function Conversation({ run }) {
  return <Card className="panel conversation">
    <h2>Conversation</h2>
    <ol aria-label="Agent exchanges">
      {run.conversation.map((exchange) => <li key={exchange.id}>
        <div className="conversation-to">
          <ConversationAgent id={exchange.senderRunId} name={exchange.senderName} current={run.id} />
          <span aria-label="to">→</span>
          <ConversationAgent id={exchange.receiverRunId} name={exchange.receiverName} current={run.id} />
        </div>
        <p className="conversation-kind muted">{exchange.mode === "task" ? "Delegated task" : "Question"}</p>
        <p className="conversation-message">{exchange.message}</p>
        {exchange.reply
          ? <div className="conversation-reply">
            <strong>Reply from {exchange.receiverName}</strong>
            <MarkdownAnswer text={exchange.reply} label="Agent reply" />
          </div>
          : <p className="muted">{completedStates.has(exchange.state)
            ? `${runLabels[exchange.state]} · No reply` : "Waiting for reply"}</p>}
      </li>)}
    </ol>
  </Card>;
}

function ConversationAgent({ id, name, current }) {
  return id === current ? <strong>{name}</strong> : <a href={`#runs/${id}`}>{name}</a>;
}

function Meter({ title, value, max, unit = "" }) {
  return <label className="meter"><span>{title}<b>{value}{unit} / {max}{unit}</b></span>
    <progress max={max} value={Math.min(value, max)} /></label>;
}

function Approval({ approval, run, busy, update }) {
  const { proposal } = approval;
  const path = `/runs/${run.id}/approvals/${approval.id}`;
  const pending = run.state === "awaiting_approval" && ["pending", "approved"].includes(approval.status) && !approval.restored
    && approval.id === run.approvals.at(-1).id;
  const fileMove = proposal.kind === "quarantine";
  return <Card className="panel approval">
    <div className="card-top"><h2>{pending ? "Waiting for your approval" : "Approval"}</h2>
      <Status state={pending ? "awaiting_approval" : "idle"}>{approval.restored ? "Restored" : approval.status}</Status></div>
    {fileMove ? <><p>Move <strong>{proposal.path}</strong> to quarantine.</p>
      {proposal.keep && <p className="muted">Keep {proposal.keep.path}</p>}</> :
      proposal.kind === "file_write" ? <>
        <p>{proposal.previous ? "Update" : "Create"} <strong>{[proposal.scope.mountId, proposal.scope.folder, proposal.path].filter(Boolean).join("/")}</strong>.</p>
        {proposal.previous && <details>
          <summary>Previous text</summary>
          <pre className="proposal-text">{proposal.previous.content}</pre>
        </details>}
        <pre className="proposal-text">{proposal.content}</pre>
      </> :
      <><p>{["memory", "learning"].includes(proposal.name) ? "Add to" : "Update"} <strong>{proposal.name}.md</strong>{proposal.source === "web" && " from web reference data"}.</p>
        <pre className="proposal-text">{proposal.content}</pre></>}
    {pending && <div className="actions">
      <Button variant="primary" disabled={busy} onClick={() => update(path, { decision: "approved" })}>
        {approval.status === "approved" ? "Retry approved action" : "Approve"}
      </Button>
      {approval.status === "pending" && <Button disabled={busy} onClick={() => update(path, { decision: "rejected" })}>Reject</Button>}
    </div>}
    {!pending && fileMove && approval.status === "approved" && !approval.restored &&
      <Button disabled={busy} onClick={() => update(path + "/restore")}>Restore original file</Button>}
  </Card>;
}
