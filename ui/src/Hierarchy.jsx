import React, { useEffect, useState } from "react";
import { Card, Empty, ErrorText, Heading, Status } from "./common.jsx";
import { configuredGraph, hierarchy, observedGraph } from "./hierarchy.mjs";
import { formatDate } from "./model.mjs";

function AgentLabel({ agent }) {
  return <div>
    <strong>{agent.active ? <a href={`#agents/${agent.id}/edit`}>{agent.name}</a> : agent.name}</strong>
    {agent.description && <small className="hierarchy-description">{agent.description}</small>}
  </div>;
}

function Branch({ branch, agents }) {
  const { id, route, reference, children } = branch;
  const agent = agents.get(id);
  return <div className="hierarchy-branch">
    {route && <div className={`hierarchy-connector${route.enabled ? "" : " route-disabled"}`}>
      <div className="hierarchy-edge-label">
        {route.sources ? [...route.sources].join(" · ") : <a href={`#runs/${route.senderRunId}`}>
          {route.count === 1 ? "1 message" : `${route.count} messages`} · Latest run
        </a>}
        {!route.enabled && <span className="muted"> · Agent Aware off</span>}
      </div>
      <span className="hierarchy-arrow" aria-hidden="true" />
    </div>}
    <div className="hierarchy-node">
      <AgentLabel agent={agent} />
      {!agent.active && <small>Archived</small>}
      {reference && <small>Routes shown elsewhere</small>}
    </div>
    {children.length > 0 && <ul className="hierarchy-children">
      {children.map((child) => <li className="hierarchy-child" key={child.id}><Branch branch={child} agents={agents} /></li>)}
    </ul>}
  </div>;
}

function Diagram({ graph }) {
  const { trees, standalone } = hierarchy(graph);
  return <div className="stack">
    {trees.length > 0 && <p className="muted">Arrows point from sender to receiver.</p>}
    {trees.map((tree) => <Card className="hierarchy-diagram" key={tree.id}>
      <div className="hierarchy-scroll" role="group" aria-label={`Routes from ${graph.byId.get(tree.id).name}`} tabIndex={0}>
        <div className="hierarchy-tree"><Branch branch={tree} agents={graph.byId} /></div>
      </div>
    </Card>)}
    {standalone.length > 0 && <Card className="panel">
      <h2>Standalone agents</h2>
      <ul className="hierarchy-standalone">{standalone.map((id) =>
        <li key={id}><AgentLabel agent={graph.byId.get(id)} /></li>)}</ul>
    </Card>}
  </div>;
}

function MessageList({ recent }) {
  return <Card className="panel">
    <h2>Latest exchanges</h2>
    <ul className="message-history">
      {recent.map((message) => <li className="list-row" key={message.id}>
        <div>
          <strong>{message.senderName} <span aria-label="to">→</span> {message.receiverName}</strong>
          <p>{message.mode === "task" ? "Delegated task" : "Question"}
            {message.sentAt && <> · <time dateTime={message.sentAt}>{formatDate(message.sentAt)}</time></>}
          </p>
        </div>
        <div className="actions">
          <Status state={message.state} />
          <a href={`#runs/${message.senderRunId}`}>Sender run</a>
          <a href={`#runs/${message.receiverRunId}`}>Receiver run</a>
        </div>
      </li>)}
    </ul>
  </Card>;
}

export function AgentHierarchy({ api, data }) {
  const [showMessages, setShowMessages] = useState(false);
  const [recent, setRecent] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!showMessages) return;
    const controller = new AbortController();
    let timer;
    async function load() {
      try {
        const entries = await api("/agent-messages/recent", { signal: controller.signal });
        if (!controller.signal.aborted) {
          setRecent(entries);
          setError("");
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 6000);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, showMessages]);

  const graph = showMessages ? observedGraph(data.agents, recent ?? []) : configuredGraph(data.agents, data.triggers);

  return <>
    <Heading title="Agent hierarchy" back={{ href: "#agents", label: "Agents" }} />
    <div className="stack">
      <div className="toolbar">
        <div className="segmented" role="group" aria-label="Diagram view">
          <button type="button" aria-pressed={!showMessages} onClick={() => setShowMessages(false)}>Configured routes</button>
          <button type="button" aria-pressed={showMessages} onClick={() => setShowMessages(true)}>Recent messages</button>
        </div>
      </div>
      {showMessages ? <>
        <ErrorText message={error} />
        {!recent && !error && <p role="status">Loading messages…</p>}
        {recent?.length === 0 && <Card><Empty title="No messages yet">Agent-to-agent messages will appear here after a run contacts another agent.</Empty></Card>}
        {recent?.length > 0 && <>
          <p className="muted">Showing up to the 40 latest agent-to-agent messages.</p>
          <Diagram graph={graph} />
          <MessageList recent={recent} />
        </>}
      </> : <>
        {!graph.routes.length && <Card><Empty title="No communication routes">
          Add teammates in an agent’s Team settings or attach an Agent Message tool.
        </Empty></Card>}
        <Diagram graph={graph} />
      </>}
    </div>
  </>;
}
