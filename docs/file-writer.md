# File Writer

Use File Writer to save agent output as a new UTF-8 text file, such as a Markdown report, CSV export, or JSON snapshot. You review the destination and exact text before approving. Each file can contain up to 16 KiB. Use a fresh filename for each report.

## Configure a writable share

Create a dedicated output directory on the host. Give the Lab Agents container user write access to that directory. Add a bind mount under the Lab Agents service in Docker Compose and register its container path as a writable tool mount. For example, add these entries to your existing service configuration.

```yaml
volumes:
  - /volume1/docker/lab-agents-outputs:/agent-outputs
environment:
  LAB_AGENTS_MOUNTS: '[{"id":"agent-outputs","directory":"/agent-outputs","mode":"write"}]'
```

Keep the app's existing `/data` mount and preserve any existing records in `LAB_AGENTS_MOUNTS`. Recreate the container to apply the share configuration. Use a filesystem that supports hard links, which File Writer uses to publish a complete file while leaving existing files intact.

## Set up the tool

1. Open **Tools → Files → File Writer → Set up**.
2. Select the writable share. Enter an existing folder such as `reports/daily`, or leave it blank to use the share root.
3. Save the setup and attach it to your agent. The existing tool rules place web access and file-changing tools on separate agents.
4. Ask the agent to save its output to a relative filename, such as `summary-2026-11-26.md`. Any subfolder in the filename must already exist.
5. Open the run and review **Waiting for your approval**. Approve to create the file or reject to leave the folder unchanged.
