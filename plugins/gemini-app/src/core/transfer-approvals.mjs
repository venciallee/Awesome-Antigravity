import {digest} from "./private-file.mjs";
import {grantProject, projectGranted, projectOf, revokeProject} from "./project-grants.mjs";

const RETRY_MS = 600000;

// Every entry starts with the user's own click in the native dialog. A tool
// argument can never add one.
export class TransferApprovals {
  #retries = new Map();

  constructor(config) { this.config = config; }

  get #client() { return this.config.clientName ?? ""; }

  canRemember(root) { return Boolean(this.#client && projectOf(root)); }

  // The same request again: same source commit and same text.
  requestKey(...parts) { return digest(this.#client, ...parts); }

  covers(task, requestKey) {
    return task.transferApproval?.client === this.#client ||
      (this.#retries.get(requestKey) ?? 0) > Date.now() ||
      projectGranted(this.config, task.sourceRepo);
  }

  // Covers later messages to the same Gemini conversation and checkout.
  // Failing to store the wider choice must not undo the narrower one.
  allow(task, scope) {
    if (scope === "always") {
      try { grantProject(this.config, task.sourceRepo); }
      catch { console.error("Could not remember the project approval. It applies to this task only."); }
    }
    return {client:this.#client, at:new Date().toISOString()};
  }

  // A refusal, also in Gemini's folder prompt, ends the wider choice as well.
  refuse(task) { revokeProject(this.config, task.sourceRepo); }

  keepForRetry(requestKey) {
    if (!requestKey) return;
    const now = Date.now();
    for (const [key, until] of this.#retries) if (until <= now) this.#retries.delete(key);
    this.#retries.set(requestKey, now + RETRY_MS);
  }

  used(requestKey) { this.#retries.delete(requestKey); }
}
