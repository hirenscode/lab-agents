# Agent files

Open **Agents**, select an agent, and choose **Agent files**. Each agent has its own set of seven Markdown files. You can edit the first five and restore earlier saved versions. Lab Agents writes `history.md` and `mind.md`, which you can read in the console.

## Export and import

Choose **Export agent** in the agent editor or on **Agent files**. The downloaded `.lab-agent.json` archive contains the saved name, description, task, model and energy preferences, all seven Markdown files, their saved revisions, and finished run logs and chat turns. The archive limit is 32 MiB.

Choose **Agents → Import agent** and select the archive. Import creates a new agent with its own ID. Finished runs and chat replies appear in their usual history views. The copied `mind.md` is available for reference. Configure the destination brain, tools, skills, teammates, and triggers in the new agent’s editor. Pending approvals, active runs, and links to other agents’ runs stay with the source installation.

| File | What it means |
| --- | --- |
| `soul.md` | The agent’s role, priorities, and standing rules. |
| `avatar.md` | The agent’s voice and how it presents replies. |
| `energy.md` | The limits Lab Agents enforces during a run. |
| `memory.md` | Facts and preferences worth remembering. |
| `learning.md` | Lessons that help the agent handle future work. |
| `history.md` | Timestamped records of past run results. |
| `mind.md` | The latest saved checkpoint for a run. |

## `soul.md` · Role and judgment

Use this for guidance the agent should carry into different tasks. Describe its responsibilities, what it should prioritize, and when it should ask for clarification.

> You coordinate the specialist team. Ask the relevant specialist for current data and report the result with its source and date. Ask the owner for any essential details that are missing.

## `avatar.md` · Voice and presentation

Use this for tone, level of detail, and the shape of replies. The console takes the agent’s display name from its agent settings.

> Write in plain English. Lead with the answer. Use a short table when comparing several figures.

## `energy.md` · Run limits

Lab Agents parses this file as settings and enforces the limits in the run engine. Enter one integer setting per line. Blank lines and lines beginning with `#` are allowed. Settings you leave out come from the agent’s **Personality and Energy** form or the app defaults.

```text
# Run limits
maxSteps: 12
maxSeconds: 300
maxTokens: 16000
contextTokens: 8192
```

| Setting | What it controls | Allowed range |
| --- | --- | --- |
| `maxSteps` | Model turns in a run. A turn can ask for tools or produce the final answer. | 1–50 |
| `maxSeconds` | The run’s execution time budget. The engine carries the remaining budget across resumptions. | 1–3,600 |
| `maxTokens` | Total prompt and output tokens reported by the model across the run. | 64–128,000 |
| `contextTokens` | The context budget for each model call, shared by instructions, tool definitions, and conversation. | 512–8,192 |

## `memory.md` · Facts and preferences

Use this for stable details the agent should recall, such as your preferred units, an agreed file naming convention, or the area a specialist tracks. Keep related facts under short headings so the agent can retrieve relevant notes.

> ### Housing market coverage
>
> Track the Fremont, California market. Use USD and name the reporting period in every summary.

Tool-capable agents can use **Remember** to propose additions to their own memory from chats and task runs. Approve the entry in the run to append it. The Personality Proposal tool remains available when you want an agent to propose changes to its other editable files.

## `learning.md` · Lessons from experience

Use this for observations that should improve future work. Capture what happened and what the agent should do when the same situation comes up again.

> ### Missing closing price
>
> When the export has no close for the requested date, say so and give the most recent available close with its date.

Lab Agents supplies short, task-relevant excerpts from Memory and Learning as reference material. You can edit both files directly. With the **Personality Proposal** tool attached, an agent can suggest changes for your approval. Approved suggestions append to Memory and Learning. Suggestions derived from web data are limited to these two files and retain their web source label.

## `history.md` · Past results

Lab Agents appends a timestamp, run ID, and a short copy of the final answer when a run produces one. Use it to recall what an agent reported on prior runs. The **History Search** tool can search recent entries. For individual tool calls and approvals, open that run’s **Live log**.

## `mind.md` · Saved working state

Lab Agents saves a checkpoint here as a run progresses. It can contain recent messages, tool results, progress counters, and pending work. The engine uses the checkpoint to resume work when it matches the saved run in the database. It is useful when diagnosing where a run paused.

Use the [Skills library](skills.md) for a repeatable procedure shared by several agents. Tool permissions and approvals are enforced by Lab Agents.
