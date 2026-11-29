import React, { useState } from "react";
import { FileUpload, Icon } from "@hirenscode/hexagon-ui";
import { agentArchiveFormat, agentArchiveLimit } from "../../src/agent-archive-format.mjs";
import { Button, Card, ErrorText, Heading, Link } from "./common.jsx";

export function ExportAgent({ id }) {
  return <Link href={`/api/agents/${id}/export`} download>Export agent</Link>;
}

export function ImportAgent({ api, refresh, go }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [imported, setImported] = useState(null);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      let agent = imported;
      if (!agent) {
        if (!file || file.size > agentArchiveLimit) throw new Error("Choose a Lab Agents archive up to 32 MiB.");
        let archive;
        try { archive = JSON.parse(await file.text()); }
        catch { throw new Error("Choose a valid Lab Agents JSON archive."); }
        if (archive?.format !== agentArchiveFormat) throw new Error("Choose a Lab Agents JSON archive.");
        agent = await api("/agents/import", { method: "POST", body: archive });
        setImported(agent);
      }
      await refresh();
      go(`agents/${agent.id}/edit`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Heading title="Import agent" back={{ href: "#agents", label: "Agents" }}
      description="Create a new agent from an archive with its saved files and history." />
    <Card className="panel narrow"><form className="stack" onSubmit={submit}>
      <ErrorText message={error} />
      <FileUpload accept=".json,application/json" maxSize={agentArchiveLimit} disabled={busy || !!imported}
        onUpload={([archive]) => { setFile(archive); setError(""); }} onError={(message) => { setFile(null); setError(message); }}>
        <Icon name="upload" size={22} aria-hidden="true" />
        <p>{file ? file.name : "Choose or drop a Lab Agents archive"}</p>
      </FileUpload>
      <div className="actions end">
        <Button onClick={() => go("agents")} disabled={busy}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy || !file}>
          {busy ? "Importing…" : imported ? "Open imported agent" : "Import agent"}
        </Button>
      </div>
    </form></Card>
  </>;
}
