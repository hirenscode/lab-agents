import { agentAwareTrigger } from "./model.mjs";

const routeKey = (from, to) => `${from}:${to}`;

export function configuredGraph(agents, triggers) {
  const byId = new Map(agents.map(({ id, name, config }) => [id, { id, name, description: config.description, active: true }]));
  const routes = new Map();

  function add(from, to, source) {
    if (from === to || !byId.has(to)) return;
    const key = routeKey(from, to);
    const route = routes.get(key) ?? { from, to, sources: new Set(), enabled: !!agentAwareTrigger(triggers[to])?.enabled };
    route.sources.add(source);
    routes.set(key, route);
  }

  for (const agent of agents) {
    for (const teammate of agent.config.teamIds ?? []) add(agent.id, teammate, "Team");
    for (const tool of agent.tools) {
      if (tool.type === "agent_message") add(agent.id, tool.scope.agentId, "Agent Message");
    }
  }
  return { byId, routes: [...routes.values()] };
}

export function observedGraph(agents, recent) {
  const active = new Set(agents.map(({ id }) => id));
  const byId = new Map();
  const routes = new Map();
  for (const message of recent) {
    const { senderId: from, senderName, senderDescription, receiverId: to, receiverName, receiverDescription, senderRunId } = message;
    byId.set(from, { id: from, name: senderName, description: senderDescription, active: active.has(from) });
    byId.set(to, { id: to, name: receiverName, description: receiverDescription, active: active.has(to) });
    const key = routeKey(from, to);
    const route = routes.get(key) ?? { from, to, count: 0, senderRunId, enabled: true };
    route.count++;
    routes.set(key, route);
  }
  return { byId, routes: [...routes.values()] };
}

export function hierarchy({ byId, routes }) {
  const edges = new Map([...byId.keys()].map((id) => [id, []]));
  const incoming = new Set();
  for (const route of routes) {
    edges.get(route.from).push(route);
    incoming.add(route.to);
  }

  const standalone = [];
  const trees = [];
  const expanded = new Set();

  function branch(id, route, depth) {
    // Cross-links and cycles can point to an existing node without expanding it again.
    // Start a separate section for deep branches to keep each diagram usable.
    const reference = expanded.has(id) || (depth === 4 && edges.get(id).length > 0);
    if (reference) return { id, route, reference: edges.get(id).length > 0, children: [] };
    expanded.add(id);
    return { id, route, children: edges.get(id).map((edge) => branch(edge.to, edge, depth + 1)) };
  }

  for (const id of byId.keys()) {
    if (incoming.has(id)) continue;
    if (edges.get(id).length) trees.push(branch(id, null, 0));
    else standalone.push(id);
  }
  for (const id of incoming) {
    if (!expanded.has(id)) trees.push(branch(id, null, 0));
  }
  return { trees, standalone };
}
