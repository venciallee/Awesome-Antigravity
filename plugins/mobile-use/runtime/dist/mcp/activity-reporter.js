                                                               
import { DEFAULT_HUB_HOST, DEFAULT_HUB_PORT,                       } from '../hub/server.js';

const POST_TIMEOUT_MS = 800;
const RETRY_AFTER_MS = 5000;

/**
 * Announces tool calls to the Hub in this process, or to one another process runs.
 * Best effort: a preview that is not open must never slow down or fail a tool call.
 */
export function createActivityReporter(currentHub                                    )                   {
  let queue                = Promise.resolve();
  let pausedUntil = 0;
  return (activity) => {
    const hub = currentHub();
    if (hub) {
      hub.reportActivity(activity);
      return;
    }
    if (Date.now() < pausedUntil) return;
    const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
    // One at a time, so an action's end never overtakes its start.
    queue = queue.then(async () => {
      try {
        await fetch(`http://${DEFAULT_HUB_HOST}:${port}/api/agent-activity`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(activity),
          redirect: 'error',
          signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        });
      } catch {
        // No Hub is running. Stop asking for a while.
        pausedUntil = Date.now() + RETRY_AFTER_MS;
      }
    });
  };
}
