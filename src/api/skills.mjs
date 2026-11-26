import { SafetyError } from "../errors.mjs";
import { text } from "./agents.mjs";

const fields = "id, name, description, revision, archived";
const visible = (row) => ({ ...row, archived: Boolean(row.archived) });

export function createSkillStore(database) {
  function owned(owner, id) {
    const row = database.prepare(`SELECT ${fields}, instructions FROM skills WHERE id=? AND owner_id=?`).get(id, owner);
    if (!row) throw new SafetyError("not_found", "Skill was not found");
    return visible(row);
  }

  function save(owner, input, id) {
    if (id !== undefined) owned(owner, id);
    const name = text(input?.name, 80, "skill name");
    const description = text(input?.description, 240, "description", true);
    const instructions = text(input?.instructions, 3000, "skill instructions");
    if (id === undefined) {
      const row = database.prepare("INSERT INTO skills(owner_id,name,description,instructions) VALUES(?,?,?,?)")
        .run(owner, name, description, instructions);
      return owned(owner, Number(row.lastInsertRowid));
    }

    const revision = input?.revision;
    if (!Number.isSafeInteger(revision) || revision < 1) throw new SafetyError("invalid_input", "A skill revision is required");
    const result = database.prepare(`
      UPDATE skills SET name=?,description=?,instructions=?,revision=revision+1
      WHERE id=? AND owner_id=? AND revision=?
    `).run(name, description, instructions, id, owner, revision);
    if (!result.changes) throw new SafetyError("skill_conflict", "This skill changed. Reopen it to load the latest version.");
    return owned(owner, id);
  }

  return {
    get: owned, save,
    list(owner) {
      return database.prepare(`SELECT ${fields} FROM skills WHERE owner_id=? ORDER BY archived, name COLLATE NOCASE, id`)
        .all(owner).map(visible);
    },
    setArchived(owner, id, archived) {
      owned(owner, id);
      database.prepare("UPDATE skills SET archived=?, revision=revision+1 WHERE id=? AND owner_id=? AND archived<>?")
        .run(Number(archived), id, owner, Number(archived));
      return owned(owner, id);
    },
  };
}
