import { runChecked, type CommandRunner } from '../utils/exec.ts';
import type { DigitizerCommand } from './dtuhid.ts';
import type { KeyEvent } from './types.ts';

/** USB HID keyboard page usages used for shortcuts. */
const LEFT_GUI = 0xe3;
const KEY_V = 0x19;

type SendCommand = (command: DigitizerCommand) => Promise<boolean>;

/** Sends hardware key events in order. False means the first event was never delivered. */
export async function sendHardwareKeys(send: SendCommand, events: readonly KeyEvent[]): Promise<boolean> {
  for (const [index, event] of events.entries()) {
    const sent = await send({ op: 'key', x: event.down ? 1 : 0, ms: event.usage });
    if (sent) continue;
    if (index === 0) return false;
    throw new Error('Keyboard input was interrupted.');
  }
  return true;
}

async function copyToPasteboard(run: CommandRunner, deviceId: string, text: string): Promise<void> {
  // simctl decodes stdin with the locale's encoding.
  const options = { input: text, env: { ...process.env, LC_ALL: 'en_US.UTF-8' }, timeoutMs: 8000 };
  // With iOS 27, `simctl pbcopy` reports success and copies nothing. Older Xcodes have only that one.
  const copied = await run('xcrun', ['devicectl', 'device', 'pasteboard', 'copy', '--device', deviceId], options);
  if (copied.exitCode !== 0) await runChecked(run, 'xcrun', ['simctl', 'pbcopy', deviceId], options);
}

/**
 * Pastes text through the simulator pasteboard and Cmd+V, so any script works,
 * including Chinese. Replaces what was on the simulator's pasteboard.
 */
export async function pasteWithHardwareKeys(
  run: CommandRunner,
  send: SendCommand,
  deviceId: string,
  text: string,
): Promise<boolean> {
  await copyToPasteboard(run, deviceId, text);
  return sendHardwareKeys(send, [
    { usage: LEFT_GUI, down: true },
    { usage: KEY_V, down: true },
    { usage: KEY_V, down: false },
    { usage: LEFT_GUI, down: false },
  ]);
}
