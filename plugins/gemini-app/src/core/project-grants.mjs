import fs from "node:fs";
import path from "node:path";
import {exactRoot} from "./config.mjs";
import {digest, privateFile, readPrivateJson} from "./private-file.mjs";
import {atomicWriteJson} from "./store.mjs";

export const PROJECT_GRANT_DAYS = 30;
const FOLDER = "project-grants";
const DAY_MS = 86400000;

const readLine = file => fs.readFileSync(file, "utf8").trim();

// A linked worktree names its project, and the project must name it back.
// Either half alone could be written by whoever controls one folder.
function linkedProject(root, marker) {
  const pointer = /^gitdir: (.+)$/.exec(readLine(marker));
  if (!pointer) return null;
  const admin = fs.realpathSync(path.resolve(root, pointer[1]));
  const common = path.dirname(path.dirname(admin));
  if (path.basename(path.dirname(admin)) !== "worktrees") return null;
  const back = path.resolve(admin, readLine(path.join(admin, "gitdir")));
  const declared = path.resolve(admin, readLine(path.join(admin, "commondir")));
  return fs.realpathSync(back) === marker && fs.realpathSync(declared) === common ? common : null;
}

// All worktrees of one repository share its common Git directory. Returns null
// for anything that is not exactly the root of a repository or its worktree.
export function projectOf(root) {
  try {
    if (exactRoot(root) !== root) return null;
    const marker = path.join(root, ".git");
    const stat = fs.lstatSync(marker);
    // A main .git folder that names another common directory is not its own project.
    if (stat.isDirectory() && fs.existsSync(path.join(marker, "commondir"))) return null;
    const common = stat.isDirectory() ? marker : stat.isFile() ? linkedProject(root, marker) : null;
    if (!common || !fs.lstatSync(path.join(common, "objects")).isDirectory()) return null;
    const dir = fs.lstatSync(common, {bigint:true});
    return {common, identity:digest(common, dir.dev, dir.ino, dir.birthtimeNs)};
  } catch { return null; }
}

export function projectGranted(config, root) {
  const client = config.clientName;
  const project = client && projectOf(root);
  if (!project) return false;
  const grant = readPrivateJson(privateFile(config.stateDir, FOLDER, client, project.common));
  return grant?.client === client && grant.common === project.common &&
    grant.identity === project.identity && Date.parse(grant.expiresAt) > Date.now();
}

// Only called after the user picked this option in the native dialog.
export function grantProject(config, root) {
  const client = config.clientName;
  const project = client && projectOf(root);
  if (!project) return false;
  const now = Date.now();
  atomicWriteJson(privateFile(config.stateDir, FOLDER, client, project.common), {
    ...project, client, createdAt:new Date(now).toISOString(),
    expiresAt:new Date(now + PROJECT_GRANT_DAYS * DAY_MS).toISOString(),
  });
  return true;
}

export function revokeProject(config, root) {
  const project = config.clientName && projectOf(root);
  if (project) fs.rmSync(privateFile(config.stateDir, FOLDER, config.clientName, project.common), {force:true});
}
