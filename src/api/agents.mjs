import { SafetyError } from "../errors.mjs";
import { agentWithTools } from "../runs/engine.mjs";
import { receivingAgent } from "../runs/agent-messages.mjs";
import { energySettings } from "../runs/energy.mjs";
import { assertToolMix } from "../tools/registry.mjs";

function bad(message) {
  throw new SafetyError("invalid_input", message);
}

export function identifier(value) {
  if ((typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value)))
      || !Number.isSafeInteger(Number(value)) || Number(value) < 1) bad("Invalid identifier");
  return Number(value);
}

export function text(value, limit, label, optional = false) {
  if (optional && (value === undefined || value === "")) return "";
  if (typeof value !== "string" || !value.trim() || value.length > limit) bad(`Enter a valid ${label}`);
  return value.trim();
}

export function createAgentStore(database, brains, now) {
  function get(owner, id) {
    const agent = agentWithTools(database, owner, id);
    const skillIds = database.prepare("SELECT skill_id FROM agent_skills WHERE owner_id=? AND agent_id=? ORDER BY skill_id")
      .all(owner, id).map(({ skill_id }) => skill_id);
    return { ...agent, skillIds };
  }
  function save(ownerId, input, id, { transaction = true } = {}) {
    if (!input || typeof input !== "object") bad("Enter an agent");
    const existing = id === undefined ? null : get(ownerId, id);
    const name = text(input.name, 80, "name");
    const description = text(input.description, 300, "description", true);
    const task = text(input.task, 4000, "task");
    const model = text(input.model, 120, "model", true);
    const brainId = input.brainId == null ? null : identifier(input.brainId);
    if (brainId !== null && !brains.get(brainId)) bad("Select a registered brain");
    const ifUnavailable = input.ifUnavailable ?? "fallback";
    if (!["wait", "skip", "fallback"].includes(ifUnavailable)) bad("Select a brain fallback policy");
    const roster = input.teamIds ?? existing?.config.teamIds ?? [];
    if (!Array.isArray(roster) || roster.length > 8) bad("Choose up to eight teammates");
    const teamIds = [...new Set(roster.map(identifier))];
    for (const member of teamIds) {
      if (id === member) bad("An agent cannot be its own teammate");
      if (!existing?.config.teamIds?.includes(member)) receivingAgent(database, ownerId, member);
    }
    const config = { description, task, model, ifUnavailable, energy: energySettings(input.energy), teamIds };
    const requestedSkills = input.skillIds === undefined ? existing?.skillIds ?? [] : input.skillIds;
    if (!Array.isArray(requestedSkills) || requestedSkills.length > 4) bad("Choose up to four saved skills");
    const skillIds = [...new Set(requestedSkills.map(identifier))];
    const requested = input.toolIds ?? [];
    if (!Array.isArray(requested) || requested.length > 8) bad("Choose up to eight saved tools");
    const ids = [...new Set(requested.map(identifier))];
    const select = database.prepare("SELECT id,type,permission FROM tool_instances WHERE id=? AND owner_id=?");
    const tools = ids.map((item) => select.get(item, ownerId));
    if (tools.some((tool) => !tool)) bad("Select tool instances you own");
    if (tools.length + teamIds.length > 8) bad("Choose up to eight tools and teammates in total");
    assertToolMix(tools);

    if (transaction) database.exec("BEGIN IMMEDIATE");
    try {
      const findSkill = database.prepare("SELECT archived FROM skills WHERE id=? AND owner_id=?");
      for (const skillId of skillIds) {
        const skill = findSkill.get(skillId, ownerId);
        if (!skill || (skill.archived && !existing?.skillIds.includes(skillId))) bad("Choose active skills you own");
      }
      if (id === undefined) {
        id = Number(database.prepare("INSERT INTO agents(owner_id,name,brain_pref,config_json,created_at) VALUES(?,?,?,?,?)")
          .run(ownerId, name, brainId, JSON.stringify(config), now().toISOString()).lastInsertRowid);
      } else {
        database.prepare("UPDATE agents SET name=?,brain_pref=?,config_json=? WHERE id=? AND owner_id=?")
          .run(name, brainId, JSON.stringify(config), id, ownerId);
        database.prepare("DELETE FROM agent_tools WHERE agent_id=? AND owner_id=?").run(id, ownerId);
      }
      const attach = database.prepare("INSERT INTO agent_tools(agent_id,tool_instance_id,owner_id) VALUES(?,?,?)");
      for (const toolId of ids) attach.run(id, toolId, ownerId);
      if (input.skillIds !== undefined) {
        database.prepare("DELETE FROM agent_skills WHERE agent_id=? AND owner_id=?").run(id, ownerId);
        const attachSkill = database.prepare("INSERT INTO agent_skills(agent_id,skill_id,owner_id) VALUES(?,?,?)");
        for (const skillId of skillIds) attachSkill.run(id, skillId, ownerId);
      }
      if (transaction) database.exec("COMMIT");
    } catch (error) { if (transaction) database.exec("ROLLBACK"); throw error; }
    return get(ownerId, id);
  }
  return {
    get, save,
    list(owner) {
      return database.prepare("SELECT id FROM agents WHERE owner_id=? AND archived_at IS NULL ORDER BY id").all(owner)
        .map(({ id }) => get(owner, id));
    },
    archive(owner, id) {
      get(owner, id);
      database.prepare("UPDATE agents SET archived_at=? WHERE owner_id=? AND id=?").run(now().toISOString(), owner, id);
    },
  };
}
