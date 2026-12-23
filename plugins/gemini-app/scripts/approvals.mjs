// Shows or removes the approvals that the user gave in the native dialogs.
// It cannot add one.
import {existsSync, readdirSync, rmSync} from "node:fs";
import {join} from "node:path";
import {loadConfig} from "../src/core/config.mjs";
import {readPrivateJson} from "../src/core/private-file.mjs";
import {TaskStore} from "../src/core/store.mjs";

const {stateDir} = loadConfig();
const store = new TaskStore(stateDir);
const files = folder => {
  const dir = join(stateDir, folder);
  return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith(".json")).map(name => join(dir, name)) : [];
};
const approvedTasks = () => store.listTasks().filter(task => task.transferApproval);

function list() {
  for (const file of files("project-grants")) {
    const {client, common, expiresAt} = readPrivateJson(file);
    console.log(`project   ${client}   ${common}   until ${expiresAt}`);
  }
  for (const file of files("repository-grants")) {
    const {client, root} = readPrivateJson(file);
    console.log(`worktree  ${client}   ${root}`);
  }
  console.log(`tasks with approved follow-ups: ${approvedTasks().length}`);
  console.log(`projects with reviewed credential findings: ${files("reviewed-findings").length}`);
}

function clear() {
  const counts = ["project-grants", "repository-grants", "reviewed-findings"].map(folder => {
    const found = files(folder);
    for (const file of found) rmSync(file);
    return found.length;
  });
  const tasks = store.transaction(() => approvedTasks().map(task => store.saveTask({...task, transferApproval:null})));
  console.log(`Removed ${counts[0]} project, ${counts[1]} worktree and ${counts[2]} credential review records. ${tasks.length} tasks will ask again.`);
}

const command = {list, clear}[process.argv[2] ?? "list"];
if (command) command();
else {
  console.error("Usage: npm run approvals -- <list|clear>");
  process.exitCode = 2;
}
