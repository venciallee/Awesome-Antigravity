import fs from "node:fs";
import path from "node:path";

// Unicode directional isolates (U+2066..U+2069), bidi marks/overrides, BOM
const BIDI_AND_CONTROL_RE = /[\u2066-\u2069\u200E\u200F\u202A-\u202E\u061C\uFEFF]/g;

/**
 * Strip Unicode directional isolates (U+2066..U+2069) and invisible bidi marks
 * that macOS Accessibility (AX) frequently injects around paths.
 */
export function stripBidiMarks(text) {
  if (typeof text !== "string") return "";
  return text.replace(BIDI_AND_CONTROL_RE, "");
}

/**
 * Normalize a POSIX path: strip bidi marks, collapse slashes, strip trailing slash
 * (except root "/"), and unify macOS /private/tmp <-> /tmp.
 */
export function canonicalizePath(rawPath) {
  const cleaned = stripBidiMarks(rawPath).trim();
  if (!cleaned) return "";
  let normalized = path.posix.normalize(cleaned);
  if (normalized.length > 1 && normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  if (normalized === "/private/tmp") {
    return "/tmp";
  }
  if (normalized.startsWith("/private/tmp/")) {
    return normalized.slice("/private".length);
  }
  if (normalized === "/private/var") {
    return "/var";
  }
  if (normalized.startsWith("/private/var/")) {
    return normalized.slice("/private".length);
  }
  return normalized;
}

/**
 * Resolve realpath if the path exists, else resolve the deepest existing ancestor.
 */
export function realpathSafe(targetPath) {
  const cleaned = stripBidiMarks(targetPath).trim();
  if (!cleaned) return "";
  const abs = path.resolve(cleaned);
  try {
    return fs.realpathSync(abs);
  } catch {
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(realpathSafe(parent), path.basename(abs));
  }
}

/**
 * Return both /tmp and /private/tmp display forms for a canonical workspace path.
 */
export function getMacDisplayPathVariants(workspacePath) {
  const canon = canonicalizePath(workspacePath);
  const variants = new Set();
  if (!canon) return [];
  variants.add(canon);
  if (canon === "/tmp" || canon.startsWith("/tmp/")) {
    variants.add(`/private${canon}`);
  } else if (canon === "/var" || canon.startsWith("/var/")) {
    variants.add(`/private${canon}`);
  }
  return [...variants];
}

/**
 * True if two paths refer to the same directory/file after stripping bidi marks
 * and normalizing macOS /private/tmp <-> /tmp symlinks.
 */
export function pathsEquivalent(a, b) {
  if (!a || !b) return false;
  return canonicalizePath(a) === canonicalizePath(b);
}

// Positive cues for Gemini's folder access confirmation dialog (ZH + EN)
const FOLDER_ACCESS_CUES = [
  /访问.*文件夹/,
  /允许.*访问/,
  /文件夹.*访问/,
  /读取.*文件夹/,
  /授权.*文件夹/,
  /access\s+(?:this\s+)?folder/i,
  /allow\s+.*access\s+to/i,
  /folder\s+access/i,
  /grant\s+access/i,
];

// Negative cues: dialogs that ask to run commands, network, git push, delete, etc.
// These MUST NEVER be auto-approved.
const NON_FOLDER_RISK_CUES = [
  /运行命令|执行命令|终端|shell\s+command|run\s+command|execute\s+command/i,
  /删除|rm\s+-rf|delete\s+file|remove\s+file/i,
  /git\s+push|推送|远端|remote\s+repository/i,
  /网络|联网|network\s+access|internet\s+access/i,
  /钥匙串|密码|凭据|keychain|password|credential/i,
];

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strictly verify that a Gemini confirmation dialog is a folder-access prompt
 * for the exact workspace directory created for this task.
 *
 * - Strips U+2066..U+2069 bidi isolates
 * - Accepts /private/tmp <-> /tmp equivalence
 * - Rejects partial prefix matches (e.g. /tmp/task-1 must NOT match /tmp/task-10 or /tmp/task-1/sub)
 * - Rejects non-folder / command / destructive approval dialogs
 */
export function isExactFolderAccessDialogMatch(dialogText, expectedWorkspacePath) {
  const cleaned = stripBidiMarks(dialogText);
  if (!cleaned.trim() || !expectedWorkspacePath) {
    return { matched: false, reason: "empty_input" };
  }

  for (const riskRe of NON_FOLDER_RISK_CUES) {
    if (riskRe.test(cleaned)) {
      return { matched: false, reason: "high_risk_dialog_cue" };
    }
  }

  const hasFolderCue = FOLDER_ACCESS_CUES.some((re) => re.test(cleaned));
  if (!hasFolderCue) {
    return { matched: false, reason: "missing_folder_access_cue" };
  }

  const variants = getMacDisplayPathVariants(realpathSafe(expectedWorkspacePath));
  // Path must be bounded by non-path characters so /tmp/a doesn't match /tmp/ab or /tmp/a/b
  // Allowed boundary chars: start/end of string, whitespace, quotes, CJK/ASCII punctuation
  for (const variant of variants) {
    const pattern = new RegExp(
      `(^|[\\s"'「」『』“”‘’()\\[\\]{}:：,，。?？!！;；])${escapeRegExp(variant)}(?=$|[\\s"'「」『』“”‘’()\\[\\]{}:：,，。?？!！;；])`
    );
    if (pattern.test(cleaned)) {
      return { matched: true, matchedPath: variant };
    }
  }

  return { matched: false, reason: "workspace_path_mismatch" };
}
