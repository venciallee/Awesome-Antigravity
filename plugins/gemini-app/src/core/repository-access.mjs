import {createHash} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {assertRepoAllowed, exactRoot} from "./config.mjs";
import {atomicWriteJson} from "./store.mjs";
import {readPrivateJson, privateFile} from "./private-file.mjs";
import {projectGranted} from "./project-grants.mjs";

function fail(code, message) {
  throw Object.assign(new Error(message), {code});
}

// Metadata only until the human has decided. A replaced temporary folder,
// re-created checkout or rewritten linked-worktree pointer needs a new grant.
function identity(root) {
  try {
    if (exactRoot(root) !== root) return null;
    const dir = fs.lstatSync(root, {bigint:true});
    const marker = fs.lstatSync(path.join(root, ".git"), {bigint:true});
    if (!dir.isDirectory() || (!marker.isDirectory() && !marker.isFile())) return null;
    return createHash("sha256").update([root,dir.dev,dir.ino,dir.birthtimeNs,
      marker.dev,marker.ino,marker.birthtimeNs,marker.isFile() ? marker.ctimeNs : 0].join("\0")).digest("hex");
  } catch { return null; }
}

function grantFile(config, client, root) {
  return privateFile(config.stateDir, "repository-grants", client, root);
}

function remembered(config, client, root) {
  const grant = readPrivateJson(grantFile(config, client, root));
  if (grant && (grant.client !== client || grant.root !== root || grant.mode !== "always" || !grant.identity))
    fail("GRANT_UNREADABLE","Check local repository grant permissions and format.");
  return grant;
}

// A one-off task may still be monitored and reviewed. It cannot be used as
// a source of permission for another dispatch, or to unlock unrelated tasks.
export function taskAuthorized(config, task) {
  if (!task) return false;
  if (config.allowedRepos.includes(task.sourceRepo)) return true;
  const grant = task.repositoryAccess;
  if (!grant || !config.clientName || grant.client !== config.clientName ||
      grant.root !== task.sourceRepo || !grant.identity) return false;
  if (grant.mode === "always" &&
      remembered(config,grant.client,grant.root)?.identity !== grant.identity) return false;
  return ["once","always","project"].includes(grant.mode) && identity(task.sourceRepo) === grant.identity;
}

export class RepositoryAccess {
  #once = new Map();

  constructor(config,store,driver) {
    this.config = config;
    this.store = store;
    this.driver = driver;
  }

  resolve(input) {
    try {
      return {root:assertRepoAllowed(input,this.config.allowedRepos),mode:"configured"};
    } catch (error) {
      if (!this.config.clientName || !this.driver.reviewRepository ||
          !["ALLOWLIST_EMPTY","REPO_NOT_ALLOWED"].includes(error.code)) throw error;
    }
    let root;
    try { root = exactRoot(input); } catch { fail("INVALID_REPO_PATH","Expected an existing absolute Git root."); }
    const id = identity(root);
    if (!id) fail("REPO_NOT_ALLOWED","Expected an exact Git root with its own .git marker.");
    const client = this.config.clientName;
    const saved = remembered(this.config,client,root);
    if (saved?.identity === id) return saved;
    // The user approved sharing this project, and Git confirms the worktree belongs to it.
    return {root,client,identity:id,mode:projectGranted(this.config,root) ? "project" : "unapproved"};
  }

  async request(input) {
    const grant = this.resolve(input);
    this.#once.delete(grant.root);
    if (grant.mode !== "unapproved") return grant;
    const release = await this.store.waitForUI();
    if (!release) fail("UI_BUSY","Another local review remained active (queue wait timed out). No access granted.");
    try {
      const answer = await this.driver.reviewRepository({root:grant.root,client:grant.client});
      if (answer?.ok !== true || !["once","always"].includes(answer.decision)) return null;
      grant.mode = answer.decision;
      this.validate(grant);
      return grant;
    } finally { release(); }
  }

  validate(grant) {
    if (grant.mode !== "configured" && identity(grant.root) !== grant.identity)
      fail("REPOSITORY_CHANGED","Worktree changed. Review the new directory before trying again.");
  }

  finish(grant,sha) {
    this.validate(grant);
    if (grant.mode === "always") {
      atomicWriteJson(grantFile(this.config,grant.client,grant.root),grant);
    } else if (grant.mode === "once") {
      const now = Date.now();
      for (const [k, entry] of this.#once) if (entry.expires <= now) this.#once.delete(k);
      this.#once.set(grant.root,{grant,sha,expires:now+600000});
    }
  }

  // The request that used this permission never left the machine. Keep it for
  // a repeat of the same commit, so the user is not asked again.
  restore(grant,sha) {
    if (grant?.mode !== "once") return;
    try { this.finish(grant,sha); } catch { /* The worktree changed, so a new review is due. */ }
  }

  consume(input,sha) {
    const current = this.resolve(input);
    const pending = this.#once.get(current.root);
    this.#once.delete(current.root);
    if (current.mode !== "unapproved") return current;
    if (pending?.sha === sha && pending.expires > Date.now() && pending.grant.identity === current.identity)
      return pending.grant;
    fail("PREFLIGHT_REQUIRED","Use gemini_preflight to request local access to this exact worktree.");
  }
}
