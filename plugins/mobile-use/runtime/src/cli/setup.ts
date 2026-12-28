import type { Boot, BootSource } from '../hub/simulator-lifecycle.ts';
import { spawn } from 'node:child_process';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { Platform } from '../drivers/types.ts';
import { buildRuntimeEnv } from '../utils/exec.ts';
import { runDoctor } from './doctor.ts';

export type SetupActionId =
  | 'boot_device'
  | 'setup_ios_all'
  | 'setup_android_all'
  | 'install_ios_runtime'
  | 'open_xcode'
  | 'install_ios_serve_sim'
  | 'install_ios_idb'
  | 'install_android_platform_tools'
  | 'install_android_studio'
  | 'open_android_studio';

export const SETUP_ALLOWED_ACTIONS: readonly SetupActionId[] = [
  'boot_device',
  'setup_ios_all',
  'setup_android_all',
  'install_ios_runtime',
  'open_xcode',
  'install_ios_serve_sim',
  'install_ios_idb',
  'install_android_platform_tools',
  'install_android_studio',
  'open_android_studio',
] as const;

export interface SetupStep {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'error';
  detail?: string;
}

export interface SetupJob {
  id: string;
  action: SetupActionId;
  label: string;
  platform: Platform;
  status: 'running' | 'done' | 'error';
  startedAt: string;
  finishedAt?: string;
  lastLine: string;
  error?: string;
  steps?: SetupStep[];
}

const INSTALL_IOS_IDB_SCRIPT = [
  'set -e',
  'export HOMEBREW_NO_AUTO_UPDATE=1',
  'export HOMEBREW_NO_INSTALL_CLEANUP=1',
  'BASE_DIR="$HOME/.gemini/antigravity/mobile-use"',
  'BIN_DIR="$BASE_DIR/bin"',
  'mkdir -p "$BIN_DIR"',
  'export PATH="$BIN_DIR:$BASE_DIR/venv/bin:$PATH"',
  'if ! command -v idb_companion >/dev/null 2>&1; then',
  '  BREW_OK=0',
  '  if command -v brew >/dev/null 2>&1; then',
  '    brew tap facebook/fb || true',
  '    brew trust facebook/fb >/dev/null 2>&1 || true',
  '    if brew install facebook/fb/idb-companion; then',
  '      BREW_OK=1',
  '    fi',
  '  fi',
  '  if [ "$BREW_OK" -ne 1 ] && ! command -v idb_companion >/dev/null 2>&1; then',
  '    echo "Homebrew install blocked (e.g. Xcode CLT check); extracting official prebuilt idb-companion archive..."',
  '    BREW_REPO="$(brew --repository 2>/dev/null || echo /opt/homebrew)"',
  '    FORMULA="$BREW_REPO/Library/Taps/facebook/homebrew-fb/idb-companion.rb"',
  '    ARCHIVE_URL="$(sed -n \'s/^[[:space:]]*url[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$FORMULA" 2>/dev/null | head -n 1)"',
  '    if [ -z "$ARCHIVE_URL" ]; then',
  '      echo "Could not resolve idb-companion release URL from Homebrew tap. Run xcode-select --install and retry." >&2',
  '      exit 1',
  '    fi',
  '    IDB_DIR="$BASE_DIR/idb-companion"',
  '    TMP_TGZ="$BASE_DIR/idb-companion.tar.gz"',
  '    rm -rf "$IDB_DIR" "$TMP_TGZ"',
  '    mkdir -p "$IDB_DIR"',
  '    curl -fSL --connect-timeout 15 --max-time 180 "$ARCHIVE_URL" -o "$TMP_TGZ"',
  '    tar -xzf "$TMP_TGZ" -C "$IDB_DIR"',
  '    rm -f "$TMP_TGZ"',
  '    xattr -dr com.apple.quarantine "$IDB_DIR" >/dev/null 2>&1 || true',
  '    if [ ! -x "$IDB_DIR/idb_companion" ]; then',
  '      echo "Downloaded idb-companion archive missing idb_companion executable." >&2',
  '      exit 1',
  '    fi',
  '    ln -sf "$IDB_DIR/idb_companion" "$BIN_DIR/idb_companion"',
  '    if [ -x "$IDB_DIR/idb-repl" ]; then ln -sf "$IDB_DIR/idb-repl" "$BIN_DIR/idb-repl"; fi',
  '  fi',
  'fi',
  'if ! command -v idb >/dev/null 2>&1; then',
  '  if command -v pipx >/dev/null 2>&1; then',
  '    pipx install fb-idb || pipx upgrade fb-idb',
  '  else',
  '    PY_BIN=""',
  '    for cand in python3.12 python3.11 python3.13 python3; do',
  '      if command -v "$cand" >/dev/null 2>&1; then PY_BIN="$(command -v "$cand")"; break; fi',
  '    done',
  '    VENV="$BASE_DIR/venv"',
  '    if [ -d "$VENV" ] && [ ! -x "$VENV/bin/idb" ]; then rm -rf "$VENV"; fi',
  '    "$PY_BIN" -m venv "$VENV"',
  '    "$VENV/bin/pip" install --upgrade --prefer-binary pip fb-idb',
  '  fi',
  'fi',
  'command -v idb_companion >/dev/null 2>&1 && command -v idb >/dev/null 2>&1',
].join('\n');

const INSTALL_IOS_SERVE_SIM_SCRIPT = [
  'set -e',
  'BASE_DIR="$HOME/.gemini/antigravity/mobile-use"',
  'BIN_DIR="$BASE_DIR/bin"',
  'PREFIX_DIR="$BASE_DIR/serve-sim"',
  'mkdir -p "$BIN_DIR" "$PREFIX_DIR"',
  'export PATH="$BIN_DIR:$PATH"',
  'if ! command -v serve-sim >/dev/null 2>&1; then',
  '  echo "Installing serve-sim (60 FPS + WebSocket iOS simulator engine)..."',
  '  npm install --no-audit --no-fund --prefix "$PREFIX_DIR" serve-sim',
  '  if [ -x "$PREFIX_DIR/node_modules/.bin/serve-sim" ]; then',
  '    ln -sf "$PREFIX_DIR/node_modules/.bin/serve-sim" "$BIN_DIR/serve-sim"',
  '  fi',
  'fi',
  'command -v serve-sim >/dev/null 2>&1',
].join('\n');

const SETUP_COMMANDS: Record<
  Exclude<SetupActionId, 'boot_device' | 'setup_ios_all' | 'setup_android_all'>,
  { label: string; platform: Platform; cmd: string; args: string[] }
> = {
  install_ios_runtime: {
    label: 'Downloading iOS Simulator Runtime',
    platform: 'ios',
    cmd: 'xcodebuild',
    args: ['-downloadPlatform', 'iOS'],
  },
  open_xcode: {
    label: 'Opening Xcode',
    platform: 'ios',
    cmd: 'open',
    args: ['-a', 'Xcode'],
  },
  install_ios_serve_sim: {
    label: 'Installing serve-sim (60 FPS + WebSocket)',
    platform: 'ios',
    cmd: 'sh',
    args: ['-c', INSTALL_IOS_SERVE_SIM_SCRIPT],
  },
  install_ios_idb: {
    label: 'Installing iOS touch engine (idb)',
    platform: 'ios',
    cmd: 'sh',
    args: ['-c', INSTALL_IOS_IDB_SCRIPT],
  },
  install_android_platform_tools: {
    label: 'Installing Android Platform Tools (adb)',
    platform: 'android',
    cmd: 'brew',
    args: ['install', '--cask', 'android-platform-tools'],
  },
  install_android_studio: {
    label: 'Installing Android Studio via Homebrew',
    platform: 'android',
    cmd: 'brew',
    args: ['install', '--cask', 'android-studio'],
  },
  open_android_studio: {
    label: 'Opening Android Studio',
    platform: 'android',
    cmd: 'open',
    args: ['-a', 'Android Studio'],
  },
};

function runShellStep(
  job: SetupJob,
  step: SetupStep,
  cmd: string,
  args: string[],
): Promise<void> {
  return new Promise((resolveStep, rejectStep) => {
    step.status = 'running';
    step.detail = '正在执行...';
    job.lastLine = step.label;
    const child = spawn(cmd, args, {
      env: buildRuntimeEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let lastOut = '';
    const onChunk = (buf: Buffer) => {
      const lines = buf
        .toString('utf8')
        .split(/[\r\n]+/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        lastOut = lines[lines.length - 1]!.slice(0, 180);
        job.lastLine = lastOut;
        step.detail = lastOut;
      }
    };
    child.stdout?.on('data', onChunk);
    child.stderr?.on('data', onChunk);
    child.on('error', (err) => {
      step.status = 'error';
      step.detail = err.message;
      rejectStep(err);
    });
    child.on('close', (code) => {
      if (code === 0) {
        step.status = 'done';
        step.detail = '已完成';
        resolveStep();
      } else {
        const msg = lastOut || `退出码 ${code}`;
        step.status = 'error';
        step.detail = msg;
        rejectStep(new Error(msg));
      }
    });
  });
}

export class SetupRunner {
  private readonly jobs: SetupJob[] = [];
  private readonly inflight = new Map<string, Promise<SetupJob>>();
  private readonly drivers?: DriverRegistry;

  private readonly boot: Boot;

  constructor(drivers?: DriverRegistry, boot?: Boot) {
    this.boot = boot ?? ((platform, selector, wait) => drivers!.get(platform).bootDevice(selector, wait));
    this.drivers = drivers;
  }

  listJobs(): SetupJob[] {
    return this.jobs;
  }

  private recordJob(job: SetupJob): void {
    this.jobs.unshift(job);
    if (this.jobs.length > 8) this.jobs.pop();
  }

  launch(action: SetupActionId, platform?: Platform, deviceId?: string, source?: BootSource): SetupJob {
    const existingRunning = this.jobs.find((j) => j.action === action && j.status === 'running');
    if (existingRunning) return existingRunning;

    const id = `${action}-${Date.now()}`;

    const origin = { ...source, task: source?.task || id };
    if (action === 'boot_device') {
      const targetPlatform: Platform = platform ?? 'ios';
      const job: SetupJob = {
        id,
        action,
        label: targetPlatform === 'android' ? 'Booting Android Emulator' : 'Booting ' + targetPlatform + ' Simulator',
        platform: targetPlatform,
        status: 'running',
        startedAt: new Date().toISOString(),
        lastLine: 'Starting virtual device...',
      };
      this.recordJob(job);

      if (!this.drivers) {
        job.status = 'error';
        job.error = 'Device drivers are unavailable in this hub instance.';
        job.finishedAt = new Date().toISOString();
        return job;
      }

      const promise = this.boot(targetPlatform, deviceId, 90, origin)
        .then((dev) => {
          job.status = 'done';
          job.lastLine = `Booted ${dev.name} (${dev.osVersion})`;
          job.finishedAt = new Date().toISOString();
          return job;
        })
        .catch((err) => {
          job.status = 'error';
          job.error = err instanceof Error ? err.message : String(err);
          job.lastLine = job.error;
          job.finishedAt = new Date().toISOString();
          return job;
        })
        .finally(() => {
          this.inflight.delete(job.id);
        });
      this.inflight.set(job.id, promise);
      return job;
    }

    if (action === 'setup_ios_all') {
      const steps: SetupStep[] = [
        { id: 'ios-runtime', label: '检查并安装 iOS 模拟器镜像', status: 'pending' },
        { id: 'ios-idb', label: '安装 iOS 触控与按键引擎 (idb)', status: 'pending' },
        { id: 'ios-boot', label: '启动默认 iPhone 模拟器', status: 'pending' },
      ];
      const job: SetupJob = {
        id,
        action,
        label: 'iOS 一键 Setup',
        platform: 'ios',
        status: 'running',
        startedAt: new Date().toISOString(),
        lastLine: '正在检查本机 iOS 环境...',
        steps,
      };
      this.recordJob(job);

      const promise = (async () => {
        const doc = await runDoctor('ios');
        const hasRuntime = doc.checks.some((c) => c.name === 'ios-simulator-runtime' && c.available);
        const hasServeSim = doc.checks.some((c) => c.name === 'serve-sim' && c.available);
        const hasIdb = doc.checks.some((c) => c.name === 'idb' && c.available);

        if (hasRuntime) {
          steps[0]!.status = 'done';
          steps[0]!.detail = '已就绪';
        } else {
          await runShellStep(job, steps[0]!, 'xcodebuild', ['-downloadPlatform', 'iOS']);
        }

        if (hasServeSim || hasIdb) {
          steps[1]!.status = 'done';
          steps[1]!.detail = hasServeSim ? 'serve-sim 已就绪' : 'idb 已就绪';
        } else if (process.arch === 'arm64') {
          try {
            await runShellStep(job, steps[1]!, 'sh', ['-c', INSTALL_IOS_SERVE_SIM_SCRIPT]);
          } catch {
            await runShellStep(job, steps[1]!, 'sh', ['-c', INSTALL_IOS_IDB_SCRIPT]);
          }
        } else {
          await runShellStep(job, steps[1]!, 'sh', ['-c', INSTALL_IOS_IDB_SCRIPT]);
        }

        steps[2]!.status = 'running';
        steps[2]!.detail = '正在启动模拟器...';
        job.lastLine = '正在启动 iOS 模拟器...';
        if (this.drivers) {
          const dev = await this.boot('ios', deviceId, 90, origin);
          steps[2]!.status = 'done';
          steps[2]!.detail = `已启动 ${dev.name}`;
        } else {
          steps[2]!.status = 'done';
          steps[2]!.detail = '已跳过';
        }

        job.status = 'done';
        job.lastLine = 'iOS 环境已全部就绪';
        job.finishedAt = new Date().toISOString();
        return job;
      })()
        .catch((err) => {
          const failed = steps.find((s) => s.status === 'running' || s.status === 'error');
          if (failed && failed.status === 'running') {
            failed.status = 'error';
            failed.detail = err instanceof Error ? err.message : String(err);
          }
          job.status = 'error';
          job.error = `${failed ? `${failed.label} 失败：` : ''}${err instanceof Error ? err.message : String(err)}`;
          job.lastLine = job.error;
          job.finishedAt = new Date().toISOString();
          return job;
        })
        .finally(() => {
          this.inflight.delete(job.id);
        });
      this.inflight.set(job.id, promise);
      return job;
    }

    if (action === 'setup_android_all') {
      const steps: SetupStep[] = [
        { id: 'android-tools', label: '检查并安装 Android 调试桥 (adb)', status: 'pending' },
        { id: 'android-image', label: '下载 Android 模拟器引擎与系统镜像', status: 'pending' },
        { id: 'android-avd', label: '创建默认 Pixel 模拟器 (AVD)', status: 'pending' },
        { id: 'android-boot', label: '启动 Android 模拟器', status: 'pending' },
      ];
      const job: SetupJob = {
        id,
        action,
        label: 'Android 一键 Setup',
        platform: 'android',
        status: 'running',
        startedAt: new Date().toISOString(),
        lastLine: '正在检查本机 Android 环境...',
        steps,
      };
      this.recordJob(job);

      const promise = (async () => {
        const doc = await runDoctor('android');
        const hasAdb = doc.checks.some((c) => c.name === 'adb' && c.available);
        const hasTarget = doc.checks.some((c) => c.name === 'android-target' && c.available);
        const abi = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
        const sysImg = `system-images;android-35;google_apis;${abi}`;

        if (hasAdb && hasTarget) {
          steps[0]!.status = 'done';
          steps[0]!.detail = '已就绪';
          steps[1]!.status = 'done';
          steps[1]!.detail = '已就绪';
          steps[2]!.status = 'done';
          steps[2]!.detail = '已就绪';
        } else {
          if (hasAdb) {
            steps[0]!.status = 'done';
            steps[0]!.detail = 'adb 已就绪';
          } else {
            await runShellStep(job, steps[0]!, 'brew', ['install', '--cask', 'android-platform-tools']);
          }

          const env = buildRuntimeEnv();
          const sdkRoot = env.ANDROID_HOME || `${process.env.HOME ?? ''}/Library/Android/sdk`;
          const androidSdkScript = [
            'set -e',
            'export HOMEBREW_NO_AUTO_UPDATE=1',
            'export HOMEBREW_NO_INSTALL_CLEANUP=1',
            'if ! command -v sdkmanager >/dev/null 2>&1; then brew install --cask android-commandlinetools; fi',
            `mkdir -p "${sdkRoot}"`,
            'PROXY_ARGS=""',
            'PROXY_URL="${HTTPS_PROXY:-${https_proxy:-${HTTP_PROXY:-${http_proxy:-}}}}"',
            'if [ -n "$PROXY_URL" ]; then',
            '  P_HOST="$(printf "%s" "$PROXY_URL" | sed -E \'s#^https?://([^/:]+).*#\\1#\')"',
            '  P_PORT="$(printf "%s" "$PROXY_URL" | sed -E \'s#^https?://[^/:]+:([0-9]+).*#\\1#\')"',
            '  if [ -n "$P_HOST" ] && [ -n "$P_PORT" ] && [ "$P_HOST" != "$PROXY_URL" ] && [ "$P_PORT" != "$PROXY_URL" ]; then',
            '    PROXY_ARGS="--proxy=http --proxy_host=$P_HOST --proxy_port=$P_PORT"',
            '  fi',
            'elif command -v scutil >/dev/null 2>&1; then',
            '  SC="$(scutil --proxy 2>/dev/null || true)"',
            '  if printf "%s" "$SC" | grep -q "HTTPEnable : 1"; then',
            '    P_HOST="$(printf "%s" "$SC" | awk \'/HTTPProxy :/{print $3; exit}\')"',
            '    P_PORT="$(printf "%s" "$SC" | awk \'/HTTPPort :/{print $3; exit}\')"',
            '    if [ -n "$P_HOST" ] && [ -n "$P_PORT" ]; then',
            '      PROXY_ARGS="--proxy=http --proxy_host=$P_HOST --proxy_port=$P_PORT"',
            '    fi',
            '  fi',
            'fi',
            'export JAVA_OPTS="-Djava.net.useSystemProxies=true ${JAVA_OPTS:-}"',
            `(yes | sdkmanager --sdk_root="${sdkRoot}" $PROXY_ARGS --licenses >/dev/null 2>&1 || true)`,
            `sdkmanager --sdk_root="${sdkRoot}" $PROXY_ARGS "platform-tools" "emulator" "platforms;android-35" "${sysImg}"`,
          ].join('\n');
          await runShellStep(job, steps[1]!, 'sh', ['-c', androidSdkScript]);

          await runShellStep(job, steps[2]!, 'sh', [
            '-c',
            `echo "no" | avdmanager create avd --force -n Pixel_MobileUse -k "${sysImg}" -d pixel`,
          ]);
        }

        steps[3]!.status = 'running';
        steps[3]!.detail = '正在启动模拟器...';
        job.lastLine = '正在启动 Android 模拟器...';
        if (this.drivers) {
          const dev = await this.boot('android', deviceId, 120, origin);
          steps[3]!.status = 'done';
          steps[3]!.detail = `已启动 ${dev.name}`;
        } else {
          steps[3]!.status = 'done';
          steps[3]!.detail = '已跳过';
        }

        job.status = 'done';
        job.lastLine = 'Android 环境已全部就绪';
        job.finishedAt = new Date().toISOString();
        return job;
      })()
        .catch((err) => {
          const failed = steps.find((s) => s.status === 'running' || s.status === 'error');
          if (failed && failed.status === 'running') {
            failed.status = 'error';
            failed.detail = err instanceof Error ? err.message : String(err);
          }
          job.status = 'error';
          job.error = `${failed ? `${failed.label} 失败：` : ''}${err instanceof Error ? err.message : String(err)}`;
          job.lastLine = job.error;
          job.finishedAt = new Date().toISOString();
          return job;
        })
        .finally(() => {
          this.inflight.delete(job.id);
        });
      this.inflight.set(job.id, promise);
      return job;
    }

    const spec = SETUP_COMMANDS[action];
    const job: SetupJob = {
      id,
      action,
      label: spec.label,
      platform: spec.platform,
      status: 'running',
      startedAt: new Date().toISOString(),
      lastLine: `Running: ${spec.cmd} ${spec.args.join(' ')}`,
    };
    this.recordJob(job);

    const promise = new Promise<SetupJob>((resolveJob) => {
      const child = spawn(spec.cmd, spec.args, {
        env: buildRuntimeEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const onChunk = (buf: Buffer) => {
        const lines = buf
          .toString('utf8')
          .split(/[\r\n]+/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length > 0) {
          job.lastLine = lines[lines.length - 1]!.slice(0, 180);
        }
      };
      child.stdout?.on('data', onChunk);
      child.stderr?.on('data', onChunk);
      child.on('error', (err) => {
        job.status = 'error';
        job.error = err.message;
        job.lastLine = err.message;
        job.finishedAt = new Date().toISOString();
        resolveJob(job);
      });
      child.on('close', (code) => {
        job.finishedAt = new Date().toISOString();
        if (code === 0) {
          job.status = 'done';
          job.lastLine = `${spec.label} completed.`;
        } else {
          job.status = 'error';
          job.error = job.lastLine || `Exited with code ${code}`;
        }
        resolveJob(job);
      });
    }).finally(() => {
      this.inflight.delete(job.id);
    });
    this.inflight.set(job.id, promise);
    return job;
  }

  async waitFor(jobId: string): Promise<SetupJob | undefined> {
    const pending = this.inflight.get(jobId);
    if (pending) return pending;
    return this.jobs.find((j) => j.id === jobId);
  }

  async runAndWait(
    action: SetupActionId,
    platform?: Platform,
    deviceId?: string,
    source?: BootSource,
  ): Promise<SetupJob> {
    const job = this.launch(action, platform, deviceId, source);
    return (await this.waitFor(job.id)) ?? job;
  }
}
