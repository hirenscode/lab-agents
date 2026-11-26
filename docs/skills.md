# Skills

A Skill is a reusable Markdown playbook that you own. Write a procedure once, then attach it to the agents that carry it out.

1. Open **Skills** and choose **New skill**. Give it a name and write the instructions in Markdown.
2. Open an agent, select the playbook under **Skills**, and save. An agent can have up to four skills.
3. Check the run's **Skills** panel to see which revisions it started with. When you edit a skill, its attached agents automatically use the new revision on new runs.

Keep the most important steps at the top. The agent's context budget limits how much of each skill it can read, especially when a run has several playbooks or long tool descriptions.

Archive a skill to skip it on new runs. Restoring it makes it available again to agents that are still attached. To remove it from an individual agent, clear its checkbox in the agent editor.

## Example playbook

**Daily market close**

1. Resolve the requested market date using the exchange's time zone.
2. Look up the close and the holdings snapshot for that date using the configured tools.
3. Report the date, source, close, and calculated unrealized profit or loss. Say which input is missing if the calculation is unavailable.

Playbooks guide how an agent uses its existing tools. The agent's tool configuration and approval requirements govern what it can do.
