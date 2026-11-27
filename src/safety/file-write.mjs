import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, realpathSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { recordAudit } from "../db/audit.mjs";
import { SafetyError } from "../errors.mjs";
import { FILE_WRITE_PREFIX } from "./path-guard.mjs";
import { assertPermission } from "./permissions.mjs";

export const MAX_FILE_BYTES = 16 * 1024;
const conflict = () => new SafetyError("file_conflict", "A file or directory already exists at that path. Choose a new filename.");
const entry = (path) => lstatSync(path, { throwIfNoEntry: false, bigint: true });
const identity = ({ dev, ino }) => `${dev}:${ino}`;

export function prepareFileWrite({ pathGuard, scope, path, content, signal }) {
  if (content.includes("\0") || Buffer.byteLength(content) > MAX_FILE_BYTES) {
    throw new SafetyError("invalid_tool", "Provide UTF-8 text up to 16 KiB without null characters");
  }
  const parent = pathGuard.resolveNewFile(scope, path, signal);
  const info = entry(parent.path);
  if (!info?.isDirectory()) throw new SafetyError("path_denied", "The destination folder must already exist");
  if (entry(join(parent.path, parent.name))) throw conflict();
  return {
    kind: "file_write", stagingId: randomUUID(), scope: { mountId: scope.mountId, folder: scope.folder ?? "" },
    path, content, parent: relative(parent.mountPath, parent.path), directoryId: identity(info),
  };
}

function publishFile(temporary, destination, content) {
  const staged = entry(temporary);
  const existing = entry(destination);
  if (existing) {
    // A retry can arrive after publishing the file but before persisting the audit.
    if (!existing.isFile() || !staged?.isFile() || identity(staged) !== identity(existing)) throw conflict();
    return;
  }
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
    linkSync(temporary, destination);
  } catch (error) {
    unlinkSync(temporary);
    if (error.code === "EEXIST") throw conflict();
    throw error;
  }
}

export function applyFileWrite({ database, pathGuard, config, proposal, approvalId, userId, runId, now }) {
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
    const temporary = join(folder, `${FILE_WRITE_PREFIX}${proposal.stagingId}.tmp`);
    const destination = join(folder, parent.name);
    // Serialize competing approvals and retain a staged link if the audit write fails.
    database.exec("BEGIN IMMEDIATE");
    try {
      const recorded = database.prepare(`
        SELECT 1 FROM audit_log WHERE user_id=? AND action='file_write'
          AND json_extract(detail_json,'$.approvalId')=?
      `).get(userId, approvalId);
      if (!recorded) {
        publishFile(temporary, destination, proposal.content);
        if (process.platform === "linux") fsyncSync(fd);
        recordAudit(database, { action: "file_write", userId, runId, approvalId }, now);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    const staged = entry(temporary);
    const created = entry(destination);
    if (staged?.isFile() && created?.isFile() && identity(staged) === identity(created)) unlinkSync(temporary);
  } finally {
    closeSync(fd);
  }
  return { path: proposal.path, bytes: Buffer.byteLength(proposal.content) };
}
