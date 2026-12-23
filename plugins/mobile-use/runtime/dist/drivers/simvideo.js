import { spawn,                          } from 'node:child_process';
import { join } from 'node:path';
                                                      
import { fileURLToPath } from 'node:url';
import { getStateBaseDir } from '../config/state.js';
import { buildRuntimeEnv, defaultCommandRunner,                    } from '../utils/exec.js';
import { buildNativeHelper, PANELS_HEADER, RetryingBuild, selectedDeveloperDir } from './native-build.js';

                                                                        

const FRAMEWORKS = ['Foundation', 'CoreMedia', 'CoreVideo', 'IOSurface', 'VideoToolbox']         ;

/** Builds and launches the framebuffer encoder. Packet format: see simvideo.m. */
export class SimVideo {
                   run               ;
                   cacheDir        ;
                   program = new RetryingBuild(() => this.prepare().catch((error         ) => {
    this.reason = error instanceof Error ? error.message : String(error);
    return null;
  }));
  reason                = null;

  constructor(run                = defaultCommandRunner, options                        = {}) {
    this.run = run;
    this.cacheDir = options.cacheDir ?? join(getStateBaseDir(), 'digitizer');
  }

          async prepare()                                                            {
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

  async start(deviceId        )                              {
    const program = await this.program.get();
    if (!program) return null;
    return spawn(program.executable, [program.developer, deviceId], {
      env: buildRuntimeEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  }
}
