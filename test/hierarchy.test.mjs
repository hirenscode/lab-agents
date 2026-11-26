import assert from "node:assert/strict";
import { test } from "node:test";
import { configuredGraph, connectionPath, hierarchy, observedGraph } from "../ui/src/hierarchy.mjs";

const agent = (id, teamIds = [], destinations = [], description = "") => ({
  id, name: `Agent ${id}`, config: { teamIds, description },
  tools: destinations.map((agentId) => ({ type: "agent_message", scope: { agentId } })),
});
const aware = (enabled = true) => [{ kind: "agent_aware", enabled }];

test("the configured graph merges roster and tool routes, and marks unavailable recipients", () => {
  const agents = [agent(1, [2, 3, 99], [2, 1], "Executive Assistant"), agent(2), agent(3), agent(4)];
  const graph = configuredGraph(agents, { 2: aware(), 3: aware(false) });
  assert.deepEqual(graph.routes.map(({ from, to, sources, enabled }) => [from, to, [...sources], enabled]), [
    [1, 2, ["Team", "Agent Message"], true], [1, 3, ["Team"], false],
  ]);
  assert.equal(graph.byId.get(1).description, "Executive Assistant");
  const { groups, standalone } = hierarchy(graph);
  assert.deepEqual(groups[0].levels, [[1], [2, 3]]);
  assert.deepEqual(standalone, [4]);
});

test("cycles, shared recipients, and long chains show each agent once and keep every direction", () => {
  const agents = [
    agent(1, [3]), agent(2, [3]), agent(3, [4]), agent(4, [5]), agent(5, [6]), agent(6, [7]),
    agent(7, [1]), agent(8, [9]), agent(9, [8]),
  ];
  const graph = configuredGraph(agents, {});
  const { groups } = hierarchy(graph);
  const nodes = groups.flatMap(({ levels }) => levels.flat());
  assert.deepEqual(nodes.toSorted((a, b) => a - b), agents.map(({ id }) => id));
  const actual = groups.flatMap(({ connections }) => connections.flatMap(({ directions }) => directions))
    .map(({ from, to }) => `${from}:${to}`).sort();
  const expected = graph.routes.map(({ from, to }) => `${from}:${to}`).sort();
  assert.deepEqual(actual, expected);
});

test("peer links keep siblings on the same level and share one connection for reciprocal routes", () => {
  const triggers = { 1: aware(), 2: aware(), 3: aware() };
  const agents = [agent(1, [2, 3]), agent(2, [3]), agent(3)];
  let [group] = hierarchy(configuredGraph(agents, triggers)).groups;
  assert.deepEqual(group.levels, [[1], [2, 3]]);
  let peer = group.connections.find(({ key }) => key === "2:3");
  assert.deepEqual(peer.directions.map(({ from, to }) => [from, to]), [[2, 3]]);

  agents[2] = agent(3, [2]);
  [group] = hierarchy(configuredGraph(agents, triggers)).groups;
  assert.deepEqual(group.levels, [[1], [2, 3]]);
  peer = group.connections.find(({ key }) => key === "2:3");
  assert.equal(group.connections.length, 3);
  assert.deepEqual(peer.directions.map(({ from, to }) => [from, to]), [[2, 3], [3, 2]]);
});

test("diagram lines connect peers horizontally and route longer links around intervening cards", () => {
  const node = (id, level, column, left, top) => ({
    id, level, column, left, right: left + 100, center: left + 50, top, bottom: top + 40,
  });
  const boxes = new Map([
    [1, node(1, 0, 0, 50, 10)],
    [2, node(2, 1, 0, 0, 110)],
    [3, node(3, 1, 1, 150, 110)],
    [4, node(4, 1, 2, 300, 110)],
    [5, node(5, 2, 0, 50, 210)],
  ]);
  const rows = [{ top: 10, bottom: 50 }, { top: 110, bottom: 150 }, { top: 210, bottom: 250 }];
  assert.deepEqual(connectionPath({ first: 2, second: 3 }, boxes, rows, 430), {
    startId: 2, points: [[100, 130], [150, 130]],
  });
  assert.deepEqual(connectionPath({ first: 2, second: 4 }, boxes, rows, 430).points, [
    [50, 150], [50, 168], [350, 168], [350, 150],
  ]);
  assert.deepEqual(connectionPath({ first: 1, second: 5 }, boxes, rows, 430).points, [
    [100, 50], [100, 80], [430, 80], [430, 180], [100, 180], [100, 210],
  ]);
});

test("recent exchanges retain direction, group repeated contacts, and can include archived agents", () => {
  const assistant = { id: 1, name: "Assistant", description: "Team lead" };
  const specialist = { id: 2, name: "Specialist", description: "Market analyst" };
  const exchange = (sender, receiver, senderRunId) => ({
    senderId: sender.id, senderName: sender.name, senderDescription: sender.description,
    receiverId: receiver.id, receiverName: receiver.name, receiverDescription: receiver.description,
    senderRunId,
  });
  const recent = [exchange(assistant, specialist, 8), exchange(specialist, assistant, 6), exchange(assistant, specialist, 4)];
  const graph = observedGraph([agent(1)], recent);
  assert.equal(graph.byId.get(1).description, "Team lead");
  assert.equal(graph.byId.get(2).description, "Market analyst");
  assert.equal(graph.byId.get(2).active, false);
  assert.deepEqual(graph.routes.map(({ from, to, count, senderRunId }) => [from, to, count, senderRunId]), [
    [1, 2, 2, 8], [2, 1, 1, 6],
  ]);
});
