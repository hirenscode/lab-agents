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
  const ids = [...byId.keys()].sort((a, b) => a - b);
  const outgoing = new Map(ids.map((id) => [id, []]));
  const adjacent = new Map(ids.map((id) => [id, new Set()]));
  const incoming = new Set();
  const connections = new Map();

  for (const route of routes) {
    const { from, to } = route;
    if (from === to) continue;
    outgoing.get(from).push(to);
    adjacent.get(from).add(to);
    adjacent.get(to).add(from);
    incoming.add(to);
    const [first, second] = from < to ? [from, to] : [to, from];
    const key = routeKey(first, second);
    const connection = connections.get(key) ?? { key, first, second, directions: [] };
    connection.directions.push(route);
    connections.set(key, connection);
  }

  const standalone = [];
  const groups = [];
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) continue;
    if (!adjacent.get(id).size) {
      standalone.push(id);
      continue;
    }

    const members = [id];
    seen.add(id);
    for (const member of members) {
      for (const neighbor of adjacent.get(member)) {
        if (seen.has(neighbor)) continue;
        seen.add(neighbor);
        members.push(neighbor);
      }
    }

    const levels = [];
    const remaining = new Set(members.sort((a, b) => a - b));
    let next = members.filter((member) => !incoming.has(member));
    while (remaining.size) {
      // A group made entirely of cycles still needs a stable starting point.
      const level = next.length ? next : [remaining.values().next().value];
      levels.push(level);
      for (const member of level) remaining.delete(member);
      next = [...new Set(level.flatMap((member) => outgoing.get(member)))]
        .filter((member) => remaining.has(member)).sort((a, b) => a - b);
    }
    const groupConnections = members.flatMap((member) => [...adjacent.get(member)]
      .filter((neighbor) => member < neighbor).map((neighbor) => connections.get(routeKey(member, neighbor))));
    groups.push({ levels, connections: groupConnections });
  }
  return { groups, standalone };
}

export function connectionPath(connection, boxes, rows, rail) {
  const first = boxes.get(connection.first);
  const second = boxes.get(connection.second);
  const [start, end] = first.level < second.level || (first.level === second.level && first.column < second.column)
    ? [first, second] : [second, first];
  let points;
  if (start.level === end.level && end.column === start.column + 1) {
    const y = (Math.max(start.top, end.top) + Math.min(start.bottom, end.bottom)) / 2;
    points = [[start.right, y], [end.left, y]];
  } else if (start.level === end.level) {
    // Run peer links below their row when a card sits between their endpoints.
    const y = rows[start.level].bottom + 18;
    points = [[start.center, start.bottom], [start.center, y], [end.center, y], [end.center, end.bottom]];
  } else {
    const fromLane = (rows[start.level].bottom + rows[start.level + 1].top) / 2;
    const toLane = (rows[end.level - 1].bottom + rows[end.level].top) / 2;
    const middle = end.level === start.level + 1
      ? [[start.center, fromLane], [end.center, toLane]]
      : [[start.center, fromLane], [rail, fromLane], [rail, toLane], [end.center, toLane]];
    points = [[start.center, start.bottom], ...middle, [end.center, end.top]];
  }

  const distinct = points.filter(([x, y], index) => index === 0 || x !== points[index - 1][0] || y !== points[index - 1][1]);
  return { startId: start.id, points: distinct };
}
