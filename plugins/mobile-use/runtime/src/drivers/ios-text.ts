import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getStateBaseDir } from '../config/state.ts';
import { buildRuntimeEnv, defaultCommandRunner, type CommandRunner } from '../utils/exec.ts';
import type { DigitizerCommand } from './dtuhid.ts';
import { pasteWithHardwareKeys, sendHardwareKeys } from './ios-keyboard.ts';
import { buildNativeHelper, RetryingBuild, selectedDeveloperDir } from './native-build.ts';

const SPACE = 0x2c;
const BACKSPACE = 0x2a;
const ANSWER_TIMEOUT_MS = 10_000;
const FIRST_IOS_WITHOUT_SYNTHETIC_PASTE = 27;
/** Starting takes up to a second, so a helper stays for the rest of a sentence. */
const IDLE_MS = 60_000;
/** What idb can type: it presses the keys of a US keyboard. */
export const US_KEYBOARD_TEXT = /^[\t\n\x20-\x7e]*$/;

/**
 * `field`: written, and the app was told. `silent`: written, but the app needs a typed key to notice.
 * `none`: not written. `unknown`: the helper stopped while it was writing.
 */
export type WriteResult = 'field' | 'silent' | 'none' | 'unknown';

type Program = { executable: string; developer: string };

/** One running helper. It gets one request at a time. */
class TextHelper {
  private readonly child: ChildProcessByStdio<Writable, Readable, null>;
  private last: Promise<unknown> = Promise.resolve();
  private answer: (result: WriteResult) => void = () => {};
  private writing = false;
  private closed = false;

  constructor(program: Program, deviceId: string, onClose: () => void) {
    this.child = spawn(program.executable, [program.developer, deviceId], {
      env: buildRuntimeEnv(), stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.child.unref();
    const close = () => {
      this.closed = true;
      this.answer(this.writing ? 'unknown' : 'none');
      onClose();
    };
    this.child.once('error', close);
    this.child.once('close', close);
    // A broken pipe closes the process, which is handled above.
    this.child.stdin.on('error', () => this.child.kill());
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      if (line === 'writing') this.writing = true;
      else this.answer(line === 'field' || line === 'silent' ? line : 'none');
    });
  }

  write(text: string): Promise<WriteResult> {
    const result = this.last.then(() => this.ask(text));
    this.last = result;
    return result;
  }

  private ask(text: string): Promise<WriteResult> {
    if (this.closed) return Promise.resolve('none');
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.child.kill(), ANSWER_TIMEOUT_MS);
      this.writing = false;
      this.answer = (result) => {
        clearTimeout(timer);
        this.answer = () => {};
        resolve(result);
      };
      this.child.stdin.write(`${Buffer.from(text, 'utf8').toString('base64')}\n`);
    });
  }

  stop(): void { this.child.kill(); }
}

/** Writes at the caret of the focused text field through the simulator's accessibility bridge. */
export class FocusedTextWriter {
  private readonly run: CommandRunner;
  private readonly directory: string;
  private readonly program = new RetryingBuild(() => this.prepare());
  private readonly helpers = new Map<string, { helper: TextHelper; idle?: NodeJS.Timeout }>();

  constructor(run: CommandRunner = defaultCommandRunner, directory = join(getStateBaseDir(), 'digitizer')) {
    this.run = run;
    this.directory = directory;
  }

  async write(deviceId: string, text: string): Promise<WriteResult> {
    const program = await this.program.get();
    if (!program) return 'none';
    const { helper, idle } = this.helpers.get(deviceId) ?? { helper: this.start(program, deviceId) };
    clearTimeout(idle);
    this.helpers.set(deviceId, { helper, idle: setTimeout(() => helper.stop(), IDLE_MS).unref() });
    return helper.write(text);
  }

  disconnect(deviceId: string): void {
    clearTimeout(this.helpers.get(deviceId)?.idle);
    this.helpers.get(deviceId)?.helper.stop();
    this.helpers.delete(deviceId);
  }

  dispose(): void {
    for (const deviceId of [...this.helpers.keys()]) this.disconnect(deviceId);
  }

  private start(program: Program, deviceId: string): TextHelper {
    const helper = new TextHelper(program, deviceId, () => {
      if (this.helpers.get(deviceId)?.helper === helper) this.disconnect(deviceId);
    });
    return helper;
  }

  private async prepare(): Promise<Program | null> {
    const developer = await selectedDeveloperDir(this.run);
    const executable = developer && (await buildNativeHelper(this.run, {
      source: fileURLToPath(new URL('./axtext.m', import.meta.url)),
      directory: this.directory,
      name: 'text',
      frameworks: ['AppKit'],
    }));
    return developer && executable ? { executable, developer } : null;
  }
}

export interface TextRoute {
  run: CommandRunner;
  writer: Pick<FocusedTextWriter, 'write'>;
  send: (command: DigitizerCommand) => Promise<boolean>;
  /** Turns on the accessibility of apps. False when that was done before. */
  enableAccessibility: (deviceId: string) => Promise<boolean>;
}

/**
 * Puts text of any script into the focused field. False when only typing it key by key is left.
 *
 * Cmd+V comes last: it replaces what was on the simulator's pasteboard, and nothing tells
 * whether the text arrived. Where iOS refuses such a paste, this fails instead.
 */
export async function insertAnyText(route: TextRoute, deviceId: string, text: string): Promise<boolean> {
  let result = await route.writer.write(deviceId, text);
  if (result === 'none' && (await route.enableAccessibility(deviceId))) {
    result = await route.writer.write(deviceId, text);
  }
  if (result === 'silent') await typeAndErase(route.send);
  if (result === 'unknown') throw new Error('Text input was interrupted. Check the field before typing again.');
  if (result !== 'none') return true;
  if (US_KEYBOARD_TEXT.test(text)) return false;
  if (await refusesSyntheticPaste(route.run, deviceId)) {
    throw new Error('No text field accepts this text. Tap a field first. A password field takes only ASCII.');
  }
  return pasteWithHardwareKeys(route.run, route.send, deviceId, text);
}

/** iOS 27 asks for permission when no real keyboard started the paste, and a simulator cannot show the question. */
async function refusesSyntheticPaste(run: CommandRunner, deviceId: string): Promise<boolean> {
  const version = await run('xcrun', ['simctl', 'getenv', deviceId, 'SIMULATOR_RUNTIME_VERSION'], { timeoutMs: 4000 });
  return version.exitCode === 0 && Number.parseInt(version.stdout, 10) >= FIRST_IOS_WITHOUT_SYNTHETIC_PASTE;
}

/** Multi-line views and search fields report a change to their app only for typed keys. */
async function typeAndErase(send: TextRoute['send']): Promise<void> {
  await sendHardwareKeys(send, [
    { usage: SPACE, down: true },
    { usage: SPACE, down: false },
    { usage: BACKSPACE, down: true },
    { usage: BACKSPACE, down: false },
  ]);
}
