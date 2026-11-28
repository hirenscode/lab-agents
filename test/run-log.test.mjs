import assert from "node:assert/strict";
import { test } from "node:test";
import { appendLogEvent, filterLog } from "../ui/src/run-log.mjs";

const event = (id, kind, payload = {}) => ({ id, kind, payload, ts: "2026-11-25T08:33:05Z" });
const delta = (id, text) => event(id, "delta", { text });

test("live log joins token fragments exactly and leaves a paused snapshot intact", () => {
  const pieces = ["The", " weather", " is ", "5", "8", ".", "4", "°", "F", ".\n\n", "**Forecast**"];
  const initial = [event(1, "running")];
  const streaming = pieces.reduce((rows, text, index) => appendLogEvent(rows, delta(index + 2, text)), initial);
  const after = appendLogEvent(streaming, delta(99, "\nTomorrow"));
  assert.equal(streaming.length, 2);
  assert.equal(streaming[1].payload.text, "The weather is 58.4°F.\n\n**Forecast**");
  assert.equal(after[1].payload.text, "The weather is 58.4°F.\n\n**Forecast**\nTomorrow");
  assert.equal(after[1].id, streaming[1].id);
});

test("log filters separate statuses, tools, progress, and multi-turn model output", () => {
  const rows = [
    event(1, "queued"), event(2, "running"), delta(3, "Checking."),
    event(4, "tool_call", { tool: "Weather" }), event(5, "progress"), event(6, "weather_data"),
    event(7, "awaiting_approval", { approvalId: 3 }), event(8, "queued", { approvalId: 3, decision: "approved" }),
    delta(9, "Clear skies."), event(10, "done", { result: "Clear skies." }),
  ].reduce(appendLogEvent, []);
  const kinds = (filter) => filterLog(rows, filter).map(({ kind }) => kind);
  assert.deepEqual(kinds("key"), ["queued", "running", "tool_call", "weather_data", "awaiting_approval", "queued", "done"]);
  assert.deepEqual(kinds("status"), ["queued", "running", "awaiting_approval", "queued", "done"]);
  assert.deepEqual(kinds("tools"), ["tool_call", "progress", "weather_data", "awaiting_approval", "queued"]);
  assert.deepEqual(kinds("output"), ["delta", "done"]);
  assert.deepEqual(kinds("all"), ["queued", "running", "delta", "tool_call", "progress", "weather_data", "awaiting_approval", "queued", "done"]);
  assert.equal(filterLog(rows, "key").at(-1).payload.result, "Clear skies.");
  assert.equal(filterLog(rows, "status").at(-1).payload.result, "");
  assert.equal(filterLog(rows, "all").at(-1).payload.result, "Clear skies.");
  assert.deepEqual(filterLog(rows, "output").map(({ payload }) => payload.text ?? payload.result), ["Checking.", "Clear skies."]);
});

test("the key and tool filters display why an agent handoff was declined", () => {
  const denied = event(1, "agent_message_denied", { tool: "Contact Receiver", error: "The receiving agent is unavailable" });
  assert.deepEqual(filterLog([denied], "key"), [denied]);
  assert.deepEqual(filterLog([denied], "tools"), [denied]);
  assert.deepEqual(filterLog([denied], "status"), []);
});

test("final answers remain available when a run has only a completion result or a legacy summary", () => {
  const finalOnly = [event(1, "done", { result: "Final answer" })];
  assert.equal(filterLog(finalOnly, "output")[0].payload.result, "Final answer");
  assert.equal(filterLog(finalOnly, "all")[0].payload.result, "Final answer");

  const streamed = [delta(1, "Full answer\nSecond paragraph"), event(2, "done", { summary: "legacy summary" })];
  assert.equal(filterLog(streamed, "key").at(-1).payload.result, "Full answer\nSecond paragraph");
  assert.deepEqual(filterLog(streamed, "output").map(({ kind }) => kind), ["done"]);

  const skipped = [delta(1, "Partial answer"), event(2, "done", { skipped: true })];
  assert.equal(filterLog(skipped, "key")[0].payload.result, "");
  assert.equal(filterLog(skipped, "key")[0].payload.skipped, true);
});

test("long streams retain early activity and bound the response block", () => {
  let rows = [event(1, "queued"), event(2, "tool_call")];
  for (let index = 0; index < 1000; index++) {
    rows = appendLogEvent(rows, delta(index + 3, "x".repeat(80)));
  }
  assert.deepEqual(rows.map(({ kind }) => kind), ["queued", "tool_call", "delta"]);
  assert.equal(rows[2].payload.text.length, 16_000);
  assert.equal(rows[2].payload.truncated, true);
});

test("the completion replaces its matching streamed block in each output-bearing filter", () => {
  const early = delta(1, "**Checking the weather**");
  const checked = event(2, "tool_call", { tool: "Weather" });
  const finalText = "**Forecast**\n\n- Clear skies";
  const partial = delta(3, finalText.slice(0, 12));
  assert.equal(filterLog([early, checked, partial], "output").at(-1).kind, "delta");

  for (const filter of ["key", "output", "all"]) {
    const done = filterLog([early, checked, partial, event(4, "done", { result: finalText })], filter);
    assert.equal(done.at(-1).kind, "done");
    assert.equal(done.at(-1).payload.result, finalText);
    assert.equal(done.some(({ id }) => id === partial.id), false);
    assert.equal(done.some(({ id }) => id === early.id), filter !== "key");
  }
});
