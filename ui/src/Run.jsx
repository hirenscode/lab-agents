import React, { useEffect, useMemo, useRef, useState } from "react";
import { ProgressBar } from "@hirenscode/hexagon-ui";
import { ApprovalCard } from "./Approvals.jsx";
import { Button, Card, Choice, Empty, ErrorText, Heading, Status, Outcome, Loading, Link } from "./common.jsx";
import { activeStates, completedStates, formatDate, runLabels } from "./model.mjs";
import { LogOutput, MarkdownAnswer } from "./log-output.mjs";
import { appendLogEvent, filterLog, logFilters } from "./run-log.mjs";

const logLabels = {
  delta: "Response", weather_data: "Weather source", web_search_data: "Search source", agent_message: "Message sent",
  file_updated_automatically: "Updated with standing approval",
  reminder_scheduled: "Follow-up scheduled",
  agent_received: "Message received", agent_reply: "Agent reply", agent_message_denied: "Delegation blocked",
};

function eventText(event, archiveSourceId) {
  const payload = event.payload;
  if (event.kind === "weather_data") return <>
    Weather by <Link href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</Link>
    {" · Location data by "}<Link href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</Link>
  </>;
  if (event.kind === "web_search_data") return <Link href="https://search.brave.com/" target="_blank" rel="noreferrer">Brave Search</Link>;
  if (event.kind === "reminder_scheduled" && typeof payload.runAt === "string" && Number.isFinite(Date.parse(payload.runAt))) {
    return [formatDate(payload.runAt), typeof payload.task === "string" && payload.task].filter(Boolean).join(" · ");
  }
  if (event.kind === "delta" || (event.kind === "done" && payload.result)) return <LogOutput event={event} />;
  if (["agent_message", "agent_received", "agent_reply", "waiting_for_agent"].includes(event.kind) && payload.runId) {
    return <>{archiveSourceId ? <>{payload.agentName} · Source run #{payload.runId}</>
      : <Link href={`#runs/${payload.runId}`}>{payload.agentName} · Run #{payload.runId}</Link>}
      {payload.mode && ` · ${payload.mode === "task" ? "Delegated task" : "Question"}`}
      {payload.state && ` · ${runLabels[payload.state]}`}
    </>;
  }
  if (event.kind === "file_updated_automatically") return payload.path;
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
    <ErrorText message={error} />{!error && <Loading>Loading run…</Loading>}</>;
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
        {run.outcome && !["awaiting_approval", "failed"].includes(run.state) && <Outcome outcome={run.outcome} />}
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
              <Choice aria-label="Log filter" value={filter} onChange={setFilter}
                options={Object.entries(logFilters).map(([value, label]) => ({ value, label }))} />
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
        {run.effects?.length > 0 && <Card className="panel">
          <h2>Effect receipts</h2>
          <ul>{run.effects.map((effect) => <li key={effect.id}>
            <strong>{effect.kind.replaceAll("_", " ")}</strong>
            {effect.objectRef && <> · <code>{effect.objectRef}</code></>}
            {" "}<span className="muted">({effect.status})</span>
          </li>)}</ul>
        </Card>}
        {run.skills?.length > 0 && <Card className="panel">
          <h2>Skills</h2>
          <ul>{run.skills.map(({ id, name, revision }) => <li key={id}>
            <Link href={`#skills/${id}`}>{name}</Link> <span className="muted">· v{revision}</span>
          </li>)}</ul>
        </Card>}
        <Card className="panel energy">
          <h2>Energy</h2>
          <Meter title="Steps" value={run.step} max={steps} />
          <Meter title="Elapsed time" value={elapsed} max={limit} unit="s" />
          <Meter title="Tokens" value={tokens} max={maxTokens} />
          {run.queuePosition && <p className="muted">Queue position {run.queuePosition}</p>}
        </Card>
        {run.approvals.map((approval) => <ApprovalCard key={approval.id} approval={approval} busy={busy} update={update}
          runId={run.id} pending={run.state === "awaiting_approval" && approval.id === run.approvals.at(-1).id} />)}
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
  return id === current ? <strong>{name}</strong> : <Link href={`#runs/${id}`}>{name}</Link>;
}

function Meter({ title, value, max, unit = "" }) {
  return <div className="meter"><span>{title}<b>{value}{unit} / {max}{unit}</b></span>
    <ProgressBar max={max} value={Math.min(value, max)} role="group" aria-label={title} /></div>;
}
