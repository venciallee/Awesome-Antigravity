import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserFromEnv } from '../shared/browser-env.ts';
import type { DoctorReport, DoctorToolCheck } from '../types.ts';

function tryRunVersion(bin: string, args: string[]): string | null {
  try {
    const out = execFileSync(bin, args, {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const firstLine = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return firstLine ?? null;
  } catch {
    return null;
  }
}

function findInPath(names: string[]): string | null {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  for (const name of names) {
    try {
      const out = execFileSync(finder, [name], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const first = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean);
      if (first && existsSync(first)) return first;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function probeBinary(
  envVars: string[],
  knownPaths: string[],
  pathNames: string[],
  versionArgs: string[],
): DoctorToolCheck {
  for (const key of envVars) {
    const val = process.env[key];
    if (val && existsSync(val)) {
      return {
        available: true,
        path: val,
        version: tryRunVersion(val, versionArgs),
      };
    }
  }

  for (const p of knownPaths) {
    if (existsSync(p)) {
      return {
        available: true,
        path: p,
        version: tryRunVersion(p, versionArgs),
      };
    }
  }

  const fromPath = findInPath(pathNames);
  if (fromPath) {
    return {
      available: true,
      path: fromPath,
      version: tryRunVersion(fromPath, versionArgs),
    };
  }

  return { available: false, path: null, version: null };
}

export function probeChromium(): DoctorToolCheck {
  const fromEnv = browserFromEnv();
  if (fromEnv !== undefined) {
    return { available: fromEnv !== null, path: fromEnv, version: fromEnv && tryRunVersion(fromEnv, ['--version']) };
  }
  const macPaths = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ];
  const linuxPaths = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const winPaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];

  const known =
    process.platform === 'darwin' ? macPaths : process.platform === 'win32' ? winPaths : linuxPaths;
  return probeBinary(
    [],
    known,
    ['google-chrome', 'chromium', 'chromium-browser', 'chrome'],
    ['--version'],
  );
}

export function probeBlender(): DoctorToolCheck {
  const macPaths = ['/Applications/Blender.app/Contents/MacOS/Blender'];
  const linuxPaths = ['/usr/bin/blender', '/snap/bin/blender'];
  const winPaths = ['C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe'];

  const known =
    process.platform === 'darwin' ? macPaths : process.platform === 'win32' ? winPaths : linuxPaths;
  return probeBinary(['AGY_BLENDER_PATH','BLENDER_PATH','BLENDER'], known, ['blender'], ['--version']);
}

export function probeFfmpeg(): DoctorToolCheck {
  const known = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
  return probeBinary(['FFMPEG_PATH'], known, ['ffmpeg'], ['-version']);
}

export function runDoctor(): DoctorReport {
  const nodeMajor = Number(process.versions.node.split('.')[0] ?? 0);
  const hasStrip = typeof (nodeModule as unknown as Record<string, unknown>).stripTypeScriptTypes === 'function';
  const chromium = probeChromium();
  const blender = probeBlender();
  const ffmpeg = probeFfmpeg();

  const recommendations: string[] = [];
  if (nodeMajor < 22) {
    recommendations.push('Upgrade Node.js to >= 22.13 (or 23.2+) for native TypeScript stripping and global WebSocket.');
  }
  if (!chromium.available) {
    recommendations.push(
      'Optional: Install Chrome/Chromium (or set CHROMIUM_PATH) to unlock headless CDP layout probes, vector PDF export, and full-fidelity editable PPTX.',
    );
  }
  if (!blender.available) {
    recommendations.push(
      'Optional: Install Blender 3.6+ (or set BLENDER_PATH) for photorealistic Cycles/EEVEE 3D renders and .glb export (WebGL2 primitive previews are available with a compatible browser).',
    );
  }
  if (!ffmpeg.available) {
    recommendations.push(
      'Optional: Install ffmpeg to encode motion stage frame sequences into MP4/WebM videos.',
    );
  }

  return {
    ok: nodeMajor >= 22,
    platform: process.platform,
    arch: process.arch,
    node: {
      version: process.versions.node,
      supported: nodeMajor >= 22,
      stripTypeScriptTypes: hasStrip,
    },
    chromium,
    blender,
    ffmpeg,
    capabilities: {
      localCanvas: true,
      staticEval: true,
      cdpEvalAndExport: chromium.available,
      editablePptx: chromium.available ? 'full-cdp' : 'html-fallback',
      vectorPdf: chromium.available,
      threeJs3d: true,
      webgl2Preview: chromium.available ? 'requires-draw-check' : 'html-only',
      blender3d: blender.available,
      videoEncode: ffmpeg.available,
    },
    recommendations,
  };
}

function formatHumanReport(report: DoctorReport): string {
  const mark = (ok: boolean) => (ok ? '[OK]' : '[--]');
  const lines = [
    `AGY Design Doctor (${report.platform}/${report.arch})`,
    `  ${mark(report.node.supported)} Node.js: ${report.node.version} (stripTypeScriptTypes: ${report.node.stripTypeScriptTypes})`,
    `  ${mark(report.chromium.available)} Chromium: ${report.chromium.available ? `${report.chromium.version ?? 'detected'} (${report.chromium.path})` : 'not found (static eval & HTML PPTX fallback active)'}`,
    `  ${mark(report.blender.available)} Blender:  ${report.blender.available ? `${report.blender.version ?? 'detected'} (${report.blender.path})` : 'not found (Pure-Three.js stage active)'}`,
    `  ${mark(report.ffmpeg.available)} ffmpeg:   ${report.ffmpeg.available ? `${report.ffmpeg.version ?? 'detected'} (${report.ffmpeg.path})` : 'not found (optional for video export)'}`,
  ];
  if (report.recommendations.length > 0) {
    lines.push('', 'Recommendations:');
    for (const rec of report.recommendations) {
      lines.push(`  - ${rec}`);
    }
  }
  return lines.join('\n');
}

const isMain =
  Boolean(process.argv[1]) &&
  (resolve(process.argv[1]!) === fileURLToPath(import.meta.url) ||
    process.argv[1]!.endsWith('/doctor.js') ||
    process.argv[1]!.endsWith('\\doctor.js'));

if (isMain) {
  const report = runDoctor();
  const asJson = process.argv.includes('--json');
  console.log(asJson ? JSON.stringify(report, null, 2) : formatHumanReport(report));
  if (!report.ok) process.exitCode = 1;
}
