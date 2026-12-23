import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function buildCleanGitEnv() {
  const env = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_EXTERNAL_DIFF",
    "GIT_TEMPLATE_DIR",
  ]) {
    delete env[key];
  }
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_ALLOW_PROTOCOL = "file";
  env.GIT_NO_LAZY_FETCH = "1";
  // Never refresh or lock the index while a worker uses the same checkout.
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_NO_REPLACE_OBJECTS = "1";
  return env;
}

function git(args, options) {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], {
      env: buildCleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    }).trimEnd();
  } catch (err) {
    const wrapped = new Error("Git operation failed. Inspect the checkout locally.");
    wrapped.code = "GIT_COMMAND_FAILED";
    wrapped.status = err.status;
    throw wrapped;
  }
}

/** For the user's own repository, and for a checkout no worker has used yet. */
export const runGit = (args, cwd) => git(args, { cwd });

const CHECKOUT_TIMEOUT_MS = 60000;
const VIEW_FOLDER = ".git-views";
const SHARED = ["objects", "refs", "packed-refs", "shallow"];
const VIEW_CONFIG = [
  "[core]", "\trepositoryformatversion = 0", "\tbare = false", "\tfilemode = true",
  ...(process.platform === "darwin" ? ["\tignorecase = true", "\tprecomposeunicode = true"] : []), "",
].join("\n");

function metadataDir(workspace) {
  const dir = path.join(workspace, ".git");
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw Object.assign(new Error("Invalid checkout metadata directory."), { code: "GIT_COMMAND_FAILED" });
  }
  return dir;
}

// A worker can write the checkout's .git/config and .git/info/attributes. Git
// would run the filters, diff tools and signing programs named there. Read the
// checkout through a folder of our own that shares its history but has our
// config and no attributes file.
function checkoutView(workspace) {
  const dir = metadataDir(workspace);
  const view = path.join(path.dirname(workspace), VIEW_FOLDER, path.basename(workspace));
  const config = path.join(view, "config");
  if (fs.existsSync(config)) return { dir, view };
  fs.mkdirSync(view, { recursive: true, mode: 0o700 });
  for (const name of SHARED) {
    try { fs.symlinkSync(path.join(dir, name), path.join(view, name)); }
    catch (err) { if (err.code !== "EEXIST") throw err; }
  }
  const draft = `${config}.${randomUUID()}`;
  fs.writeFileSync(draft, VIEW_CONFIG, { mode: 0o600 });
  fs.renameSync(draft, config);
  return { dir, view };
}

/** Read-only Git commands in a checkout that a worker can write to. */
export function runCheckoutGit(args, workspace) {
  const { dir, view } = checkoutView(workspace);
  return git(args, {
    cwd: workspace,
    timeout: CHECKOUT_TIMEOUT_MS,
    env: { ...buildCleanGitEnv(), GIT_DIR: dir, GIT_COMMON_DIR: view, GIT_WORK_TREE: workspace },
  });
}

/** Uncommitted changes, without looking inside nested repositories. */
export const checkoutStatus = (workspace, ...options) =>
  runCheckoutGit(["status", "--porcelain", "--ignore-submodules=dirty", ...options], workspace);

/** Names of remotes in the worker's own config. The files are parsed only. */
export function checkoutRemotes(workspace) {
  const dir = metadataDir(workspace);
  const names = ["config", "config.worktree"].map(name => path.join(dir, name)).filter(fs.existsSync).flatMap(file => {
    try {
      return git(["config", "--file", file, "--includes", "--name-only", "--get-regexp", "^remote\\..+\\."],
        { cwd: "/", timeout: CHECKOUT_TIMEOUT_MS }).split("\n");
    } catch (err) {
      if (err.status === 1) return []; // No such entry.
      throw err;
    }
  });
  return [...new Set(names.map(name => name.slice("remote.".length, name.lastIndexOf("."))))];
}
