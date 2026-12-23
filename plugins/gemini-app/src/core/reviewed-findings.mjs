import {createHmac, randomBytes} from "node:crypto";
import {privateFile, readPrivateJson} from "./private-file.mjs";
import {projectOf} from "./project-grants.mjs";
import {atomicWriteJson} from "./store.mjs";

const FOLDER = "reviewed-findings";
// Every remembered file is listed in the dialog, so the list needs a limit.
export const MAX_REVIEW_FILES = 1000;

// Remembers which lines the user already reviewed for this client and project.
// Stores keyed digests only, never the text or the path.
// A finding with a blob ID stands for the whole file.
export class ReviewedFindings {
  constructor(config) { this.config = config; }

  #file(root) {
    return privateFile(this.config.stateDir, FOLDER, this.config.clientName ?? "", projectOf(root)?.common ?? root);
  }

  #digest(salt, {category, file, line, blob = ""}) {
    return createHmac("sha256", salt).update([category, file, line.trim(), blob].join("\0")).digest("hex");
  }

  unseen(root, findings) {
    if (!findings.length) return [];
    const saved = readPrivateJson(this.#file(root));
    if (!saved) return findings;
    const known = new Set(saved.digests);
    return findings.filter(finding => !known.has(this.#digest(saved.salt, finding)));
  }

  // Replaces the old set, so a line that was removed and comes back is new again.
  remember(root, findings) {
    const salt = randomBytes(32).toString("hex");
    const digests = [...new Set(findings.map(finding => this.#digest(salt, finding)))];
    atomicWriteJson(this.#file(root), {salt, digests, reviewedAt:new Date().toISOString()});
  }
}
