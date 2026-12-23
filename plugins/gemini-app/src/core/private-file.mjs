import {createHash} from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const digest = (...parts) => createHash("sha256").update(parts.join("\0")).digest("hex");

export const privateFile = (stateDir, folder, ...key) => path.join(stateDir, folder, digest(...key) + ".json");

// Local decisions are only trusted from a regular file that no other user can
// write or read. A missing file means that nothing was decided yet.
export function readPrivateJson(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error("unsafe file");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw Object.assign(new Error("Check local approval file permissions and format."), {code:"GRANT_UNREADABLE"});
  }
}
