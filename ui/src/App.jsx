import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Checkbox, ConfigProvider, HexagonLogo, Icon, Input, MobileDrawer, MobileMenuToggle, Navbar, NavActions, NavBrand, NavGroup, NavItem, useDesignTokens } from "@hirenscode/hexagon-ui";
import { createRoot } from "react-dom/client";
import { createApi } from "./api.mjs";
import { ApprovalInbox } from "./Approvals.jsx";
import { AgentChat } from "./Chat.jsx";
import { AgentHierarchy } from "./Hierarchy.jsx";
import { AgentEditor, AgentHistory, AgentTaskQueue, Agents, DuplicateFinderPreset } from "./Agents.jsx";
import { ImportAgent } from "./AgentTransfer.jsx";
import { Button, Card, Choice, ErrorText, Field, Heading, Link, Status, Loading } from "./common.jsx";
import { themeOverrides, themeVariables } from "./theme.mjs";
import { chatAgent } from "./model.mjs";
import { RunView } from "./Run.jsx";
import { AgentFiles, Brains } from "./Settings.jsx";
import { SkillEditor, SkillsLibrary } from "./Skills.jsx";
import { ToolLibrary } from "./Tools.jsx";
import "./fonts/fonts.css";
import "./styles.css";

const anonymous = createApi();
const route = () => window.location.hash.replace(/^#\/?/, "") || "chat";
const navigate = (path) => { window.location.hash = path; };
const initialTheme = () => {
  const saved = localStorage.getItem("lab-agents-theme");
  return saved === "light" || saved === "dark" ? saved : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

function ApplyTheme() {
  const { designTokens, theme } = useDesignTokens();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.colorScheme = theme;
    for (const [name, value] of Object.entries(themeVariables(designTokens, theme))) root.style.setProperty(name, value);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", designTokens.colors[theme].base);
  }, [designTokens, theme]);
  return null;
}

function ConsoleBrand() {
  const { theme } = useDesignTokens();
  return <NavBrand href="#chat" logo={<HexagonLogo size={28} theme={theme} animated={false} aria-hidden="true" />} text="Agent Console" />;
}

function ThemeButton({ theme, switchTheme }) {
  const light = theme === "light";
  return <Button variant="plain" onClick={switchTheme} aria-label={light ? "Switch to dark theme" : "Switch to light theme"}>
    <Icon name={light ? "moon" : "sun"} size={18} aria-hidden="true" />
  </Button>;
}

function Login({ onLogin, theme, switchTheme }) {
  const [provider, setProvider] = useState("dsm");
  const [otp, setOtp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function signIn(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try {
      const code = form.get("otp");
      const session = await anonymous("/login", { method: "POST", body: {
        username: form.get("username"), password: form.get("password"), provider, ...(code && { otp: code }),
      } });
      onLogin(session);
    } catch (err) {
      if (["otp_required", "otp_wrong", "otp_enforced"].includes(err.code)) setOtp(true);
      setError(err.message);
    } finally { setBusy(false); }
  }
  return <>
    <header><Navbar className="console-navbar">
      <ConsoleBrand /><ThemeButton theme={theme} switchTheme={switchTheme} />
    </Navbar></header>
    <main className="signin-wrap">
      <Card className="signin" elevation="dialog">
        <HexagonLogo size={42} theme={theme} animated={false} aria-hidden="true" />
        <h1>Sign in to Lab Agents</h1><p>Use your NAS account to manage your agents.</p>
        <ErrorText message={error} />
        <form className="stack" onSubmit={signIn}>
          <Field label="Sign-in method"><Choice value={provider}
            options={[{ value: "dsm", label: "Synology DSM" }, { value: "local", label: "Local administrator" }]}
            onChange={(value) => { setProvider(value); setOtp(false); setError(""); }} /></Field>
          <Field label="Username"><Input name="username" autoComplete="username" required maxLength={128} /></Field>
          <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
          {provider === "dsm" && <><Checkbox label="Use a verification code" checked={otp} onChange={(e) => setOtp(e.target.checked)} />{otp && <Field label="Verification code">
              <Input name="otp" autoComplete="one-time-code" inputMode="numeric" required /></Field>}</>}
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
        </form>
      </Card>
    </main>
  </>;
}

function Console({ session, onLogout, theme, switchTheme }) {
  const [path, setPath] = useState(route);
  const previousPath = useRef(path);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTrigger = useRef(null);
  const main = useRef(null);
  const [data, setData] = useState(null);
  const [inbox, setInbox] = useState(null);
  const [error, setError] = useState("");
  const api = useMemo(() => createApi(session.csrfToken), [session.csrfToken]);
  const refresh = useCallback(async () => {
    const [agents, tools, brains, runs, types, mounts, skills, sqliteTables] = await Promise.all(
      ["/agents", "/tools", "/brains", "/runs", "/tool-types", "/mounts", "/skills", "/sqlite-tables"].map((path) => api(path)));
    const triggers = Object.fromEntries(await Promise.all(agents.map(async ({ id }) => [id, await api(`/agents/${id}/triggers`)])));
    setData({ agents, tools, brains, runs, types, mounts, skills, sqliteTables, triggers });
  }, [api]);
  const report = useCallback((err) => {
    if (err.status === 401) onLogout();
    else setError(err.message);
  }, [onLogout]);

  const approvalRequest = useRef(0);
  const refreshApprovals = useCallback(async (signal) => {
    const request = ++approvalRequest.current;
    const result = await api("/approvals", { signal });
    if (!signal?.aborted && request === approvalRequest.current) setInbox(result);
  }, [api]);

  useEffect(() => {
    const controller = new AbortController();
    function refreshVisible() {
      if (!document.hidden) void refreshApprovals(controller.signal).catch((err) => {
        if (!controller.signal.aborted) report(err);
      });
    }
    refreshVisible();
    const timer = setInterval(refreshVisible, 1500);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [refreshApprovals, report]);

  useEffect(() => {
    const change = () => { setMenuOpen(false); setPath(route()); };
    const desktop = matchMedia("(width > 960px)");
    const resize = () => { if (desktop.matches) setMenuOpen(false); };
    window.addEventListener("hashchange", change);
    desktop.addEventListener("change", resize);
    return () => {
      window.removeEventListener("hashchange", change);
      desktop.removeEventListener("change", resize);
    };
  }, []);
  useEffect(() => {
    void refresh().catch(report);
    const timer = setInterval(() => { if (!document.hidden) void refresh().catch(report); }, 6000);
    return () => clearInterval(timer);
  }, [refresh, report]);
  useEffect(() => {
    if (previousPath.current === path) return;
    previousPath.current = path;
    window.scrollTo(0, 0);
    const target = main.current.querySelector("h1") ?? main.current;
    target.focus({ preventScroll: true });
  }, [path]);

  async function act(operation) {
    setError("");
    try { await operation(); } catch (err) { report(err); }
  }
  const [section, selection, subview] = path.split("/");
  const available = data?.brains.filter((brain) => brain.enabled && brain.online) ?? [];
  const primary = available[0];
  const mainMenu = section === "runs" ? "agents" : section;
  const navigation = [
    ["chat", "Chat"], ["approvals", inbox?.pending.length ? `Inbox (${inbox.pending.length})` : "Inbox"],
    ["agents", "Agents"], ["tools", "Tools"], ["skills", "Skills"], ["brains", "Brains"],
  ];
  const closeMenu = () => { setMenuOpen(false); menuTrigger.current?.focus(); };
  const signOut = () => act(async () => { await api("/logout", { method: "POST" }); onLogout(); });

  function skipToContent(event) {
    event.preventDefault();
    const target = main.current.querySelector("h1") ?? main.current;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  }

  let view;
  if (data) {
    const common = { api, data, refresh, go: navigate, act };
    const agent = data.agents.find(({ id }) => String(id) === selection);
    if (section === "chat") {
      const selected = chatAgent(data.agents, selection);
      view = <AgentChat key={selected?.id ?? "picker"} agent={selected} {...common} inbox={inbox} refreshApprovals={refreshApprovals} />;
    }
    else if (section === "approvals") view = inbox ? <ApprovalInbox inbox={inbox} api={api} refresh={refreshApprovals} />
      : <Loading>Loading approvals…</Loading>;
    else if (section === "skills" && selection === "new") view = <SkillEditor key="new" {...common} />;
    else if (section === "skills" && /^\d+$/.test(selection ?? "")) view = <SkillEditor key={selection} id={selection} {...common} />;
    else if (section === "skills" && !selection) view = <SkillsLibrary {...common} />;
    else if (section === "tools") view = <ToolLibrary {...common} />;
    else if (section === "brains") view = <Brains {...common} user={session.user} />;
    else if (section === "runs" && /^\d+$/.test(selection ?? "")) view = <RunView key={selection} id={selection} {...common} />;
    else if (section === "agents" && selection === "hierarchy") view = <AgentHierarchy {...common} />;
    else if (section === "agents" && selection === "import") view = <ImportAgent {...common} />;
    else if (section === "agents" && selection === "presets" && subview === "duplicate-finder") view = <DuplicateFinderPreset {...common} />;
    else if (section === "agents" && selection === "new") view = <AgentEditor key="new" {...common} />;
    else if (section === "agents" && agent && subview === "edit") view = <AgentEditor key={agent.id} agent={agent} {...common} />;
    else if (section === "agents" && agent && subview === "files") view = <AgentFiles key={agent.id} agent={agent} api={api} />;
    else if (section === "agents" && agent && subview === "queue") view = <AgentTaskQueue key={agent.id} agent={agent} {...common} />;
    else if (section === "agents" && agent && subview === "history") view = <AgentHistory agent={agent} runs={data.runs.filter(({ agent_id }) => agent_id === agent.id)} />;
    else if (section === "agents" && !selection) view = <Agents {...common} />;
    else view = <Heading title="Page unavailable" back={{ href: "#agents", label: "Agents" }} />;
  }
  return <>
    <Link className="skip" href="#main" style={{ position: "absolute", padding: undefined }} onClick={skipToContent}>Skip to content</Link>
    <header><Navbar className="console-navbar">
      <ConsoleBrand />
      <NavGroup className="main-nav">
        {navigation.map(([key, label]) => <NavItem key={key} href={"#" + key} active={mainMenu === key}>{label}</NavItem>)}
      </NavGroup>
      <NavActions className="top-right">
        <Status state={primary ? "online" : "idle"}>{primary ? `Brain online · ${primary.name}` : "Brain unavailable"}</Status>
        <span className="username" title={session.user.username}>{session.user.username}</span>
        <ThemeButton theme={theme} switchTheme={switchTheme} />
        <Button variant="plain" onClick={signOut}>Sign out</Button>
      </NavActions>
      <MobileMenuToggle className="console-menu-toggle" isOpen={menuOpen} ariaLabel="Open navigation menu"
        onClick={(event) => { menuTrigger.current = event.currentTarget; setMenuOpen(true); }} />
    </Navbar></header>
    <MobileDrawer isOpen={menuOpen} onClose={closeMenu} position="right" style={{ height: "100dvh" }}>
      <div className="card-top">
        <h2>Menu</h2>
        <Button variant="plain" aria-label="Close navigation menu" onClick={closeMenu}>
          <Icon name="close" size={18} aria-hidden="true" />
        </Button>
      </div>
      {navigation.map(([key, label]) => <NavItem key={key} href={"#" + key} active={mainMenu === key}
        onKeyDown={undefined} onClick={closeMenu}>{label}</NavItem>)}
      <div className="actions">
        <ThemeButton theme={theme} switchTheme={switchTheme} />
        <Button variant="plain" onClick={signOut}>Sign out</Button>
      </div>
    </MobileDrawer>
    <main ref={main} className="shell" id="main" tabIndex="-1">
      <ErrorText message={error} />{view ?? (!error && <Loading>Loading console…</Loading>)}
    </main>
  </>;
}

function App() {
  const [theme, setTheme] = useState(initialTheme);
  const [session, setSession] = useState(undefined);
  const [error, setError] = useState("");
  useEffect(() => {
    localStorage.setItem("lab-agents-theme", theme);
  }, [theme]);
  useEffect(() => {
    const stop = new AbortController();
    anonymous("/session", { signal: stop.signal }).then(setSession).catch((err) => {
      if (!stop.signal.aborted) {
        if (err.status !== 401) setError(err.message);
        setSession(null);
      }
    });
    return () => stop.abort();
  }, []);
  const logout = useCallback(() => setSession(null), []);
  const switchTheme = () => setTheme((theme) => theme === "dark" ? "light" : "dark");
  return <ConfigProvider theme={theme} customConfig={themeOverrides}>
    <ApplyTheme />
    {error && <ErrorText message={error} />}
    {session === undefined ? <main className="shell"><Loading>Loading Lab Agents…</Loading></main> : session ?
      <Console session={session} onLogout={logout} theme={theme} switchTheme={switchTheme} /> :
      <Login onLogin={setSession} theme={theme} switchTheme={switchTheme} />}
  </ConfigProvider>;
}

createRoot(document.getElementById("root")).render(<App />);
