import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildServer } from "../src/server.mjs";
import { loadConfig } from "../src/config.mjs";
import { consoleTokens as designTokens, themeVariables } from "../ui/src/theme.mjs";
import { chatAgent, chatOutcomeWarning, formatEffectReceipt, latestRun, makeTrigger, triggerLabel } from "../ui/src/model.mjs";

test("the console serves its HTML and hashed bundles with local-only page policy", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lab-ui-"));
  const bundle = join(root, "bundle");
  mkdirSync(join(bundle, "assets"), { recursive: true });
  writeFileSync(join(bundle, "index.html"), '<title>Agent Console</title><script type="module" src="/assets/index-hash.js"></script>');
  writeFileSync(join(bundle, "assets", "index-hash.js"), "/* fixture bundle */");
  writeFileSync(join(bundle, "assets", "Geist-Variable-hash.woff2"), "wOF2");
  writeFileSync(join(bundle, "assets", "Geist-OFL.txt"), "SIL Open Font License");
  writeFileSync(join(bundle, "assets", "unlisted.json"), "{}");
  writeFileSync(join(bundle, "assets", "unlisted.txt"), "not a published asset");
  const app = buildServer({ config: loadConfig({ DATA_DIR: join(root, "data"), NODE_ENV: "test" }), uiDirectory: bundle });
  t.after(async () => { await app.close(); rmSync(root, { force: true, recursive: true }); });
  const home = await app.inject("/");
  assert.equal(home.statusCode, 200);
  assert.match(home.body, /Agent Console/);
  assert.match(home.headers["content-security-policy"], /connect-src 'self'/);
  assert.match(home.headers["content-security-policy"], /font-src 'self'/);
  const asset = await app.inject("/assets/index-hash.js");
  assert.equal(asset.statusCode, 200);
  assert.match(asset.headers["cache-control"], /immutable/);
  const font = await app.inject("/assets/Geist-Variable-hash.woff2");
  assert.equal(font.statusCode, 200);
  assert.equal(font.headers["content-type"], "font/woff2");
  assert.equal(font.headers["x-content-type-options"], "nosniff");
  assert.match(font.headers["cache-control"], /immutable/);
  assert.equal(font.body, "wOF2");
  const license = await app.inject("/assets/Geist-OFL.txt");
  assert.equal(license.statusCode, 200);
  assert.equal(license.body, "SIL Open Font License");
  for (const path of ["/assets/unlisted.txt", "/assets/unlisted.json", "/assets/missing.js", "/assets/%2e%2e%2findex.html"]) {
    assert.equal((await app.inject(path)).statusCode, 404);
  }
  assert.equal((await app.inject("/api/agents")).statusCode, 401);
});

test("Hexagon typography and color tokens supply the app stylesheet in each theme", () => {
  for (const theme of ["light", "dark"]) {
    const variables = themeVariables(designTokens, theme);
    assert.equal(variables["--font-body"], designTokens.typography.fonts.body);
    assert.equal(variables["--font-heading"], designTokens.typography.fonts.heading);
    assert.equal(variables["--font-mono"], designTokens.typography.fonts.mono);
    assert.equal(variables["--font-weight-semibold"], designTokens.typography.weights.semibold);
    assert.equal(variables["--bg"], designTokens.colors[theme].base);
    assert.equal(variables["--accent"], designTokens.colors[theme].primary);
    assert.equal(variables["--focus-ring"], designTokens.colors[theme].focusRing);
  }
  assert.match(designTokens.typography.fonts.body, /Geist Sans/);
});

test("console views use the installed Hexagon controls", () => {
  const source = new URL("../ui/src/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(manifest.devDependencies["@hirenscode/hexagon-ui"]);
  assert.throws(() => readdirSync(new URL("hexagon/", source)), { code: "ENOENT" });
  for (const file of readdirSync(source).filter((name) => name.endsWith(".jsx"))) {
    const view = readFileSync(new URL(file, source), "utf8");
    assert.doesNotMatch(view, /<(?:a|button|details|input|progress|select|table|textarea)\b/, file);
  }
});

test("console uses the active run and converts user form values into trigger API shapes", () => {
  const runs = [{ id: 3, agent_id: 2, state: "done" }, { id: 2, agent_id: 1, state: "running" },
    { id: 1, agent_id: 2, state: "waiting_for_brain" }];
  assert.equal(latestRun(runs, 2).id, 1);
  assert.deepEqual(makeTrigger("interval", { minutes: "30", catchUp: "skip" }), {
    kind: "interval", spec: { minutes: 30, catchUp: "skip" },
  });
  assert.equal(triggerLabel({ enabled: true, kind: "interval", spec: { minutes: 30 } }), "Every 30 min");
  assert.equal(formatEffectReceipt({ kind: "sqlite_create_table", objectRef: "securities_tx", approvalId: 42, status: "applied" }),
    "Created table securities_tx, approval #42");
  assert.equal(formatEffectReceipt({ kind: "file_update", objectRef: "vault/budget.md", approvalId: 7, status: "verified" }),
    "Updated file vault/budget.md, approval #7, verified");
  assert.match(chatOutcomeWarning("no_action"), /No action was taken/);
  assert.equal(chatOutcomeWarning("completed"), "");
  assert.equal(chatOutcomeWarning("answered"), "");
});

test("chat opens the sole Executive Assistant by name or description and honors explicit agent links", () => {
  const specialist = { id: 1, name: "MarketWatcher" };
  const assistant = { id: 2, name: "Happy Singh", config: { description: "  Executive  Assistant " } };
  const backup = { id: 3, name: "Assistant" };
  const agents = [specialist, backup, assistant];
  assert.equal(chatAgent(agents), assistant);
  assert.equal(chatAgent(agents, "1"), specialist);
  assert.equal(chatAgent(agents, "999"), undefined);
  assert.equal(chatAgent([specialist, { ...assistant, name: "Executive Assistant", config: {} }]).id, assistant.id);
  assert.equal(chatAgent([specialist, backup]), backup);
  assert.equal(chatAgent([specialist]), undefined);
  assert.equal(chatAgent([]), undefined);
  assert.equal(chatAgent([...agents, { id: 4, name: "Executive Assistant" }]), undefined);
});
