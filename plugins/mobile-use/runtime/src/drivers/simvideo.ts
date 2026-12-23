import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getStateBaseDir } from '../config/state.ts';
import { buildRuntimeEnv, defaultCommandRunner, type CommandRunner } from '../utils/exec.ts';
import { buildNativeHelper, PANELS_HEADER, RetryingBuild, selectedDeveloperDir } from './native-build.ts';

export type VideoHelper = ChildProcessByStdio<Writable, Readable, null>;

const FRAMEWORKS = ['Foundation', 'CoreMedia', 'CoreVideo', 'IOSurface', 'VideoToolbox'] as const;

/** Builds and launches the framebuffer encoder. Packet format: see simvideo.m. */
export class SimVideo {
  private readonly run: CommandRunner;
  private readonly cacheDir: string;
  private readonly program = new RetryingBuild(() => this.prepare().catch((error: unknown) => {
    this.reason = error instanceof Error ? error.message : String(error);
    return null;
  }));
  reason: string | null = null;

  constructor(run: CommandRunner = defaultCommandRunner, options: { cacheDir?: string } = {}) {
    this.run = run;
    this.cacheDir = options.cacheDir ?? join(getStateBaseDir(), 'digitizer');
  }

  private async prepare(): Promise<{ executable: string; developer: string } | null> {
    const developer = await selectedDeveloperDir(this.run);
    if (!developer) {
      this.reason = 'Xcode is not selected';
      return null;
    }
    const executable = await buildNativeHelper(this.run, {
      source: fileURLToPath(new URL('./simvideo.m', import.meta.url)),
      headers: [PANELS_HEADER],
      directory: this.cacheDir,
      name: 'video',
      frameworks: FRAMEWORKS,
      timeoutMs: 30_000,
    });
    if (!executable) {
      this.reason = 'Video helper build failed';
      return null;
    }
    this.reason = null;
    return { executable, developer };
  }

  async start(deviceId: string): Promise<VideoHelper | null> {
    const program = await this.program.get();
    if (!program) return null;
    return spawn(program.executable, [program.developer, deviceId], {
      env: buildRuntimeEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  }
}
