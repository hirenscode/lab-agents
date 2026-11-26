import React, { useEffect, useState } from "react";
import { Button, Card, Empty, ErrorText, Field, Heading, Status } from "./common.jsx";
import { MarkdownAnswer } from "./log-output.mjs";

export function SkillsLibrary({ data, go }) {
  return <>
    <Heading title="Skills" description="Write a playbook once and attach it to the agents that use it."
      action={<Button variant="primary" onClick={() => go("skills/new")}>New skill</Button>} />
    {data.skills.length ? <Card className="list-card">
      {data.skills.map((skill) => {
        const count = data.agents.filter(({ skillIds }) => skillIds.includes(skill.id)).length;
        return <div className="list-row" key={skill.id}>
          <div><a href={`#skills/${skill.id}`}><strong>{skill.name}</strong></a>
            {skill.description && <p>{skill.description}</p>}
            <p>{count === 1 ? "1 agent" : `${count} agents`}</p>
          </div>
          {skill.archived && <Status state="idle">Archived</Status>}
        </div>;
      })}
    </Card> : <Card><Empty title="No skills yet">Create a Markdown playbook for a procedure your agents repeat.</Empty></Card>}
  </>;
}

const blank = { name: "", description: "", instructions: "" };

export function SkillEditor({ id, api, refresh, go }) {
  const [form, setForm] = useState(id ? null : blank);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    api(`/skills/${id}`, { signal: controller.signal }).then((skill) => {
      if (!controller.signal.aborted) setForm(skill);
    }).catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [api, id]);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { name, description, instructions, revision } = form;
      await api(id ? `/skills/${id}` : "/skills", { method: id ? "PUT" : "POST",
        body: { name, description, instructions, revision } });
      await refresh();
      go("skills");
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function setArchived() {
    setBusy(true);
    setError("");
    try {
      await api(`/skills/${id}/${form.archived ? "restore" : "archive"}`, { method: "POST" });
      await refresh();
      go("skills");
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  const set = (field, value) => setForm((current) => ({ ...current, [field]: value }));

  return <>
    <Heading title={id ? "Edit skill" : "New skill"} back={{ href: "#skills", label: "Skills" }} />
    <ErrorText message={error} />
    {form ? <Card className="panel narrow">
      <form className="stack" onSubmit={save}>
        <Field label="Name"><input required maxLength={80} value={form.name}
          onChange={(event) => set("name", event.target.value)} /></Field>
        <Field label="Description (optional)"><input maxLength={240} value={form.description}
          onChange={(event) => set("description", event.target.value)} /></Field>
        <Field label="Instructions" hint="Markdown is supported. Put the most important steps first.">
          <textarea required maxLength={3000} rows={12} className="markdown" value={form.instructions}
            onChange={(event) => set("instructions", event.target.value)} />
        </Field>
        {form.instructions.trim() && <details>
          <summary>Preview</summary>
          <MarkdownAnswer text={form.instructions} label="Skill preview" />
        </details>}
        {form.archived && <p className="notice">Archived skills are skipped in new runs. Restore this skill to use it again.</p>}
        <div className="actions end">
          {id && <Button className="push-start" disabled={busy} onClick={setArchived}>{form.archived ? "Restore" : "Archive"}</Button>}
          <Button onClick={() => go("skills")}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !form.name.trim() || !form.instructions.trim()}>Save skill</Button>
        </div>
      </form>
    </Card> : !error && <p role="status">Loading skill…</p>}
  </>;
}
