# Agent Aware

Agents can ask other agents questions or delegate tasks within the same Lab Agents account.

1. Open the receiving agent in **Agents**. Turn on **Agent Aware**, choose which messages it accepts, and save. This can run alongside its regular trigger.
2. Open the sending agent. Add an **Agent Message** tool, select the receiving agent, and save.
3. Give the sending agent a task that names the receiver, such as “Ask Forecast Agent for today's weather and summarize its reply.”

The recipient gets its own run. The sender waits for it and receives the reply in the same run. Open **Conversation** on either run to read the original request and the reply. Follow the agent name to switch runs. Stopping a sender also stops any active runs it delegated.

A question gives the receiving agent access to its read-only tools. A delegated task uses the recipient's configured tools and follows the usual approval flow for changes.

If a chat agent can change files or delegate file changes, each new chat turn omits earlier web-derived turns from its model context. Those replies remain visible in Chat. Web access and file changes still cannot be combined in the same run or delegation chain. If a handoff is rejected, **Delegation blocked** in the Live Log shows the reason.
