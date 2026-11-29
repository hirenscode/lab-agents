import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Card, Details, Empty, ErrorText, Heading, Status, Loading, Link } from "./common.jsx";
import { configuredGraph, connectionPath, hierarchy, observedGraph } from "./hierarchy.mjs";
import { formatDate } from "./model.mjs";

function AgentLabel({ agent }) {
  return <div>
    <strong>{agent.active ? <Link href={`#agents/${agent.id}/edit`}>{agent.name}</Link> : agent.name}</strong>
    {agent.description && <small className="hierarchy-description">{agent.description}</small>}
  </div>;
}

function angleBetween([x1, y1], [x2, y2]) {
  return Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
}

function LinkLines({ paths }) {
  return <div className="hierarchy-lines" aria-hidden="true">
    {paths.map(({ key, points, startId, directions }) => {
      const disabled = directions.every((route) => !route.enabled);
      return <div key={key}>
        {points.slice(1).map((point, index) => {
          const start = points[index];
          return <span key={index} className={`hierarchy-line${disabled ? " unavailable" : ""}`} style={{
            left: start[0], top: start[1], width: Math.hypot(point[0] - start[0], point[1] - start[1]),
            transform: `rotate(${angleBetween(start, point)}deg)`,
          }} />;
        })}
        {directions.map(({ to, enabled }) => {
          const [tip, previous] = to === startId ? points : [points.at(-1), points.at(-2)];
          return <span key={to} className={`hierarchy-arrowhead${enabled ? "" : " unavailable"}`} style={{
            left: tip[0], top: tip[1], transform: `rotate(${angleBetween(previous, tip)}deg) translate(-100%, -50%)`,
          }} />;
        })}
      </div>;
    })}
  </div>;
}

function Connections({ group, agents }) {
  return <Details title="Connection details" className="hierarchy-connections">
    <ul>
      {group.connections.flatMap(({ directions }) => directions.map((route) => <li key={`${route.from}:${route.to}`}>
        <strong>{agents.get(route.from).name} → {agents.get(route.to).name}</strong>
        {" · "}
        {route.sources ? [...route.sources].join(" · ") : <Link href={`#runs/${route.senderRunId}`}>
          {route.count === 1 ? "1 message" : `${route.count} messages`} · Latest run
        </Link>}
        {!route.enabled && <span className="muted"> · Agent Aware off</span>}
      </li>))}
    </ul>
  </Details>;
}

function DiagramGroup({ group, agents }) {
  const stageRef = useRef(null);
  const [paths, setPaths] = useState([]);
  const { levels, connections } = group;

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const rowElements = [...stage.querySelectorAll(".hierarchy-row")];
    function measure() {
      const origin = stage.getBoundingClientRect();
      const boxes = new Map();
      const rows = rowElements.map((row, level) => {
        const { top, bottom } = row.getBoundingClientRect();
        [...row.children].forEach((node, column) => {
          const bounds = node.getBoundingClientRect();
          const id = levels[level][column];
          boxes.set(id, {
            id, level, column, top: bounds.top - origin.top, bottom: bounds.bottom - origin.top,
            left: bounds.left - origin.left, right: bounds.right - origin.left,
            center: (bounds.left + bounds.right) / 2 - origin.left,
          });
        });
        return { top: top - origin.top, bottom: bottom - origin.top };
      });
      setPaths(connections.map((connection, index) => ({
        ...connection,
        ...connectionPath(connection, boxes, rows, origin.width - 12 - (index % 3) * 8),
      })));
    }

    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    rowElements.forEach((row) => observer.observe(row));
    measure();
    return () => observer.disconnect();
  }, [levels, connections]);

  const label = levels[0].map((id) => agents.get(id).name).join(", ");
  return <Card className="hierarchy-diagram">
    <div className="hierarchy-scroll" role="group" aria-label={`Routes from ${label}`} tabIndex={0}>
      <div className="hierarchy-stage" ref={stageRef}>
        <LinkLines paths={paths} />
        {levels.map((row, index) => <div className={`hierarchy-row${index === 0 ? " hierarchy-roots" : ""}`} key={row[0]}>
          {row.map((id) => {
            const agent = agents.get(id);
            return <Card className="hierarchy-node" key={id}>
              <AgentLabel agent={agent} />
              {!agent.active && <small>Archived</small>}
            </Card>;
          })}
        </div>)}
      </div>
    </div>
    <Connections group={group} agents={agents} />
  </Card>;
}

function Diagram({ graph }) {
  const { groups, standalone } = hierarchy(graph);
  const hasUnavailable = graph.routes.some(({ enabled }) => !enabled);
  return <div className="stack">
    {groups.length > 0 && <p className="muted">
      Arrowheads point toward receivers. Two arrowheads show a link in both directions.
      {hasUnavailable && " Muted arrows indicate Agent Aware is off for the receiver."}
    </p>}
    {groups.map((group) => <DiagramGroup key={group.levels[0][0]} group={group} agents={graph.byId} />)}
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
          <Link href={`#runs/${message.senderRunId}`}>Sender run</Link>
          <Link href={`#runs/${message.receiverRunId}`}>Receiver run</Link>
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
          <Button variant={!showMessages ? "primary" : "plain"} aria-pressed={!showMessages} onClick={() => setShowMessages(false)}>Configured routes</Button>
          <Button variant={showMessages ? "primary" : "plain"} aria-pressed={showMessages} onClick={() => setShowMessages(true)}>Recent messages</Button>
        </div>
      </div>
      {showMessages ? <>
        <ErrorText message={error} />
        {!recent && !error && <Loading>Loading messages…</Loading>}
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
