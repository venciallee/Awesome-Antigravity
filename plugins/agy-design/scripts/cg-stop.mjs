// A photo job completing is not delivery. Only intervene in Studio's explicit
// build request, at most once. No project lookup, history storage or network.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const suffix = 'Use Banana Design to generate concept art first. Then build the playable game or replayable animation using that visual direction. Return the saved work and playback evidence in this turn.';
const reason = 'The requested build has no recorded delivery check. Continue the same brief once. Do not request more images, schedule work, retry denied actions or access denied resources. Use the art already observed. If the artwork is unavailable, disclose it and proceed locally where permitted. Save the working board, run design_probe on it and report actual evidence. If blocked, report incomplete. Respect any user request to pause or choose first.';

export function stopDecision(event, read = readTurn) {
  if (event?.hookEventName !== 'Stop' || event.terminationReason !== 'NO_TOOL_CALL' ||
      event.error || event.continuationActive || (event.executionNum ?? 0) !== 0) return {};
  const prompt = typeof event.lastUserInput === 'string' ? event.lastUserInput.trim() : '';
  const brief=prompt.split('\n\n[AGY Design · Active board: ')[0];
  if (!/^\/design-cg\s/i.test(brief) || !brief.endsWith('\n' + suffix)) return {};
  const steps = read(event);
  const start = steps.findLastIndex(step => step.type === 'USER_INPUT');
  if (start < 0 || steps[start].content?.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1]?.trim() !== prompt) return {};
  let image = false, checked = false;
  const concepts = new Set();
  for (const row of steps.slice(start + 1)) {
    for (const call of row.tool_calls ?? []) {
      // Host versions encode scalar arguments either directly or as JSON.
      const arg = key => String(call.args?.[key] ?? '').replace(/^"|"$/g, '');
      if (call.name === 'generate_image' || (call.name === 'invoke_subagent' && arg('TypeName') === 'image-generator')) {
        image = true;
        checked = false;
      }
      if (['ask_question','ask_permission','ask_custom_permission'].includes(call.name)) return {};
      if (!image || call.name !== 'call_mcp_tool') continue;
      let args = call.args?.Arguments;
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { return {}; }
      }
      if (arg('ToolName') === 'design_upsert_board' && args?.id) {
        if (/data-banana-concept/i.test(args.html ?? '')) concepts.add(args.id);
        else checked = false;
      }
      if (arg('ToolName') === 'design_probe') {
        if (!args) return {}; // Older hosts may omit tool arguments.
        const ids = (args.playbackChecks ?? []).map(step=>step.boardId);
        checked ||= args.repeatBaseline === true || ids.some(id=>id && !concepts.has(id));
      }
    }
  }
  return image && !checked ? { decision: 'continue', reason } : {};
}

function readTurn({transcriptPath: file, conversationId: id}) {
  if (typeof file !== 'string' || !isAbsolute(file) || !/^[a-zA-Z0-9_-]{8,96}$/.test(id ?? '')) return [];
  const path = realpathSync(file);
  if (!path.endsWith('/brain/' + id + '/.system_generated/logs/transcript.jsonl')) return [];
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return [];
  return readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.stdout.write(JSON.stringify(stopDecision(JSON.parse(readFileSync(0,'utf8'))))); }
  catch { process.stdout.write('{}'); }
}
