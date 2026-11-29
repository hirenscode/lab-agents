import { activeStates, completedStates } from "./model.mjs";

export const logFilters = {
  key: "Key events",
  status: "Run status",
  tools: "Tools and approvals",
  output: "Model output",
  all: "All events",
};

const statuses = new Set([...activeStates, ...completedStates]);
const toolEvents = new Set(["tool_call", "progress", "weather_data", "web_search_data", "awaiting_approval", "reminder_scheduled",
  "agent_message", "agent_received", "agent_reply", "agent_message_denied", "file_updated_automatically", "waiting_for_agent"]);
const maxRows = 350;
const maxResponseLength = 16_000;

export function appendLogEvent(rows, event) {
  if (event.kind !== "delta") return [...rows, event].slice(-maxRows);
  const fragment = event.payload.text;
  if (typeof fragment !== "string" || !fragment) return rows;

  const previous = rows.at(-1);
  const continuing = previous?.kind === "delta";
  if (continuing && previous.payload.truncated) return rows;
  const text = continuing ? previous.payload.text : "";
  const remaining = maxResponseLength - text.length;
  const response = {
    ...(continuing ? previous : event),
    payload: { text: text + fragment.slice(0, remaining), truncated: fragment.length > remaining },
  };
  return continuing ? [...rows.slice(0, -1), response] : [...rows, response].slice(-maxRows);
}

function matchesFilter(event, filter) {
  const { kind, payload } = event;
  const tool = toolEvents.has(kind) || Boolean(payload.approvalId);
  switch (filter) {
    case "all": return true;
    case "status": return statuses.has(kind);
    case "tools": return tool;
    case "output": return kind === "delta" || kind === "done";
    default: return statuses.has(kind) || (tool && kind !== "progress");
  }
}

export function filterLog(rows, filter) {
  const visible = [];
  for (const [index, event] of rows.entries()) {
    if (!matchesFilter(event, filter)) continue;
    if (event.kind !== "done") {
      visible.push(event);
      continue;
    }

    const previous = rows[index - 1];
    const streamed = previous?.kind === "delta" && !event.payload.skipped ? previous.payload : null;
    const result = event.payload.result ?? "";
    const preferStream = streamed?.text.startsWith(result);
    const answer = preferStream ? streamed.text : result;
    const matchesAnswer = preferStream || (streamed && result.startsWith(streamed.text));
    if (matchesAnswer && visible.at(-1) === previous) visible.pop();
    if (filter === "output" && !answer) continue;

    visible.push({
      ...event,
      payload: {
        ...event.payload,
        result: filter === "status" ? "" : answer,
        truncated: Boolean(preferStream && streamed.truncated && filter !== "status"),
      },
    });
  }
  return visible;
}
