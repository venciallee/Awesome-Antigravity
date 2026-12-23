import fs from "node:fs";
import path from "node:path";
import {checkoutStatus} from "./git-command.mjs";

const MAX_CHANGED = 500;

function changedPaths(workspacePath) {
  try {
    const records = checkoutStatus(workspacePath, "-z", "--no-renames").split("\0");
    return records.filter(Boolean).slice(0, MAX_CHANGED).map(record => path.join(workspacePath, record.slice(3)));
  } catch {
    return []; // A half-written index is normal while the worker commits.
  }
}

// Newest change in the checkout, including edits deep in the tree that do not
// touch the root folder. Read-only: never refreshes the worker's index.
export function workspaceActivityAt(workspacePath) {
  const git = path.join(workspacePath, ".git");
  const targets = [workspacePath, path.join(git, "HEAD"), path.join(git, "index"), ...changedPaths(workspacePath)];
  return targets.reduce((latest, target) => {
    try { return Math.max(latest, fs.lstatSync(target).mtimeMs); }
    catch { return latest; }
  }, 0);
}
