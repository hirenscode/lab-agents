import React, { useRef, useState } from "react";
import { Button as HexButton, Dropdown, DropdownItem, Icon, Input, TextArea, useDesignTokens } from "@hirenscode/hexagon-ui";
import { Button, Card, Choice, ConfirmDialog, Empty, ErrorText, Field, Heading, Link, Status, Notice } from "./common.jsx";
import { agentAwareTrigger, typeInfo } from "./model.mjs";

function typeLabel(id) {
  return typeInfo[id] ?? [id, "System", ""];
}

function setupSummary(tool, data, label, description) {
  const { tableId, agentId, allowedDomains, mountId, folder } = tool.scope;
  let scope;
  if (tableId !== undefined) scope = data.sqliteTables.find(({ id }) => id === tableId)?.name ?? "Table unavailable";
  else if (agentId !== undefined) scope = data.agents.find(({ id }) => id === agentId)?.name ?? "Receiving agent unavailable";
  else if (allowedDomains?.length) scope = allowedDomains.join(", ");
  else if (mountId) scope = [mountId, folder].filter(Boolean).join("/");
  return [tool.name === label ? "" : label, scope || description].filter(Boolean).join(" · ");
}

function SetupActions({ name, disabled, onEdit, onDelete }) {
  const { theme } = useDesignTokens();
  const trigger = useRef(null);
  return <Dropdown theme={theme} placement="bottom-end" disabled={disabled}
    onKeyDown={(event) => { if (event.key === "Escape") trigger.current?.focus(); }}
    trigger={<HexButton ref={trigger} variant="text" size="small" disabled={disabled} aria-label={`Actions for ${name}`}>
      Actions <Icon name="chevronDown" size={16} aria-hidden="true" />
    </HexButton>}>
    <DropdownItem onClick={onEdit}>Edit setup</DropdownItem>
    <DropdownItem onClick={onDelete}>Delete setup</DropdownItem>
  </Dropdown>;
}

export function ToolLibrary({ api, data, refresh, selection = [], onUse, onBack, edit, sourceAgentId }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [setup, setSetup] = useState(edit ? { type: data.types.find(({ id }) => id === edit.type), tool: edit } : null);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState(false);
  const agentsUsingSetup = deleting ? data.agents.filter(({ tools }) => tools.some(({ id }) => id === deleting.id)) : [];
  const recipients = data.agents.filter(({ id }) => id !== sourceAgentId && agentAwareTrigger(data.triggers[id])?.enabled);
  const types = data.types.filter(({ id }) => {
    const [name, group, description] = typeLabel(id);
    return (category === "All" || group === category) && (name + " " + description).toLowerCase().includes(query.toLowerCase());
  });
  const saved = data.tools.flatMap((tool) => {
    const [name, group, description] = typeLabel(tool.type);
    if (category !== "All" && group !== category) return [];
    const summary = setupSummary(tool, data, name, description);
    return `${tool.name} ${summary}`.toLowerCase().includes(query.toLowerCase()) ? [{ tool, summary }] : [];
  });
  async function save(type, name, scope, tool) {
    setBusy(true);
    setError("");
    try {
      const savedTool = await api(tool ? `/tools/${tool.id}` : "/tools", {
        method: tool ? "PUT" : "POST", body: { type: type.id, permission: type.permission, name, scope },
      });
      await refresh();
      setSetup(null);
      onUse?.(savedTool);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function deleteSetup() {
    setBusy(true);
    setError("");
    setDeleting(null);
    try {
      await api(`/tools/${deleting.id}`, { method: "DELETE" });
      await refresh();
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function start(type) {
    if (Object.keys(type.scopeSchema.properties).length) setSetup({ type });
    else await save(type, typeLabel(type.id)[0], {});
  }
  return <section>
    <Heading title={setup ? (setup.tool ? "Edit tool setup" : "Set up tool") : "Tools library"}
      description={setup ? typeLabel(setup.type.id)[2] : "Choose a tool type or reuse a saved setup."}
      action={onBack && <Button onClick={onBack}>Back to agent</Button>} />
    <ErrorText message={error} />
    {setup ? <ToolSetup key={setup.tool?.id ?? setup.type.id} {...setup} mounts={data.mounts} recipients={recipients} tables={data.sqliteTables} busy={busy}
      onSubmit={(name, scope) => save(setup.type, name, scope, setup.tool)} onCancel={() => { setError(""); setSetup(null); }} /> : <>
      <div className="toolbar">
        <div className="tool-search"><Input type="search" aria-label="Search tools" placeholder="Search tools" value={query}
          leftIcon={<Icon name="search" size={16} aria-hidden="true" />} onChange={(e) => setQuery(e.target.value)} /></div>
        <div className="segmented" aria-label="Tool category">
          {["All", "Files", "Data", "Web", "System"].map((group) => <Button key={group} variant={category === group ? "primary" : "plain"} aria-pressed={category === group}
            onClick={() => setCategory(group)}>{group}</Button>)}
        </div>
      </div>
      <h2 className="section-label">Tool types</h2>
      {types.length ? <div className="tool-grid">{types.map((type) => {
        const [label, group, description] = typeLabel(type.id);
        const config = Object.keys(type.scopeSchema.properties).length > 0;
        const attached = !config && data.tools.some((tool) => tool.type === type.id && selection.includes(tool.id));
        return <Card key={type.id} className="tool-card">
          <div className="card-top"><Icon name={group === "Files" ? "folder" : group === "Data" ? "list" : group === "Web" ? "wifi" : "settings"} size={19} aria-hidden="true" />
            <Status state={type.permission === "propose" ? "awaiting_approval" : "idle"}>
              {type.id === "agent_message" ? "Agent communication" : type.permission === "propose" ? "Needs approval" : "Read only"}
            </Status></div>
          <h3>{label}</h3><p>{description}</p>
          {type.setupHint && <small className="muted">{type.setupHint}</small>}
          <div className="tool-footer"><small>{type.id === "agent_message" ? "One receiving agent" : type.id === "weather" ? "Open-Meteo only" : type.id === "web_search" ? "Brave Search" : type.scopeSchema.properties.tableId ? "One managed SQLite table" : config ? group === "Web" ? "Allowed hostnames" : "Allowed folder" : "Static"}</small>
            <Button disabled={busy || attached} onClick={() => start(type)}>{attached ? "Added" : config ? "Set up" : onUse ? "Add to agent" : "Save setup"}</Button></div>
        </Card>;
      })}</div> : <Card><Empty title="No matching tool types">Try a different search or category.</Empty></Card>}
      <h2 className="section-label">Saved tool setups</h2>
      {!saved.length ? <Card><Empty title="No saved setups here">Configured tool instances appear here.</Empty></Card> :
        <Card><ul className="saved-tools" role="list">{saved.map(({ tool, summary }) => {
          const attached = selection.includes(tool.id);
          const editSetup = () => {
            setError("");
            setSetup({ type: data.types.find(({ id }) => id === tool.type), tool });
          };
          return <li className={onUse ? "saved-tool saved-tool-picker" : "saved-tool"} key={tool.id}>
            <div>
              <h3>{tool.name}</h3>
              {summary && <p>{summary}</p>}
            </div>
            {onUse ? <div className="actions">
              <Button variant="plain" onClick={editSetup}>Edit setup</Button>
              <Button disabled={attached} variant="primary" onClick={() => onUse(tool)}>{attached ? "Added" : "Add to agent"}</Button>
            </div> : <SetupActions name={tool.name} disabled={busy} onEdit={editSetup}
              onDelete={() => setDeleting(tool)} />}
          </li>;
        })}</ul></Card>}
    </>}
    {deleting && <ConfirmDialog title={`Delete ${deleting.name}?`} confirmation="Delete setup"
      onConfirm={agentsUsingSetup.length ? undefined : deleteSetup} onClose={() => setDeleting(null)}>
      {agentsUsingSetup.length > 0 && <>
        <p>Remove this setup from these agents before deleting it.</p>
        <ul>{agentsUsingSetup.map(({ id, name }) => <li key={id}><Link href={`#agents/${id}/edit`}>{name}</Link></li>)}</ul>
      </>}
    </ConfirmDialog>}
  </section>;
}

function ToolSetup({ type, tool, mounts, recipients, tables, busy, onSubmit, onCancel }) {
  const [name, setName] = useState(tool?.name ?? typeLabel(type.id)[0]);
  const [scope, setScope] = useState(tool?.scope ?? {});
  const properties = type.scopeSchema.properties;
  const choices = mounts.filter((mount) => type.permission !== "propose" || mount.mode === "write");
  const validScope = (!properties.mountId || choices.some(({ id }) => id === scope.mountId))
    && (!properties.agentId || recipients.some(({ id }) => id === scope.agentId))
    && (!properties.tableId || tables.some(({ id }) => id === scope.tableId));
  const { allowedDomains: _domains, ...initialScope } = scope;
  function submit(event) {
    event.preventDefault();
    if (!validScope) return;
    const data = new FormData(event.currentTarget);
    const updated = { ...initialScope };
    if (properties.mountId) updated.folder = data.get("folder");
    if (properties.allowedDomains) updated.allowedDomains = data.get("domains").split(/[\n,]+/).map((item) => item.trim()).filter(Boolean);
    onSubmit(name, updated);
  }
  return <Card className="panel narrow">
    <form className="stack" onSubmit={submit}>
      <Field label="Setup name"><Input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
      {properties.mountId && <>
        <div className="form-grid">
          <Field label="Share"><Choice value={scope.mountId} placeholder="Select a mounted share"
            onChange={(mountId) => setScope({ ...scope, mountId })}
            options={choices.map(({ id, mode }) => ({ value: id, label: `${id} · ${mode}` }))} /></Field>
          <Field label="Folder within share" hint={type.id === "file_writer"
            ? "Enter an existing folder, or leave blank to use the share root."
            : "Leave blank to use the share root."}>
            <Input name="folder" defaultValue={scope.folder ?? ""} placeholder={type.id === "file_writer" ? "reports/daily" : "family/photos"} />
          </Field>
        </div>
        {!choices.length && <Notice>A suitable mounted share is required. Configure tool mounts in Docker before using this tool.</Notice>}
      </>}
      {properties.agentId && <>
        <Field label="Receiving agent"><Choice value={scope.agentId} placeholder="Select an Agent Aware agent"
          onChange={(agentId) => setScope({ ...scope, agentId })}
          options={recipients.map(({ id, name }) => ({ value: id, label: name }))} /></Field>
        {!recipients.length && <Notice>Enable Agent Aware on the receiving agent first.</Notice>}
      </>}
      {properties.tableId && <>
        <Field label="SQLite table"><Choice value={scope.tableId} placeholder="Select a managed table"
          onChange={(tableId) => setScope({ ...scope, tableId })}
          options={tables.map(({ id, name }) => ({ value: id, label: name }))} /></Field>
        {!tables.length && <Notice>Approve a table creation before setting up this tool.</Notice>}
      </>}
      {properties.allowedDomains && <Field label="Allowed hostnames" hint="Enter one exact hostname per line.">
        <TextArea name="domains" rows="4" required defaultValue={scope.allowedDomains?.join("\n")} placeholder="example.com" />
      </Field>}
      <div className="actions end"><Button onClick={onCancel}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !validScope}>Save setup</Button></div>
    </form>
  </Card>;
}
