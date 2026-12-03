# Verified Outcomes: stopping agents from claiming work they didn't do

## 1. What actually happened (evidence from the DB)

| Run | Agent | Tools | Tool calls | What it said |
|---|---|---|---|---|
| 184 | Happy Singh (EA) | 1 | Contact Neemo Tai | delegated |
| 185 | Neemo Tai (CFO) | 3 | Finance Reader, Contact Mayur | relayed "table has been created by Mayur (DBA)" |
| **187** | **Mayur Deshmukh (DBA)** | **0** | **none** | **"I have created the `securities_transactions` table…"** |
| 190 | Mayur Deshmukh | 0 | none | "renamed" the table that doesn't exist |
| 194 | Mayur Deshmukh | 0 | — | finally admits "I do not have a tool to query the database schema" |

One made-up claim went up **three hops** to you as fact. Later turns (rename to `securities_tx`) then built on it.

## 2. Root causes in the code

1. **"Done" just means the model stopped calling tools.** [engine.mjs:516-518](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/engine.mjs#L516-L518) sets `state = "done"` and stores whatever text the model wrote. A run that did nothing looks exactly like one that did the work.
2. **An agent with no action tools can accept a task.** `receivingAgent()`/`prepare()` in [agent-messages.mjs:12-114](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/agent-messages.mjs#L12-L114) check only the Agent Aware mode, ownership, cycles and the web+files mix. They never check whether the receiver *can* do a task.
3. **Delegation replies are plain prose.** `reply()` ([agent-messages.mjs:147-157](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/agent-messages.mjs#L147-L157)) passes back `{state:"done", reply:"<text>"}`. The parent has no proof of what happened, so it relays the text as fact.
4. **Promises aren't tracked.** "Entries without a time *will be flagged* … *will default* to 9 AM" describes ongoing behaviour that nothing stores or enforces. The `self_reminder` rule exists only as prompt text ([engine.mjs:427](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/engine.mjs#L427)).
5. **False results get reused.** Chat history and `history.md` (`personality.complete`) save the unverified text, and it becomes context for later turns.

> [!IMPORTANT]
> This follows the project's own rule from the plan: **code enforces, prompts advise**. A small local model (`gemma4:31b-mlx`) will keep writing confident text. The fix is to make that text **unable to count as proof**, not to plead with the model.

## 3. The mechanism: receipts, outcomes, and commitments

Core principle: **only code can say that something happened.** The model writes the story, and code-generated *receipts* are the evidence. Anything the model says that a receipt doesn't back is labelled unverified, and the system never passes it on as fact.

```mermaid
flowchart TD
  A["Delegation request (task)"] --> G{"Capability gate: receiver has an action tool matching the intent?"}
  G -- no --> D["Denied in code: 'Mayur has no action tools, use question mode'"]
  G -- yes --> R["Receiver run"]
  R --> T["Tool calls"] --> E["Effect receipts (engine-written): proposed / approved / applied+verified / rejected / failed"]
  R --> F["Model's final text"]
  F --> C{"Claim gate: action or future-promise claims backed by receipts or commitments?"}
  E --> C
  C -- "no, first time" --> X["Inject engine correction: 'No tool changed anything. Use a tool or state the blocker.'"] --> R
  C -- "no, after retry" --> U["outcome = unverified_claim"]
  C -- yes --> O["Outcome computed by code"]
  U --> P["Structured reply to parent: outcome + receipts + text marked unverified"]
  O --> P
  P --> H["Chat/history/memory store the outcome tag"]
```

### Layer 1: Effect receipts (ground truth)
- New table `run_effects(id, run_id, approval_id, tool_instance_id, kind, object_type, object_ref, status, verified_at, detail_json)`.
- The **engine** writes it at the points that already exist: proposal creation ([engine.mjs:350](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/engine.mjs#L350)), approval decisions ([engine.mjs:660-712](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/engine.mjs#L660-L712)), automatic writes, and reminder scheduling.
- Statuses: `proposed → approved → applied → verified`, or `rejected` / `failed`.

### Layer 2: Postcondition checks (verify the world, not the log)
- Add an optional `verify(effect, ctx)` to the tool type interface. After an approved change runs, the engine checks the real world:
  - `sqlite_table_creator`: does the table exist in `sqlite_master`, and do its columns match the approved schema?
  - `sqlite_log`: does the row now match the previewed values?
  - `file_writer`: does the file's hash match the previewed bytes?
  - `self_reminder`: does the trigger row exist with the stated time?
- A receipt becomes `verified` only after the check passes. This catches the "committed but silently failed" case.

### Layer 3: Code-computed run outcome (replaces the meaning of plain "done")
Computed at [engine.mjs:516](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/engine.mjs#L516) from the mode and the receipts. The model never sets it:

| Outcome | Rule |
|---|---|
| `completed` | task/chat-action run with ≥1 `verified` effect and none failed |
| `awaiting_approval` / `proposed` | effects exist but aren't applied yet |
| `answered` | question mode, read-only tools |
| `no_action` | task mode, **zero effects** (run 187 lands here no matter what the text says) |
| `blocked` | the model explicitly reports a blocker (see the optional finish tool) |
| `unverified_claim` | the claim gate failed after a retry |
| `partial` / `failed` | some or all effects rejected or failed |

Store it on `runs.outcome` and in the `done` event payload. `state` remains the lifecycle; `outcome` is the result.

### Layer 4: Capability gate on delegation (stop it before it starts)
- In `prepare()`: if `mode === "task"` and `toolCapabilities(recipient.tools).files === false` (no `propose`/`write` tools), **deny**. The error says to use question mode. Run 186/187 would have been refused at Neemo's call, and Neemo would have had to tell you "the DBA has no table tools".
- Stronger optional version: the `agent_message` call carries an `intent` enum (`sqlite_schema`, `sqlite_rows`, `file_write`, `schedule`, …). Code checks that the receiver has a matching tool type.
- Generate the teammate tool description from the receiver's real tools ([engine.mjs:400](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/engine.mjs#L400)), e.g. `Actions: none (answers only)` or `Actions: SQLite Table Creator, SQLite Log(securities_tx)`. The sender then routes better before it ever hits the gate.

### Layer 5: Claim gate on the final message
Used only in task mode and in chats where the request asks for an action, so normal Q&A isn't affected.
1. **Deterministic floor (always on):** a task with zero effects becomes `no_action`. The text alone can't change that.
2. **Claim detection:** look for past-tense action verbs (created, added, updated, renamed, deleted, saved, scheduled, sent, logged) plus an object, and for future promises (I will / I'll / will be flagged / will default / tomorrow / every day). Match each one against receipts and commitments.
3. **One corrective retry:** if a claim has no backing, don't finish. Append an engine-authored tool message: *"Verification: no tool in this run changed anything. Call the right tool, or reply that you couldn't do it and why."* This costs one Energy step and is capped at one retry, so it can't loop.
4. Still unbacked after the retry: outcome is `unverified_claim`, and the text is stored with a code-generated warning.
5. **Optional stronger extractor:** a second Ollama call with a strict JSON `format` schema that only lists claims (`{claims:[{verb, object, tense}]}`). Code still does the matching. Run it only when the regex finds something and the effects are empty or partial. LLMs pull out claims well enough, but they shouldn't make the pass/fail call.

**Optional structured finish:** add an automatic `finish_task({status: done|blocked|needs_input, summary})` tool, the same way `self_reminder`/`remember` are added today. Code rejects `status: done` in task mode when no effects exist. If the model ignores it and answers in plain text, Layers 3 and 5 still apply. That makes it a nice-to-have, not something the system relies on.

### Layer 6: Structured delegation replies (stop the cascade)
Change `reply()` to return:
```json
{
  "runId": 187, "agentName": "Mayur Deshmukh", "state": "done",
  "outcome": "no_action",
  "effects": [],
  "verified": false,
  "note": "Receiver performed no actions. Any claim of changes in 'reply' is unverified.",
  "reply": "<model text>"
}
```
The parent model now sees a code-written fact next to the prose. The parent's own outcome **inherits** from the child: a parent can't be `completed` for a delegated action unless the child's effects are verified. Happy Singh would show you "Neemo reports the DBA took no action" instead of "created".

### Layer 7: Commitments ledger (the "promises but never delivers" case)
- New table `commitments(id, run_id, agent_id, owner_id, text, kind, due_at, backing_type, backing_id, acceptance_json, status)`, with status `open | fulfilled | broken | cancelled`.
- Only tools create commitments: `self_reminder` (extended with an `expect` field, e.g. "a row exists in securities_tx for today"), pending approvals, triggers, or a persisted policy (a skill/playbook or a column default).
- The claim gate treats a future-tense promise with no backing as a failure, exactly like a past-tense claim.
- **Watchdog** in the trigger service ([triggers/service.mjs](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/triggers/service.mjs)): once `due_at` passes, check the linked run's receipts against `acceptance_json`. If they match, the commitment is `fulfilled`; otherwise it's `broken`, which posts an Inbox item and marks the agent's reliability.
- Approvals left pending also show here as `open`, so nothing quietly disappears.

### Layer 8: Truth hygiene for memory and history
- Store each chat turn and `history.md` entry with its outcome. When history is fed back ([engine.mjs:408](file:///Users/hirenparmar/Documents/workspace/lab-agents/src/runs/engine.mjs#L408)), unverified turns get a prefix such as `[unverified: no actions were taken]`.
- `remember` proposals from `no_action`/`unverified_claim` runs get tagged `source: unverified` and never auto-activate. This reuses the existing `source: web` rule.
- **Ground state beats memory:** an agent with a SQLite tool gets a one-line live snapshot ("Your tables: none"). Run 190, the "rename", would have hit reality right away.

### Layer 9: UI
- Run page badge (Completed ✓ / No action taken / Unverified claim ⚠ / Awaiting approval).
- Chat bubbles show receipt chips ("✓ Created table `securities_tx`, approval #42, verified"). A reply with claims but no receipts gets a warning strip.
- Inbox section **Broken commitments**. Settings shows a per-agent and per-model reliability score: the share of task runs ending `no_action`/`unverified_claim`. That helps you choose models.

### Layer 10: Prompting (advisory only, last)
- "Never say an action happened unless a tool result in this run confirms it. If you lack a tool, say so."
- Put the agent's real action list in the system prompt: `Your actions: none` is very clear even to a small model.

## 4. Phased delivery

### Process for every phase
Each phase goes through these four steps in order. A phase is not finished until all four are done.

1. **Implement**: code, migration (if any), and an update to the related user doc (`docs/agent-aware.md`, `docs/sqlite-tools.md`, …).
2. **Unit test**: new tests for the phase, and the full `npm test` must pass.
3. **Browser validation**: run through the phase's checklist in a real browser against the QA instance (below).
4. **Commit**: one or more small commits with clear messages, pushed only when you ask.

### QA environment (used by every phase)
- **Separate instance:** `PORT=8788 DATA_DIR=./data/qa-local npm start`. Your live app on 8787 and `data/nas-local` are not touched. `data/` is already ignored by git.
- **Test account:** a local admin `qa-tester` created with `npm run admin:create`. The generated password is kept outside the repo in the agent's scratch folder.
- **Scripted brain:** a fake Ollama server (`test-support/scripted-ollama.mjs`, port 11500) that replays a fixed script, for example the DBA replying "I have created the table" without calling a tool. This makes browser checks repeatable. A real-model smoke check against the Mac Ollama is optional.
- **Fixture team:** EA → CFO → DBA (DBA with no tools), the same shape as runs 184–187.

### Phases

| Phase | Scope (layers) | Unit tests | Browser validation | Commit(s) |
|---|---|---|---|---|
| **0. Harness** | QA instance, scripted fake Ollama, fixture team, regression test that reproduces runs 184–187 | Regression test captures today's behaviour (DBA "creates" a table with no effects) | Sign in as `qa-tester` on 8788, reproduce the false "created" chain in Chat | `Add a scripted brain and QA fixture for outcome validation` |
| **1. Delegation gate** | Layer 4 + Layer 10: deny task-mode delegation to agents with no action tools; teammate tool descriptions list real actions; "Your actions: …" in the system prompt | Gate denies task / allows question; descriptions match tools; existing Agent Aware tests still pass | EA → CFO → DBA task now shows `agent_message_denied` on the run page, and the CFO tells the user the DBA can't do it | `Refuse delegated tasks to agents without action tools`, `Describe teammates by their real actions` |
| **2. Receipts + outcomes** | Layers 1 + 3: `run_effects` table (migration 016), engine records effects, code-computed `runs.outcome`; outcome badge on the run page | Each outcome rule (completed / proposed / awaiting_approval / answered / no_action / failed); restart keeps effects; approval decisions write effects | Run pages show badges: an approved SQLite table shows **Completed**, a text-only task shows **No action taken** | `Record run effects and compute outcomes in code`, `Show run outcome badges` |
| **3. Structured replies** | Layer 6: `reply()` returns outcome, effects, `verified`, note; parent outcome inherits the child's; chat bubbles show receipt chips or a warning strip | Parent receives `verified:false` for a no-action child; inheritance rules; the shape change in `agent-messages.test.mjs` | With the gate temporarily off, the EA reply shows a warning "no action was taken" instead of "created" | `Return verified outcomes to delegating agents`, `Show receipts and warnings in chat` |
| **4. Claim gate** | Layer 5 (deterministic): detect action and promise claims in action-mode runs, one corrective retry, then `unverified_claim` | Claim detection (true and false positives), retry capped at one, Q&A runs untouched, energy accounting | The scripted DBA claims "created" → the run log shows the engine correction → the final run is marked **Unverified claim** | `Challenge unbacked action claims once before finishing` |
| **5. Postconditions** | Layer 2: optional `verify()` on tool types for SQLite create/drop/log, file writer, self reminder | Each verifier passes on the real change and fails on a tampered or missing result | Approve a table creation → the receipt shows **verified**; a forced failure shows **failed** | `Verify approved changes against the real world` |
| **6. Commitments** | Layer 7: `commitments` table (migration 017), `self_reminder` `expect`, unbacked promises fail the claim gate, watchdog in the trigger service, Inbox **Broken commitments** | Fake-clock watchdog: fulfilled, broken, cancelled; survives restart | Make a scheduled promise, advance via a short reminder → Inbox shows a fulfilled or broken commitment | `Track agent commitments and flag broken ones` |
| **7. Truth hygiene** | Layer 8 + rest of Layer 9: chat/history/memory tagged with outcome, `source: unverified` for memory proposals, live table snapshot for SQLite agents, per-agent reliability in Settings | History injection carries tags; unverified memory never auto-activates; snapshot reflects real tables | Ask to "rename the table" after a failed creation → the agent states the table doesn't exist; Settings shows a reliability score | `Tag unverified turns in history and memory`, `Ground SQLite agents in live table state` |
| 8. (optional) | JSON claim extractor, `finish_task` tool | Extractor matching; `finish_task` rules | Same as phase 4 with paraphrased claims | `Extract action claims with a structured brain call` |

**Regression goal across phases:** at the end of phase 1 the original chain is refused. With the gate disabled (test-only flag), phases 2–4 still make sure the user never receives "created" without either a verified receipt or a visible warning.

## 5. Trade-offs and risks
- **False positives** from the claim regex (e.g. "I created a draft below" in an answer): limited by running it only on action-mode runs and by the one-retry cap.
- **Extra latency/energy:** at most one corrective step, and an extractor call only when needed.
- **Legitimate no-op tasks** ("nothing needed changing"): fine. The outcome is `no_action` and the text is honest; only *claims* get flagged.
- **Breaking change** to the `reply()` shape: the parent prompt and the tests in `agent-messages.test.mjs` need updating. The new fields are additive, though.
