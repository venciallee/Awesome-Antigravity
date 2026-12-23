import {spawnSync} from "node:child_process";
import {buildCleanGitEnv, inspectTree} from "./git-sandbox.mjs";

const PATTERNS = {
  jwt_like: "eyJ[A-Za-z0-9_-]{5,}[.][A-Za-z0-9_-]{4,}[.][A-Za-z0-9_-]{4,}",
  credential_like: `(api[_-]?key|access[_-]?token|auth[_-]?token|password|client[_-]?secret)["']?[[:space:]]*[:=][[:space:]]*["']?[[:alnum:]_+./=-]{12,}|bearer[[:space:]]+[[:alnum:]_+./=-]{16,}|-----BEGIN ([A-Z0-9]+ )?PRIVATE KEY-----`,
};

const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/i;
const MAX_OUTPUT = 256 * 1024 * 1024;
const BINARY_PROBE = 8000;
const ASSIGNMENT = /(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|client[_-]?secret)["']?\s*[:=]\s*(["']?)([A-Za-z0-9_+./=-]{12,})(\(?)/gi;
const OTHER_SECRET = /bearer\s+[A-Za-z0-9_+./=-]{16,}|-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/i;
const CODE_FILE = /\.(?:[cm]?[jt]sx?|swift|kts?|java|go|rs|py|rb|php|cs|cc?|cpp|h|hpp|mm?|scala|dart|vue|svelte)$/i;
const REFERENCE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
const PLACEHOLDER = /^(?:your|example|sample|dummy|placeholder|insert|replace|change)(?:[_-][a-z]+)+$/i;

// Source code often assigns a variable or a call result to a field named
// "password". Those are references, not values. Config files have no such
// distinction, so every unquoted value there still counts.
export function isLikelyCredential(line, filename) {
  if (OTHER_SECRET.test(line)) return true;
  const matches = [...line.matchAll(ASSIGNMENT)];
  if (!matches.length) return true;
  return matches.some(([, quote, raw, call]) => {
    const value = raw.replace(/^=+/, "").trim();
    if (PLACEHOLDER.test(value)) return false;
    if (quote || !CODE_FILE.test(filename) || !REFERENCE.test(value)) return true;
    return !call && /\d/.test(value);
  });
}

const incomplete = () =>
  Object.assign(new Error("Local text scan incomplete. Stop and review locally."), {code:"SCAN_INCOMPLETE"});

function readGit(cwd, args, input) {
  const result = spawnSync("git", args, {
    cwd, input, env:{...buildCleanGitEnv(), LC_ALL:"C"}, timeout:15000, maxBuffer:MAX_OUTPUT,
    stdio:["pipe","pipe","ignore"],
  });
  if (result.error || ![0,1].includes(result.status)) throw incomplete();
  return result.stdout;
}

// Same rule as Git: a NUL byte near the start means binary. Repository
// attributes are not asked, because they could hide a text file.
function binaryBlobs(cwd, ids) {
  const binary = new Set();
  if (!ids.length) return binary;
  const output = readGit(cwd, ["cat-file", "--batch"], ids.join("\n") + "\n");
  let at = 0;
  for (const id of ids) {
    const end = output.indexOf(10, at);
    const [found, type, size] = output.toString("latin1", at, end).split(" ");
    if (end < 0 || found !== id || type !== "blob") throw incomplete();
    const start = end + 1;
    if (output.subarray(start, start + Math.min(Number(size), BINARY_PROBE)).includes(0)) binary.add(id);
    at = start + Number(size) + 1;
  }
  return binary;
}

function grepSnapshot(cwd, sha, pattern) {
  const output = readGit(cwd, ["grep", "--no-textconv", "--no-color", "-a", "-i", "-n", "-z", "-E", "-e", pattern, sha, "--"])
    .toString("utf8");
  const records = [...output.matchAll(/([^\0]*)\0(\d+)[\0:]([^\n]*)(?:\n|$)/gy)];
  const last = records.at(-1);
  if ((last ? last.index + last[0].length : 0) !== output.length) throw incomplete();
  return records.map(([, path, , line]) => ({file:path.slice(sha.length + 1), line}));
}

// Scan committed text locally. The report holds counts only. Findings carry
// paths and lines for the local dialog and its record; never return or log them.
export function scanSnapshot(sourceRepo, baseRef) {
  const {resolvedSource, baseSha, blobs} = inspectTree(sourceRepo, baseRef);
  const hits = Object.entries(PATTERNS).flatMap(([category, pattern]) =>
    grepSnapshot(resolvedSource, baseSha, pattern).map(hit => ({...hit, category})));
  const binary = binaryBlobs(resolvedSource, [...new Set(hits.map(({file}) => blobs.get(file)))]);
  // The first line of a key file is always the same, so the file's ID stands for its content.
  const findings = hits
    .filter(({file, line, category}) => !binary.has(blobs.get(file)) &&
      (category !== "credential_like" || isLikelyCredential(line, file)))
    .map(hit => PRIVATE_KEY.test(hit.line) ? {...hit, blob:blobs.get(hit.file)} : hit);
  const counts = Object.fromEntries(Object.keys(PATTERNS).map(category =>
    [category, new Set(findings.filter(f => f.category === category).map(f => f.file)).size]));
  return {report:{base_sha:baseSha, counts, flagged:findings.length > 0}, findings};
}
