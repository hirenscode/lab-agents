import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { recordAudit } from "../db/audit.mjs";
import { SafetyError } from "../errors.mjs";
import { hasFileUpdateGrant, recordFileUpdateGrant } from "./file-update-grants.mjs";
import { FILE_WRITE_PREFIX } from "./path-guard.mjs";
import { assertPermission } from "./permissions.mjs";

export const MAX_FILE_BYTES = 16 * 1024;
const conflict = (message = "The file already exists and was not created by this agent. Choose a new filename.") =>
  new SafetyError("file_conflict", message);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false, bigint: true });
const identity = ({ dev, ino }) => `${dev}:${ino}`;
const sameFile = (a, b) => a?.isFile() && b?.isFile() && identity(a) === identity(b);
const marker = (folder, id) => join(folder, `${FILE_WRITE_PREFIX}${id}.tmp`);
const location = (parent) => relative(parent.mountPath, join(parent.path, parent.name));

function ownerAt(database, mountId, path) {
  return database?.prepare(`
    SELECT agent_id,owner_id,marker_id FROM agent_written_files WHERE mount_id=? AND relative_path=?
  `).get(mountId, path);
}

function readText(path, expected) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!sameFile(before, expected)) throw conflict("The existing file changed.");
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    const count = readSync(fd, buffer, 0, buffer.length, 0);
    const after = fstatSync(fd, { bigint: true });
    if (before.ctimeNs !== after.ctimeNs || before.size !== after.size) throw conflict("The existing file changed.");
    const bytes = buffer.subarray(0, count);
    const text = bytes.toString("utf8");
    if (before.size > BigInt(MAX_FILE_BYTES) || count !== Number(before.size) || bytes.includes(0) || !Buffer.from(text).equals(bytes)) {
      throw conflict("The existing file must contain UTF-8 text up to 16 KiB.");
    }
    return text;
  } finally { closeSync(fd); }
}

export function prepareFileWrite({ database, pathGuard, scope, path, content, userId, agentId, signal }) {
  if (content.includes("\0") || !content.isWellFormed() || Buffer.byteLength(content) > MAX_FILE_BYTES) {
    throw new SafetyError("invalid_tool", "Provide UTF-8 text up to 16 KiB without null characters");
  }
  const parent = pathGuard.resolveNewFile(scope, path, signal);
  const info = entry(parent.path);
  if (!info?.isDirectory()) throw new SafetyError("path_denied", "The destination folder must already exist");
  const destination = join(parent.path, parent.name);
  const current = entry(destination);
  let previous;
  if (current) {
    const owner = ownerAt(database, scope.mountId, location(parent));
    if (!owner || owner.agent_id !== agentId || owner.owner_id !== userId
        || !sameFile(current, entry(marker(parent.path, owner.marker_id)))) throw conflict();
    previous = { markerId: owner.marker_id, content: readText(destination, current) };
  }
  return {
    kind: "file_write", stagingId: randomUUID(), scope: { mountId: scope.mountId, folder: scope.folder ?? "" },
    path, content, parent: relative(parent.mountPath, parent.path), directoryId: identity(info), ...(previous && { previous }),
  };
}

function stageFile(temporary, content) {
  const staged = entry(temporary);
  if (staged) {
    if (!staged.isFile() || staged.nlink !== 1n || staged.uid !== BigInt(process.getuid()) || (staged.mode & 0o077n)) {
      throw new SafetyError("path_denied", "The temporary file changed");
    }
    unlinkSync(temporary);
  }
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}

function publishFile(folder, destination, proposal, owner, agentId, userId) {
  const { stagingId, content, previous } = proposal;
  const temporary = marker(folder, stagingId);
  const staged = entry(temporary);
  const existing = entry(destination);
  if (previous && (owner?.marker_id !== previous.markerId || owner.agent_id !== agentId || owner.owner_id !== userId)) {
    throw conflict("File ownership or its approved version changed. Ask the agent for a new proposal.");
  }
  // The staging link survives a crash between publishing and committing SQLite.
  if (sameFile(staged, existing)) {
    if (readText(destination, existing) !== content) throw conflict("The published file changed before approval completed.");
    return;
  }
  if (!previous) {
    if (existing) throw conflict();
    stageFile(temporary, content);
    try { linkSync(temporary, destination); }
    catch (error) {
      unlinkSync(temporary);
      if (error.code === "EEXIST") throw conflict();
      throw error;
    }
    return;
  }
  const oldMarker = marker(folder, previous.markerId);
  const verify = () => {
    const current = entry(destination);
    if (!sameFile(entry(oldMarker), current) || readText(destination, current) !== previous.content) {
      throw conflict("The file changed after this update was proposed. Ask the agent for a new proposal.");
    }
  };
  const replacement = temporary + ".replace";
  const unfinished = entry(replacement);
  if (unfinished) {
    if (!sameFile(unfinished, staged)) throw conflict("The temporary replacement changed.");
    unlinkSync(replacement);
  }
  verify();
  stageFile(temporary, content);
  try {
    linkSync(temporary, replacement);
    verify();
    renameSync(replacement, destination);
  } catch (error) {
    if (sameFile(entry(replacement), entry(temporary))) unlinkSync(replacement);
    unlinkSync(temporary);
    throw error;
  }
}

export function applyFileWrite({ database, pathGuard, config, proposal, approvalId, userId, agentId, runId, now,
  automatic = false, allowFutureUpdates = false }) {
  assertPermission(config.permission, "propose");
  const { scope } = config;
  if (proposal.scope.mountId !== scope.mountId || proposal.scope.folder !== (scope.folder ?? "")) {
    throw new SafetyError("invalid_approval", "The File Writer folder changed after this file was proposed");
  }

  const parent = pathGuard.resolveNewFile(scope, proposal.path);
  if (relative(parent.mountPath, parent.path) !== proposal.parent) {
    throw new SafetyError("path_denied", "The approved file location changed");
  }
  const fd = openSync(parent.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const folder = process.platform === "linux" ? `/proc/self/fd/${fd}` : parent.path;
    if (realpathSync.native(folder) !== parent.path || identity(fstatSync(fd, { bigint: true })) !== proposal.directoryId) {
      throw new SafetyError("path_denied", "The approved destination folder changed");
    }
    const destination = join(folder, parent.name);
    const relativePath = location(parent);
    const action = proposal.previous ? "file_update" : "file_write";
    let retired = proposal.previous?.markerId;
    // Serialize approvals; a hard link records the exact file across container restarts.
    database.exec("BEGIN IMMEDIATE");
    try {
      const recorded = database.prepare(`
        SELECT 1 FROM audit_log WHERE user_id=? AND action=?
          AND json_extract(detail_json,'$.approvalId')=?
      `).get(userId, action, approvalId);
      if (!recorded) {
        if (automatic && !hasFileUpdateGrant(database, userId, agentId, proposal)) {
          throw new SafetyError("standing_approval_revoked", "Standing approval was revoked");
        }
        const owner = ownerAt(database, scope.mountId, relativePath);
        publishFile(folder, destination, proposal, owner, agentId, userId);
        retired = owner?.marker_id;
        if (process.platform === "linux") fsyncSync(fd);
        database.prepare(`
          INSERT INTO agent_written_files(mount_id,relative_path,agent_id,owner_id,marker_id) VALUES(?,?,?,?,?)
          ON CONFLICT(mount_id,relative_path) DO UPDATE SET agent_id=excluded.agent_id,owner_id=excluded.owner_id,marker_id=excluded.marker_id
        `).run(scope.mountId, relativePath, agentId, userId, proposal.stagingId);
        recordAudit(database, { action, userId, runId, approvalId }, now);
        if (allowFutureUpdates) recordFileUpdateGrant(database, { userId, agentId, mountId: scope.mountId, relativePath, now });
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    if (retired && retired !== proposal.stagingId && entry(marker(folder, retired))?.isFile()) unlinkSync(marker(folder, retired));
  } finally {
    closeSync(fd);
  }
  return { path: proposal.path, bytes: Buffer.byteLength(proposal.content) };
}
