                                                               
import { windowHeaders } from '../hub/access.js';
                                                      

const POST_TIMEOUT_MS = 800;
const RETRY_AFTER_MS = 5000;

/**
 * Tells the shared Hub what this window reads from a device. Input goes through the Hub, which announces it itself.
 * Best effort: a preview that is not open must never slow down or fail a tool call.
 */
export function createActivityReporter(hub                               )                   {
  let queue                = Promise.resolve();
  let pausedUntil = 0;
  return (activity) => {
    // One at a time, so an action's end never overtakes its start.
    queue = queue.then(async () => {
      if (Date.now() < pausedUntil) return;
      try {
        const baseUrl = await hub.locate();
        if (!baseUrl) throw new Error('No Preview Hub is running.');
        await fetch(`${baseUrl}/api/agent-activity`, {
          method: 'POST',
          headers: windowHeaders(baseUrl),
          body: JSON.stringify(activity),
          redirect: 'error',
          signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        });
      } catch {
        // Stop asking for a while.
        pausedUntil = Date.now() + RETRY_AFTER_MS;
      }
    });
  };
}
