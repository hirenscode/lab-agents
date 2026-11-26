import assert from "node:assert/strict";
import { test } from "node:test";
import { configuredGraph, hierarchy, observedGraph } from "../ui/src/hierarchy.mjs";

const agent = (id, teamIds = [], destinations = [], description = "") => ({
  id, name: `Agent ${id}`, config: { teamIds, description },
  tools: destinations.map((agentId) => ({ type: "agent_message", scope: { agentId } })),
});
const aware = (enabled = true) => [{ kind: "agent_aware", enabled }];

function allRoutes(trees) {
  return trees.flatMap(({ route, children }) => [...(route ? [route] : []), ...allRoutes(children)]);
}

test("the configured graph merges roster and tool routes, and marks unavailable recipients", () => {
  const agents = [agent(1, [2, 3, 99], [2, 1], "Executive Assistant"), agent(2), agent(3), agent(4)];
  const graph = configuredGraph(agents, { 2: aware(), 3: aware(false) });
  assert.deepEqual(graph.routes.map(({ from, to, sources, enabled }) => [from, to, [...sources], enabled]), [
    [1, 2, ["Team", "Agent Message"], true], [1, 3, ["Team"], false],
  ]);
  assert.equal(graph.byId.get(1).description, "Executive Assistant");
  const { trees, standalone } = hierarchy(graph);
  assert.equal(trees[0].id, 1);
  assert.deepEqual(trees[0].children.map(({ id }) => id), [2, 3]);
  assert.deepEqual(standalone, [4]);
});

test("cycles, shared recipients, and long chains keep every arrow without expanding a node indefinitely", () => {
  const agents = [
    agent(1, [3]), agent(2, [3]), agent(3, [4]), agent(4, [5]), agent(5, [6]), agent(6, [7]),
    agent(7, [1]), agent(8, [9]), agent(9, [8]),
  ];
  const graph = configuredGraph(agents, {});
  const { trees } = hierarchy(graph);
  const actual = allRoutes(trees).map(({ from, to }) => `${from}:${to}`).sort();
  const expected = graph.routes.map(({ from, to }) => `${from}:${to}`).sort();
  assert.deepEqual(actual, expected);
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
