import React, { useEffect, useState } from "react";
import { Checkbox, Icon, Input, RadioGroup, Table, TextArea } from "@hirenscode/hexagon-ui";
import { Button, Card, Choice, ConfirmDialog, Empty, ErrorText, Field, Heading, Link, Status, Notice } from "./common.jsx";
import { activeStates, agentAwareTrigger, formatDate, latestRun, localZone, makeTrigger, triggerLabel, zones } from "./model.mjs";
import { ToolLibrary } from "./Tools.jsx";
import { ExportAgent } from "./AgentTransfer.jsx";

export function DuplicateFinderPreset({ api, data, refresh, go }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writable = data.mounts.filter(({ mode }) => mode === "write");
  const [mountId, setMountId] = useState("");
  async function createPreset(event) {
    event.preventDefault();
    if (!writable.some(({ id }) => id === mountId)) return;
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const agent = await api("/presets/duplicate-finder", { method: "POST", body: {
        scope: { mountId, folder: form.get("folder") },
      } });
      await refresh();
      go(`agents/${agent.id}/edit`);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <>
    <Heading title="Duplicate Finder" back={{ href: "#agents/new", label: "New agent" }}
      description="Scan a NAS share and review duplicate files before moving them to quarantine." />
    <Card className="panel preset"><form className="stack" onSubmit={createPreset}>
      <ErrorText message={error} />
      <div className="form-grid">
        <Field label="Writable share"><Choice value={mountId} onChange={setMountId} placeholder="Select a share"
          options={writable.map(({ id }) => ({ value: id, label: id }))} /></Field>
        <Field label="Folder within share"><Input name="folder" placeholder="Share root" /></Field>
      </div>
      {!writable.length && <Notice>Configure a writable tool mount to use Duplicate Finder.</Notice>}
      <div className="actions"><Button onClick={() => go("agents/new")}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy || !writable.some(({ id }) => id === mountId)}>Create preset</Button></div>
    </form></Card>
  </>;
}

const agentColumns = [
  { key: "agent", label: "Agent" },
  { key: "status", label: "Status" },
  { key: "trigger", label: "Trigger" },
  { key: "tools", label: "Tools" },
  { key: "actions", label: "Actions" },
];

export function Agents({ api, data, refresh, go, act }) {
  const rows = data.agents.map((agent) => {
    const run = latestRun(data.runs, agent.id);
    const active = activeStates.has(run?.state);
    const triggers = data.triggers[agent.id] ?? [];
    const awareness = agentAwareTrigger(triggers);
    const trigger = triggers.find(({ enabled, kind, spec }) => enabled && kind !== "agent_aware" && !spec.reminder);
    const scheduled = trigger && trigger.kind !== "manual";
    const state = active ? run.state : scheduled ? "scheduled" : "idle";
    return {
      id: agent.id,
      agent: <><Link className="agent-name" href={`#agents/${agent.id}/edit`}>{agent.name}</Link>
        {agent.config.description && <p className="cell-caption">{agent.config.description}</p>}</>,
      status: <><Status state={state} />
        {!!run?.queuePosition && <small className="cell-caption">Queue position {run.queuePosition}</small>}</>,
      trigger: <>{triggerLabel(!scheduled && awareness?.enabled ? awareness : trigger)}
        {scheduled && awareness?.enabled && <small className="cell-caption">Agent Aware</small>}</>,
      tools: agent.tools.map(({ name }) => name).join(", ") || "None",
      actions: <div className="row-actions">
        <Link href={`#chat/${agent.id}`}>Chat</Link>
        {run && <Link href={`#runs/${run.id}`}>Run log</Link>}
        {active ? <Button variant="danger" onClick={() => act(async () => {
          await api(`/runs/${run.id}/kill`, { method: "POST" }); await refresh();
        })}>Kill</Button> : <Button onClick={() => act(async () => {
          const created = await api(`/agents/${agent.id}/runs`, { method: "POST" }); await refresh(); go(`runs/${created.id}`);
        })}>{state === "scheduled" ? "Spawn now" : "Spawn"}</Button>}
      </div>,
    };
  });
  return <>
    <Heading title="Agents" description="Create, run, and stop agents that work on your NAS."
      action={<><Button onClick={() => go("agents/hierarchy")}>Hierarchy</Button>
        <Button onClick={() => go("agents/import")}>Import agent</Button>
        <Button variant="primary" onClick={() => go("agents/new")}><Icon name="plus" size={16} aria-hidden="true" /> New agent</Button></>} />
    {!rows.length ? <Card>
      <Empty title="No agents yet" action={<Button variant="primary" onClick={() => go("agents/new")}>Create your first agent</Button>}>
        Choose a brain, add tools, and decide when it should run.
      </Empty>
    </Card> : <>
      <Card className="agents-desktop">
        <Table className="agents-table" data={rows} columns={agentColumns}
          sortable={false} striped={false} role="region" aria-label="Agents table" tabIndex={0} />
      </Card>
      <ul className="agent-cards" aria-label="Agents">
        {rows.map((row) => <li key={row.id}>
          <Card padding="small" className="agent-card">
            <div className="agent-card-heading"><div>{row.agent}</div><div>{row.status}</div></div>
            <dl className="agent-card-facts">
              <dt>Trigger</dt><dd>{row.trigger}</dd>
              <dt>Tools</dt><dd>{row.tools}</dd>
            </dl>
            {row.actions}
          </Card>
        </li>)}
      </ul>
    </>}
  </>;
}

const triggerFields = new Set(["trigger", "once", "minutes", "time", "timeZone", "days", "mountId", "folder", "catchUp"]);

const energyFields = [
  ["maxSteps", "Max steps", 12, 1, 50],
  ["maxSeconds", "Time limit (seconds)", 300, 1, 3600],
  ["maxTokens", "Token budget", 16000, 64, 128000],
  ["contextTokens", "Context size", 8192, 512, 8192],
];

function dateInput(value) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function AgentEditor({ agent, data, api, refresh, go }) {
  const triggers = data.triggers[agent?.id] ?? [];
  const trigger = triggers.find(({ kind, spec }) => kind !== "agent_aware" && !spec.reminder);
  const awareness = agentAwareTrigger(triggers);
  const [form, setForm] = useState(() => ({
    name: agent?.name ?? "", description: agent?.config.description ?? "", task: agent?.config.task ?? "",
    brainId: agent?.brain_pref ?? "", model: agent?.config.model ?? "", ifUnavailable: agent?.config.ifUnavailable ?? "fallback",
    energy: Object.fromEntries(energyFields.map(([key, , fallback]) => [key, agent?.config.energy?.[key] ?? fallback])),
    toolIds: agent?.tools.map(({ id }) => id) ?? [],
    teamIds: agent?.config.teamIds ?? [],
    skillIds: agent?.skillIds ?? [],
    trigger: trigger?.kind ?? "manual", once: dateInput(trigger?.spec.at), minutes: trigger?.spec.minutes ?? 30,
    time: trigger?.spec.time ?? "02:00", timeZone: trigger?.spec.timeZone ?? localZone,
    days: trigger?.spec.days ?? [0, 1, 2, 3, 4, 5, 6], mountId: trigger?.spec.mountId ?? "",
    folder: trigger?.spec.folder ?? "", catchUp: trigger?.spec.catchUp ?? "run_once",
    aware: awareness?.enabled ?? false, awareMode: awareness?.spec.mode ?? "both", soul: "", avatar: "",
  }));
  const [toolPanel, setToolPanel] = useState(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedId, setSavedId] = useState(agent?.id);
  const [savedTrigger, setSavedTrigger] = useState(trigger?.id);
  const [savedAwareness, setSavedAwareness] = useState(awareness);
  const [triggerDirty, setTriggerDirty] = useState(false);
  const set = (key, value) => {
    if (triggerFields.has(key)) setTriggerDirty(true);
    setForm((previous) => ({ ...previous, [key]: value }));
  };
  const team = data.agents.filter(({ id }) => id !== agent?.id &&
    (form.teamIds.includes(id) || agentAwareTrigger(data.triggers[id])?.enabled));
  const teamSize = form.teamIds.length + form.toolIds.length;
  const skills = data.skills.filter(({ id, archived }) => !archived || form.skillIds.includes(id));
  const currentBrain = data.brains.find(({ id }) => String(id) === String(form.brainId));
  const matching = form.toolIds.map((id) => data.tools.find((tool) => tool.id === id)).filter(Boolean);

  async function save(event) {
    event.preventDefault();
    const spawn = event.nativeEvent.submitter?.value === "spawn";
    setBusy(true);
    setError("");
    try {
      const definition = makeTrigger(form.trigger, form);
      const body = { name: form.name, description: form.description, task: form.task,
        brainId: form.brainId ? Number(form.brainId) : null, model: form.model, ifUnavailable: form.ifUnavailable,
        toolIds: form.toolIds, teamIds: form.teamIds, skillIds: form.skillIds,
        energy: Object.fromEntries(Object.entries(form.energy).map(([key, val]) => [key, Number(val)])) };
      const saved = await api(savedId ? `/agents/${savedId}` : "/agents", { method: savedId ? "PUT" : "POST", body });
      setSavedId(saved.id);
      if (!savedTrigger || triggerDirty) {
        const savedSchedule = await api(`/agents/${saved.id}/triggers${savedTrigger ? "/" + savedTrigger : ""}`, {
          method: savedTrigger ? "PUT" : "POST", body: definition,
        });
        setSavedTrigger(savedSchedule.id);
        setTriggerDirty(false);
      }
      if (form.aware !== (savedAwareness?.enabled ?? false) || (form.aware && form.awareMode !== savedAwareness?.spec.mode)) {
        const updated = await api(`/agents/${saved.id}/triggers${savedAwareness ? "/" + savedAwareness.id : ""}`, {
          method: savedAwareness ? "PUT" : "POST",
          body: { kind: "agent_aware", enabled: form.aware, spec: { mode: form.awareMode } },
        });
        setSavedAwareness(updated);
      }
      for (const file of ["soul", "avatar"]) {
        if (!form[file].trim()) continue;
        const path = `/agents/${saved.id}/files/${file}`;
        const old = await api(path);
        await api(path, { method: "PUT", body: { content: form[file], revision: old.revision } });
      }
      if (spawn) {
        const run = await api(`/agents/${saved.id}/runs`, { method: "POST" });
        await refresh();
        go(`runs/${run.id}`);
      } else {
        await refresh();
        go("agents");
      }
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  function useTool(tool) {
    if (!form.toolIds.includes(tool.id)) set("toolIds", [...form.toolIds, tool.id]);
    setToolPanel(null);
  }
  async function archive() {
    setArchiveOpen(false);
    setBusy(true);
    try { await api(`/agents/${agent.id}`, { method: "DELETE" }); await refresh(); go("agents"); }
    catch (error) { setError(error.message); } finally { setBusy(false); }
  }
  if (toolPanel) return <ToolLibrary api={api} data={data} refresh={refresh} selection={form.toolIds}
    edit={toolPanel === true ? null : toolPanel} sourceAgentId={savedId} onUse={useTool} onBack={() => setToolPanel(null)} />;

  return <section className="editor">
    <Heading title={agent ? "Edit " + agent.name : "New agent"} back={{ href: "#agents", label: "Agents" }}
      description="Choose a brain, decide when it should run, and add the tools it needs."
      action={agent ? <><ExportAgent id={agent.id} /><Button onClick={() => go(`agents/${agent.id}/files`)}>Agent files</Button>
        <Button onClick={() => go(`agents/${agent.id}/queue`)}>Task queue</Button>
        <Button onClick={() => go(`agents/${agent.id}/history`)}>Run history</Button></>
        : <Link href="#agents/presets/duplicate-finder">Duplicate Finder preset</Link>} />
    <ErrorText message={error} />
    <form className="editor-stack" onSubmit={save}>
      <Card className="panel">
        <h2>Basics</h2>
        <div className="form-grid">
          <Field label="Name"><Input required maxLength={80} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. HomeHunter" /></Field>
          <Field label="Brain"><Choice value={String(form.brainId)} onChange={(brainId) => setForm({ ...form, brainId, model: "" })}
            options={[{ value: "", label: "Automatic by priority" }, ...data.brains.map(({ id, name }) => ({ value: String(id), label: name }))]} /></Field>
          <Field label="Description"><Input value={form.description} maxLength={300} onChange={(e) => set("description", e.target.value)} /></Field>
          <Field label="Preferred model"><Input value={form.model} maxLength={120} list="brain-models" placeholder="Automatic"
            onChange={(e) => set("model", e.target.value)} /><datalist id="brain-models">
              {(currentBrain?.models ?? data.brains.flatMap(({ models }) => models)).filter((model, index, all) => all.indexOf(model) === index)
                .map((model) => <option key={model} value={model} />)}</datalist></Field>
        </div>
        <Field label="What should it do?"><TextArea required maxLength={4000} rows="3" value={form.task}
          onChange={(e) => set("task", e.target.value)} placeholder="Describe the task the agent should perform." /></Field>
      </Card>
      <Card className="panel">
        <h2>When should it run?</h2>
        <RadioGroup name="trigger" aria-label="Trigger type" className="trigger-options" orientation="horizontal"
          value={form.trigger} onChange={(value) => set("trigger", value)}
          options={[
            { value: "once", label: "Once" }, { value: "schedule", label: "On a schedule" },
            { value: "interval", label: "Every N minutes" }, { value: "file_appears", label: "When a file appears" },
            { value: "manual", label: "Only when I click" },
          ]} />
        <div className="form-grid">
          {form.trigger === "once" && <Field label="Run at"><Input required type="datetime-local" value={form.once} onChange={(e) => set("once", e.target.value)} /></Field>}
          {form.trigger === "interval" && <Field label="Interval (minutes)"><Input required type="number" min="1" max="10080" value={form.minutes} onChange={(e) => set("minutes", e.target.value)} /></Field>}
          {form.trigger === "schedule" && <>
            <Field label="Local time"><Input required type="time" value={form.time} onChange={(e) => set("time", e.target.value)} /></Field>
            <Field label="Time zone"><Input required list="time-zones" value={form.timeZone} onChange={(e) => set("timeZone", e.target.value)} />
              <datalist id="time-zones">{["UTC", ...zones.filter((zone) => zone !== "UTC")].map((zone) => <option key={zone}>{zone}</option>)}</datalist></Field>
            <fieldset className="day-options"><legend>Days</legend>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label, index) =>
                <Checkbox key={label} label={label} size="small" checked={form.days.includes(index)} onChange={(event) =>
                  set("days", event.target.checked ? [...form.days, index] : form.days.filter((day) => day !== index))} />)}
            </fieldset>
          </>}
          {form.trigger === "file_appears" && <>
            <Field label="Watch share"><Choice value={form.mountId} onChange={(value) => set("mountId", value)}
              placeholder="Select share" options={data.mounts.map(({ id }) => ({ value: id, label: id }))} /></Field>
            <Field label="Folder within share"><Input placeholder="Share root" value={form.folder} onChange={(e) => set("folder", e.target.value)} /></Field>
          </>}
          <Field label="If the brain is asleep"><Choice value={form.ifUnavailable} onChange={(value) => set("ifUnavailable", value)}
            options={[{ value: "wait", label: "Wait until it returns" }, { value: "fallback", label: "Use another brain" },
              { value: "skip", label: "Skip this run" }]} /></Field>
          {form.trigger !== "manual" && <Field label="Missed occurrences"><Choice value={form.catchUp} onChange={(value) => set("catchUp", value)}
            options={[{ value: "run_once", label: "Run once on return" }, { value: "skip", label: "Skip missed runs" }]} /></Field>}
        </div>
        <div className="agent-awareness stack">
          <Checkbox label="Agent Aware" checked={form.aware} onChange={(e) => set("aware", e.target.checked)} />
          {form.aware && <Field label="Accept messages"
            hint="Agents you own can contact this agent with an Agent Message tool.">
            <Choice value={form.awareMode} onChange={(value) => set("awareMode", value)}
              options={[{ value: "both", label: "Questions and delegated tasks" },
                { value: "question", label: "Questions only" }, { value: "task", label: "Delegated tasks only" }]} />
          </Field>}
        </div>
      </Card>
      <Card className="panel">
        <h2>Personality and Energy</h2>
        {!agent && <div className="form-grid">
          {["soul", "avatar"].map((key) => <Field key={key} label={key === "soul" ? "Soul (optional)" : "Avatar and tone (optional)"}>
            <TextArea rows="2" value={form[key]} onChange={(e) => set(key, e.target.value)} /></Field>)}
        </div>}
        <div className="form-grid energy-fields">{energyFields.map(([key, label, , minimum, max]) => <Field key={key} label={label}>
          <Input type="number" required min={minimum} max={max} value={form.energy[key]} onChange={(e) => {
            set("energy", { ...form.energy, [key]: e.target.value });
          }} /></Field>)}</div>
        <p className="muted">File moves require your approval.</p>
      </Card>
      <Card className="panel">
        <h2>Team</h2>
        <p className="muted">Choose agents this agent can delegate to. Their descriptions tell it who handles each request.</p>
        {team.length === 0 && <p className="muted">Enable Agent Aware on another agent to add it to this team.</p>}
        {team.map((member) => {
          const chosen = form.teamIds.includes(member.id);
          const enabled = agentAwareTrigger(data.triggers[member.id])?.enabled;
          return <Checkbox className="team-member" key={member.id} checked={chosen} disabled={!chosen && teamSize >= 8}
            onChange={(event) => set("teamIds", event.target.checked
              ? [...form.teamIds, member.id] : form.teamIds.filter((id) => id !== member.id))}
            label={<span><strong>{member.name}</strong>
              <small>{enabled ? member.config.description || member.config.task : "Agent Aware is off"}</small></span>} />;
        })}
        {form.teamIds.filter((id) => !team.some((member) => member.id === id)).map((id) =>
          <Button key={id} onClick={() => set("teamIds", form.teamIds.filter((member) => member !== id))}>
            Remove unavailable teammate #{id}
          </Button>)}
      </Card>
      <Card className="panel">
        <h2>Skills</h2>
        {skills.length ? <p className="muted">Choose up to four shared playbooks for new runs.</p>
          : <p className="muted">Create a playbook in the Skills library to attach it here.</p>}
        {skills.map((skill) => {
          const chosen = form.skillIds.includes(skill.id);
          return <Checkbox className="team-member" key={skill.id} checked={chosen} disabled={!chosen && form.skillIds.length >= 4}
            onChange={(event) => set("skillIds", event.target.checked
              ? [...form.skillIds, skill.id] : form.skillIds.filter((id) => id !== skill.id))}
            label={<span><strong>{skill.name}</strong>
              {(skill.archived || skill.description) && <small>{skill.archived ? "Archived" : skill.description}</small>}</span>} />;
        })}
      </Card>
      <Card className="panel">
        <div className="card-top"><h2>Tools for this agent</h2>
          <Button variant="primary" onClick={() => setToolPanel(true)} disabled={teamSize >= 8}>
            <Icon name="plus" size={16} aria-hidden="true" /> Add tool</Button></div>
        {matching.length ? <div className="agent-tools">{matching.map((tool) => <div className="list-row" key={tool.id}>
          <div><strong>{tool.name}</strong><p>{tool.description}</p></div><div className="actions">
            <Button onClick={() => setToolPanel(tool)}>Edit limits</Button>
            <Button onClick={() => set("toolIds", form.toolIds.filter((id) => id !== tool.id))}>Remove</Button>
          </div></div>)}</div> : <p className="muted">This agent has no tools yet.</p>}
      </Card>
      <div className="actions end editor-footer">
        {agent && <Button variant="danger" className="push-start" disabled={busy} onClick={() => setArchiveOpen(true)}>Archive</Button>}
        <Button onClick={() => go("agents")}>Cancel</Button>
        <Button type="submit" disabled={busy || (form.trigger === "file_appears" && !form.mountId)}>{agent ? "Save changes" : "Create agent"}</Button>
        <Button type="submit" value="spawn" variant="primary" disabled={busy || (form.trigger === "file_appears" && !form.mountId)}>{agent ? "Save and spawn" : "Create and spawn"}</Button>
      </div>
    </form>
    {archiveOpen && <ConfirmDialog title={`Archive ${agent.name}?`} confirmation="Archive" onConfirm={archive}
      onClose={() => setArchiveOpen(false)} />}
  </section>;
}

export function AgentTaskQueue({ agent, api, data, refresh, act }) {
  const [busy, setBusy] = useState(false);
  const pending = (data.triggers[agent.id] ?? []).filter(({ enabled, spec, next_run_at }) => enabled && spec.reminder && next_run_at)
    .sort((a, b) => a.next_run_at.localeCompare(b.next_run_at) || a.id - b.id);
  async function cancel(id) {
    setBusy(true);
    try {
      await act(async () => {
        await api(`/agents/${agent.id}/triggers/${id}`, { method: "DELETE" });
        await refresh();
      });
    } finally { setBusy(false); }
  }
  return <>
    <Heading title={agent.name + " task queue"} back={{ href: `#agents/${agent.id}/edit`, label: agent.name }} />
    <Card className="list-card">
      {pending.length ? pending.map(({ id, next_run_at: at, spec: { reminder } }) => <div className="list-row" key={id}>
        <div><strong>{reminder.task}</strong><p><time dateTime={at}>{formatDate(at)}</time>
          {" · "}<Link href={`#runs/${reminder.sourceRunId}`}>Scheduling run</Link></p></div>
        <Button disabled={busy} onClick={() => cancel(id)}>Cancel task</Button>
      </div>) : <Empty title="No scheduled tasks" />}
    </Card>
  </>;
}

export function AgentHistory({ agent, runs }) {
  return <>
    <Heading title={agent.name + " run history"} back={{ href: "#agents/" + agent.id + "/edit", label: agent.name }} />
    <Card className="list-card">
      {runs.length ? runs.map((run) => <div className="list-row" key={run.id}>
        <div><Link href={`#runs/${run.id}`}><strong>Run #{run.id}</strong></Link><p>{run.task}</p></div><Status state={run.state} />
      </div>) : <Empty title="No runs yet">Spawn the agent to see its run history.</Empty>}
    </Card>
  </>;
}
