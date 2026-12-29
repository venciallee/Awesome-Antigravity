#!/usr/bin/env node
/**
 * Lightweight read-only SessionStart hook for AGY Design.
 *
 * Responsibilities (zero disk writes inside the user's git workspace):
 * 1. Catalog the current Antigravity workspacePath (+ ANTIGRAVITY_PROJECT_ID when set)
 *    into ~/.gemini/antigravity/agy-design-projects.json so Design Studio's "Link to Project"
 *    picker lists known Antigravity projects automatically.
 * 2. If the current Antigravity workspace already has manually linked design project(s)
 *    or an existing <workspace>/.design/, sync its default design project and emit a single
 *    concise systemMessage so bare chat UI requests and side-pane "+" launches hit the right board.
 * 3. If the workspace has no linked design project yet, stay completely silent ({}).
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';

function getRegistryPath() {
  const override = process.env.AGY_DESIGN_REGISTRY_PATH;
  if (override === 'none' || override === 'off') return null;
  if (override && override.trim()) return resolve(override.trim());
  return join(homedir(), '.gemini', 'antigravity', 'agy-design-projects.json');
}

function isEphemeralTemp(p) {
  const abs = resolve(p);
  const sysTmp = resolve(tmpdir());
  return (
    abs === sysTmp ||
    abs.startsWith(`${sysTmp}${sep}`) ||
    abs.startsWith('/tmp/') ||
    abs.startsWith('/private/tmp/') ||
    abs.startsWith('/var/folders/') ||
    abs.startsWith('/private/var/folders/')
  );
}

function isDesignInitialized(rootPath) {
  const designDir = join(resolve(rootPath), '.design');
  return existsSync(join(designDir, 'project.json')) || existsSync(join(designDir, 'canvas.json'));
}

function readTitle(rootPath, fallback) {
  try {
    const designDir = join(resolve(rootPath), '.design');
    const p = existsSync(join(designDir, 'project.json'))
      ? join(designDir, 'project.json')
      : join(designDir, 'canvas.json');
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      if (typeof parsed?.title === 'string' && parsed.title.trim()) return parsed.title.trim();
    }
  } catch {
    // Ignore unreadable manifest
  }
  return fallback;
}

function atomicWriteJson(filePath, data) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-hook-${process.pid}-${Date.now()}-${randomBytes(3).toString('hex')}`);
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

export function runSessionStartPayload(input, env = process.env) {
  const regPath = (() => {
    const override = env.AGY_DESIGN_REGISTRY_PATH;
    if (override === 'none' || override === 'off') return null;
    if (override && override.trim()) return resolve(override.trim());
    return join(homedir(), '.gemini', 'antigravity', 'agy-design-projects.json');
  })();
  if (!regPath) return {};

  const wsCandidate =
    (Array.isArray(input?.workspacePaths) && typeof input.workspacePaths[0] === 'string' && input.workspacePaths[0].trim())
      ? input.workspacePaths[0].trim()
      : typeof input?.cwd === 'string' && input.cwd.trim()
        ? input.cwd.trim()
        : '';
  if (!wsCandidate) return {};

  const absWs = resolve(wsCandidate);
  const hasOverride = Boolean(env.AGY_DESIGN_REGISTRY_PATH);
  if (!hasOverride && isEphemeralTemp(absWs)) return {};

  let registry = { schemaVersion: 3, antigravityProjects: [], projects: [] };
  if (existsSync(regPath)) {
    try {
      const raw = JSON.parse(readFileSync(regPath, 'utf8'));
      if (raw && typeof raw === 'object') {
        registry = {
          schemaVersion: 3,
          ...(typeof raw.activeProjectRoot === 'string' && raw.activeProjectRoot.trim()
            ? { activeProjectRoot: resolve(raw.activeProjectRoot.trim()) }
            : {}),
          ...(typeof raw.currentAntigravityWorkspace === 'string' && raw.currentAntigravityWorkspace.trim()
            ? { currentAntigravityWorkspace: resolve(raw.currentAntigravityWorkspace.trim()) }
            : {}),
          antigravityProjects: Array.isArray(raw.antigravityProjects) ? raw.antigravityProjects : [],
          projects: Array.isArray(raw.projects) ? raw.projects : [],
        };
      }
    } catch {
      // Keep default empty registry
    }
  }

  const now = new Date().toISOString();
  const projectId =
    typeof env.ANTIGRAVITY_PROJECT_ID === 'string' && env.ANTIGRAVITY_PROJECT_ID.trim()
      ? env.ANTIGRAVITY_PROJECT_ID.trim()
      : undefined;

  const existingAg = registry.antigravityProjects.find(
    (e) => e && typeof e.workspacePath === 'string' && resolve(e.workspacePath) === absWs,
  );
  const projectName =
    (existingAg && typeof existingAg.name === 'string' && existingAg.name.trim()) ||
    basename(absWs) ||
    absWs;

  const linkedRecords = registry.projects.filter((p) => {
    if (!p || p.archived || typeof p.rootPath !== 'string') return false;
    const effWs =
      typeof p.linkedWorkspacePath === 'string' && p.linkedWorkspacePath.trim()
        ? resolve(p.linkedWorkspacePath.trim())
        : p.source === 'repo'
          ? resolve(p.rootPath)
          : undefined;
    return effWs === absWs && isDesignInitialized(p.rootPath);
  });

  const linkedMap = new Map();
  for (const rec of linkedRecords) {
    const absRoot = resolve(rec.rootPath);
    linkedMap.set(absRoot, {
      rootPath: absRoot,
      title: rec.title || readTitle(absRoot, basename(absRoot)),
    });
  }
  if (isDesignInitialized(absWs)) {
    const selfRec = registry.projects.find((p) => p && typeof p.rootPath === 'string' && resolve(p.rootPath) === absWs);
    if (!selfRec?.archived && !linkedMap.has(absWs)) {
      linkedMap.set(absWs, {
        rootPath: absWs,
        title: selfRec?.title || readTitle(absWs, projectName),
      });
    }
  }

  let defaultRoot =
    existingAg && typeof existingAg.defaultDesignProjectRoot === 'string' && existingAg.defaultDesignProjectRoot.trim()
      ? resolve(existingAg.defaultDesignProjectRoot.trim())
      : undefined;
  if (defaultRoot && !linkedMap.has(defaultRoot) && !isDesignInitialized(defaultRoot)) {
    defaultRoot = undefined;
  }
  if (!defaultRoot && linkedMap.size > 0) {
    defaultRoot = linkedMap.keys().next().value;
  }

  const nextAgEntry = {
    workspacePath: absWs,
    name: projectName,
    ...(projectId || existingAg?.projectId ? { projectId: projectId ?? existingAg?.projectId } : {}),
    ...(defaultRoot ? { defaultDesignProjectRoot: defaultRoot } : {}),
    lastSeenAt: now,
  };

  const nextAgProjects = [
    nextAgEntry,
    ...registry.antigravityProjects.filter(
      (e) => e && typeof e.workspacePath === 'string' && resolve(e.workspacePath) !== absWs,
    ),
  ].slice(0, 60);

  const nextProjects = projectId
    ? registry.projects.map((p) => {
        if (!p || typeof p.rootPath !== 'string') return p;
        const effWs =
          typeof p.linkedWorkspacePath === 'string' && p.linkedWorkspacePath.trim()
            ? resolve(p.linkedWorkspacePath.trim())
            : p.source === 'repo'
              ? resolve(p.rootPath)
              : undefined;
        if (effWs === absWs && p.linkedProjectId !== projectId) {
          return { ...p, linkedProjectId: projectId };
        }
        return p;
      })
    : registry.projects;

  const nextRegistry = {
    schemaVersion: 3,
    ...(defaultRoot
      ? { activeProjectRoot: defaultRoot }
      : registry.activeProjectRoot
        ? { activeProjectRoot: registry.activeProjectRoot }
        : {}),
    currentAntigravityWorkspace: absWs,
    antigravityProjects: nextAgProjects,
    projects: nextProjects.slice(0, 60),
  };

  try {
    atomicWriteJson(regPath, nextRegistry);
  } catch {
    return {};
  }

  if (!defaultRoot || linkedMap.size === 0) {
    return {};
  }

  const defaultInfo = linkedMap.get(defaultRoot) ?? {
    rootPath: defaultRoot,
    title: readTitle(defaultRoot, basename(defaultRoot)),
  };
  const others = [...linkedMap.values()].filter((p) => p.rootPath !== defaultRoot);
  const othersText =
    others.length > 0
      ? ` Other linked boards: ${others.map((p) => `"${p.title}" (${p.rootPath})`).join(', ')}.`
      : '';

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage:
            `AGY Design project linked to "${projectName}": default "${defaultInfo.title}" (workspaceRoot: ${defaultInfo.rootPath}).${othersText} Pass workspaceRoot when calling design_* tools for this project.`,
        },
      },
    ],
  };
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);

if (isMain) {
  (async () => {
    try {
      const raw = await readStdin();
      const input = raw ? JSON.parse(raw) : {};
      const out = runSessionStartPayload(input, process.env);
      process.stdout.write(`${JSON.stringify(out)}\n`);
    } catch {
      process.stdout.write('{}\n');
    }
  })();
}
