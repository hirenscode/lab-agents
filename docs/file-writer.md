# File Writer

Use File Writer to create and maintain UTF-8 text files, such as Markdown reports, CSV exports, or JSON snapshots. The same agent can propose later updates to a file it created through File Writer once ownership tracking is available. Each file can contain up to 16 KiB.

You review the destination and exact new text before approving. An update also shows the previous text. Lab Agents checks that the file still matches the reviewed version before saving. Files that predate ownership tracking and files created outside Lab Agents are protected. Use a new filename to start an agent-maintained copy.

## Configure a writable share

Create a dedicated output directory on the host. Give the Lab Agents container user write access to that directory. Add a bind mount under the Lab Agents service in Docker Compose and register its container path as a writable tool mount. For example, add these entries to your existing service configuration.

```yaml
volumes:
  - /volume1/docker/lab-agents-outputs:/agent-outputs
environment:
  LAB_AGENTS_MOUNTS: '[{"id":"agent-outputs","directory":"/agent-outputs","mode":"write"}]'
```

Keep the app's existing `/data` mount and preserve any existing records in `LAB_AGENTS_MOUNTS`. Recreate the container to apply the share configuration. Use a filesystem that supports hard links. Lab Agents uses hidden `.lab-agents-write-*` entries to track the exact files agents have created.

## Set up the tool

1. Open **Tools → Files → File Writer → Set up**.
2. Select the writable share. Enter an existing folder such as `reports/daily`, or leave it blank to use the share root.
3. Save the setup and attach it to your agent. The existing tool rules place web access and file-changing tools on separate agents.
4. Ask the agent to save its output to a relative filename, such as `summary-2026-11-26.md`. Any subfolder in the filename must already exist.
5. Review the request in Chat, **Inbox**, or the run. Approve or reject the creation or update. To give that agent standing approval to maintain the same file, select **Allow this agent to update this file in the future** before approving.

Standing approval covers updates to that exact owned file. New files and other paths still require review. Automatic updates appear in the run log. Revoke standing approval from **Inbox → Standing file approvals**.
