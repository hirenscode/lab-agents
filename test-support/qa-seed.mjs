// Seeds the QA instance with the EA -> CFO -> DBA chain and the scripted brain.
// Usage: DATA_DIR=./data/qa-local node test-support/qa-seed.mjs qa-tester
// Run after `npm run admin:create -- qa-tester` and before starting the QA server.
import { loadConfig } from "../src/config.mjs";
import { openDatabase } from "../src/db/database.mjs";
import { energySettings } from "../src/runs/energy.mjs";
import { initializeDataDirectory } from "../src/storage.mjs";

const username = process.argv[2] ?? "qa-tester";
const brainUrl = process.env.SCRIPTED_OLLAMA_URL ?? "http://127.0.0.1:11500";
const database = openDatabase(initializeDataDirectory(loadConfig().dataDir));
const now = new Date().toISOString();

try {
  const user = database.prepare("SELECT id FROM users WHERE dsm_username=?").get(`local:${username}`);
  if (!user) throw new Error(`Create the local admin first: npm run admin:create -- ${username}`);
  if (!database.prepare("SELECT 1 FROM brains WHERE url=?").get(brainUrl)) {
    database.prepare("INSERT INTO brains(name,url,priority,enabled) VALUES('Scripted Brain',?,1,1)").run(brainUrl);
  }
  const ensureAgent = (name, config) => {
    const existing = database.prepare("SELECT id FROM agents WHERE owner_id=? AND name=? AND archived_at IS NULL").get(user.id, name);
    const json = JSON.stringify({ model: "", ifUnavailable: "fallback", energy: energySettings(), teamIds: [], ...config });
    if (existing) {
      database.prepare("UPDATE agents SET config_json=? WHERE id=?").run(json, existing.id);
      return existing.id;
    }
    return Number(database.prepare("INSERT INTO agents(owner_id,name,config_json,created_at) VALUES(?,?,?,?)")
      .run(user.id, name, json, now).lastInsertRowid);
  };
  const aware = (agentId) => {
    database.prepare(`INSERT INTO triggers(agent_id,kind,spec_json,enabled) VALUES(?,'agent_aware','{"mode":"both"}',1)
      ON CONFLICT(agent_id) WHERE kind='agent_aware' DO UPDATE SET spec_json=excluded.spec_json, enabled=1`).run(agentId);
  };
  const dba = ensureAgent("QA DBA", { description: "Database Administrator", task: "Create and manage database tables." });
  const cfo = ensureAgent("QA CFO", { description: "Chief Finance Officer", task: "Coordinate finance work with the DBA.", teamIds: [dba] });
  const ea = ensureAgent("QA Assistant", { description: "Executive Assistant", task: "Route requests to the right teammate.", teamIds: [cfo] });
  let cfoTool = database.prepare("SELECT id FROM tool_instances WHERE owner_id=? AND type='personality_proposal' AND name='CFO Notes'").get(user.id)?.id;
  if (!cfoTool) {
    cfoTool = Number(database.prepare("INSERT INTO tool_instances(owner_id,type,name,scope_json,permission,created_at) VALUES(?,'personality_proposal','CFO Notes','{}','propose',?)")
      .run(user.id, now).lastInsertRowid);
  }
  database.prepare("INSERT OR IGNORE INTO agent_tools(agent_id,tool_instance_id,owner_id) VALUES(?,?,?)").run(cfo, cfoTool, user.id);
  aware(dba);
  aware(cfo);
  console.log(JSON.stringify({ owner: username, brainUrl, agents: { ea, cfo, dba } }));
} finally {
  database.close();
}
