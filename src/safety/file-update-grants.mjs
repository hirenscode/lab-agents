import { posix } from "node:path";
import { SafetyError } from "../errors.mjs";

export function hasFileUpdateGrant(database, userId, agentId, proposal) {
  return !!(proposal.previous && database.prepare(`
    SELECT 1 FROM file_update_grants WHERE owner_id=? AND agent_id=? AND mount_id=? AND relative_path=?
  `).get(userId, agentId, proposal.scope.mountId, posix.join(proposal.scope.folder, proposal.path)));
}

// Called after File Writer validates and publishes the owner-approved file.
export function recordFileUpdateGrant(database, { userId, agentId, mountId, relativePath, now }) {
  const owner = database.prepare(`
    SELECT 1 FROM agent_written_files WHERE owner_id=? AND agent_id=? AND mount_id=? AND relative_path=?
  `).get(userId, agentId, mountId, relativePath);
  if (!owner) throw new SafetyError("invalid_approval", "The agent must own the existing file");
  database.prepare(`
    INSERT INTO file_update_grants(owner_id, agent_id, mount_id, relative_path, created_at) VALUES(?,?,?,?,?)
    ON CONFLICT(owner_id, agent_id, mount_id, relative_path) DO NOTHING
  `).run(userId, agentId, mountId, relativePath, now().toISOString());
}

export function listFileUpdateGrants(database, userId) {
  return database.prepare(`
    SELECT g.id,g.agent_id AS agentId,a.name AS agentName,g.mount_id AS mountId,g.relative_path AS path
    FROM file_update_grants g JOIN agents a ON a.id=g.agent_id
    WHERE g.owner_id=? AND a.archived_at IS NULL ORDER BY g.agent_id,g.mount_id,g.relative_path
  `).all(userId);
}

export function revokeFileUpdateGrant(database, userId, id) {
  if (!database.prepare("DELETE FROM file_update_grants WHERE owner_id=? AND id=?").run(userId, id).changes) {
    throw new SafetyError("not_found", "Standing file approval was not found");
  }
}
