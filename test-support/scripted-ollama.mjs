// A deterministic stand-in for Ollama, used by tests and the QA instance.
// It replays the "claimed but never done" chain from runs 184-187:
// an agent with a teammate delegates the task, and an agent without one claims it did the work.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const scriptedModel = "scripted:latest";
export const defaultClaim = "I have created the `securities_tx` table with columns trade_id, timestamp, asset, quantity and price.";

const agentName = (messages) => messages[0]?.content?.match(/^You are ([^.]+)\./)?.[1] ?? "Agent";

function parseTool(content) {
  try { return JSON.parse(content); } catch { return {}; }
}

/** Returns the next assistant message for an Ollama /api/chat request body. */
export function scriptedReply({ messages = [], tools = [] }, { claim = defaultClaim } = {}) {
  const last = messages.at(-1) ?? {};
  if (last.role === "tool") {
    const result = parseTool(last.content);
    if (result.verified === false) {
      const detail = /^I could not|took no verified action|reports no action/i.test(result.reply ?? "")
        ? result.reply
        : (result.note ?? "no changes were applied.");
      return { content: `${result.agentName ?? "My teammate"} reports no action (${result.outcome ?? "unverified"}): ${detail}` };
    }
    if (result.reply) return { content: `${result.agentName ?? "My teammate"} reports: ${result.reply}` };
    if (result.decision === "approved") {
      return { content: `Created the \`${result.sqlite?.tableName ?? "securities_tx"}\` table after owner approval.` };
    }
    if (result.decision === "rejected") return { content: "The proposal was rejected; no changes were made." };
    return { content: `I could not hand this off: ${result.error ?? "no reply"}` };
  }
  const tableCreator = tools.find(({ function: fn }) => /Propose a new managed SQLite table/.test(fn?.description ?? ""));
  if (tableCreator) {
    return {
      content: "",
      tool_calls: [{ function: {
        name: tableCreator.function.name,
        arguments: {
          name: "securities_tx",
          columns: [
            { name: "trade_id", type: "TEXT", unique: true },
            { name: "timestamp", type: "TEXT", required: true },
            { name: "asset", type: "TEXT", required: true },
            { name: "quantity", type: "TEXT", required: true },
            { name: "price", type: "TEXT", required: true },
          ],
        },
      } }],
    };
  }
  const teammate = tools.find(({ function: fn }) => /^Receiver: /.test(fn?.description ?? ""));
  if (teammate) {
    return { content: "", tool_calls: [{ function: { name: teammate.function.name, arguments: { mode: "task", message: String(last.content ?? "") } } }] };
  }
  return { content: claim.replace("{agent}", agentName(messages)) };
}

export function startScriptedOllama({ port = 0, host = "127.0.0.1", claim } = {}) {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const send = (status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.url === "/api/version") return send(200, { version: "0.0.0-scripted" });
    if (request.url === "/api/tags") return send(200, { models: [{ name: scriptedModel }] });
    if (request.url === "/api/show") return send(200, { capabilities: ["completion", "tools"] });
    if (request.url !== "/api/chat" || request.method !== "POST") return send(404, { error: "not found" });
    let input;
    try { input = JSON.parse(body); } catch { return send(400, { error: "invalid json" }); }
    const message = scriptedReply(input, { claim });
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    for (const word of message.content.match(/\S+\s*/g) ?? []) {
      response.write(JSON.stringify({ message: { role: "assistant", content: word } }) + "\n");
    }
    response.end(JSON.stringify({
      message: { role: "assistant", content: "", ...(message.tool_calls && { tool_calls: message.tool_calls }) },
      done: true, prompt_eval_count: 20, eval_count: 10,
    }) + "\n");
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.SCRIPTED_OLLAMA_PORT ?? 11500);
  const server = await startScriptedOllama({ port, claim: process.env.SCRIPTED_CLAIM });
  console.log(`Scripted Ollama listening on http://127.0.0.1:${server.address().port}`);
}
