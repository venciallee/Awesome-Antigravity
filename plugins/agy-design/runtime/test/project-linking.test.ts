import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import {
  createDesignProject,
  linkDesignProject,
  listAntigravityProjects,
  listProjects,
  manageDesignProject,
  registerAntigravityProject,
  resolveCodeWorkspaceRoot,
  resolveDesignProjectForWorkspace,
  resolveLinkedAntigravityProjectId,
  setProjectDefaultDesign,
  unlinkDesignProject,
} from '../src/storage/workspace.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { runSessionStartPayload } from '../../scripts/session-start-hook.mjs';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tempDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function withIsolatedRegistry<T>(
  fn: (ctx: { registryPath: string; projectsDir: string; scratchDir: string }) => Promise<T> | T,
): Promise<T> {
  const root = makeTmp('ag-proj-link-env-');
  const registryPath = join(root, 'agy-design-projects.json');
  const projectsDir = join(root, 'design-projects');
  const scratchDir = join(root, 'scratch');
  mkdirSync(projectsDir, { recursive: true });
  mkdirSync(scratchDir, { recursive: true });

  const prevReg = process.env.AGY_DESIGN_REGISTRY_PATH;
  const prevProj = process.env.AGY_DESIGN_PROJECTS_DIR;
  const prevScratch = process.env.AGY_DESIGN_SCRATCH_DIR;
  const prevWs = process.env.AGY_DESIGN_WORKSPACE;

  process.env.AGY_DESIGN_REGISTRY_PATH = registryPath;
  process.env.AGY_DESIGN_PROJECTS_DIR = projectsDir;
  process.env.AGY_DESIGN_SCRATCH_DIR = scratchDir;
  delete process.env.AGY_DESIGN_WORKSPACE;

  const restore = () => {
    if (prevReg === undefined) delete process.env.AGY_DESIGN_REGISTRY_PATH;
    else process.env.AGY_DESIGN_REGISTRY_PATH = prevReg;
    if (prevProj === undefined) delete process.env.AGY_DESIGN_PROJECTS_DIR;
    else process.env.AGY_DESIGN_PROJECTS_DIR = prevProj;
    if (prevScratch === undefined) delete process.env.AGY_DESIGN_SCRATCH_DIR;
    else process.env.AGY_DESIGN_SCRATCH_DIR = prevScratch;
    if (prevWs === undefined) delete process.env.AGY_DESIGN_WORKSPACE;
    else process.env.AGY_DESIGN_WORKSPACE = prevWs;
  };

  return Promise.resolve()
    .then(() => fn({ registryPath, projectsDir, scratchDir }))
    .finally(restore);
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Antigravity Project Linking (1:N Local Managed + SessionStart + Code-Sync)', () => {
  it('supports 1:N in-place linking, per-project default switching, unlinking, and archive fallback', async () => {
    await withIsolatedRegistry(async () => {
      const agRepo = makeTmp('ag-orbit-notes-');
      mkdirSync(join(agRepo, '.git'), { recursive: true });

      const ios = createDesignProject({
        name: 'Orbit Notes · iOS Core',
        storage: 'standalone',
        platform: 'ios',
        linkedWorkspacePath: agRepo,
        linkedProjectId: 'ag-proj-orbit-1',
        setAsDefault: true,
      });
      const harmony = createDesignProject({
        name: 'Orbit Notes · HarmonyOS UE',
        storage: 'standalone',
        platform: 'android',
      });
      const deck = createDesignProject({
        name: 'Orbit Notes · Launch Deck',
        storage: 'standalone',
        platform: 'deck',
      });

      // Zero Git pollution inside repo
      assert.equal(existsSync(join(agRepo, '.design')), false);
      assert.equal(resolveDesignProjectForWorkspace(agRepo)?.designProjectRoot, ios.workspaceRoot);

      // Link existing standalone boards in-place without changing default
      const linkedH = linkDesignProject({
        designProjectRoot: harmony.workspaceRoot,
        workspacePath: agRepo,
        setAsDefault: false,
      });
      assert.equal(linkedH.isProjectDefault, false);
      assert.equal(resolveDesignProjectForWorkspace(agRepo)?.designProjectRoot, ios.workspaceRoot);

      linkDesignProject({
        designProjectRoot: deck.workspaceRoot,
        workspacePath: agRepo,
        setAsDefault: false,
      });

      // Switch per-project default to HarmonyOS UE
      setProjectDefaultDesign({
        workspacePath: agRepo,
        designProjectRoot: harmony.workspaceRoot,
      });
      assert.equal(resolveDesignProjectForWorkspace(agRepo)?.designProjectRoot, harmony.workspaceRoot);

      const agList = listAntigravityProjects();
      const orbitEntry = agList.find((e) => e.workspacePath === resolve(agRepo));
      assert.ok(orbitEntry);
      assert.equal(orbitEntry.linkedDesignCount, 3);
      assert.equal(orbitEntry.defaultDesignProjectRoot, harmony.workspaceRoot);
      assert.equal(resolveLinkedAntigravityProjectId(harmony.workspaceRoot), 'ag-proj-orbit-1');

      // Archiving current default reassigns default to another linked project
      manageDesignProject({ workspaceRoot: harmony.workspaceRoot, action: 'archive' });
      const afterArchive = resolveDesignProjectForWorkspace(agRepo);
      assert.ok(afterArchive);
      assert.notEqual(afterArchive.designProjectRoot, harmony.workspaceRoot);

      // Unlinking removes binding while preserving standalone files on disk
      unlinkDesignProject({ designProjectRoot: deck.workspaceRoot });
      assert.equal(existsSync(join(deck.workspaceRoot, '.design')), true);
      const listed = await listProjects(ios.workspaceRoot);
      const deckSummary = listed.projects.find((p) => p.rootPath === deck.workspaceRoot);
      assert.equal(deckSummary?.linkedWorkspacePath, undefined);
      assert.ok(Array.isArray(listed.antigravityProjects));
    });
  });

  it('prompts on first /design in unlinked project without creating repo .design/, then auto-resolves once linked and decouples codeRoot', async () => {
    await withIsolatedRegistry(async () => {
      const agRepo = makeTmp('ag-code-repo-');
      mkdirSync(join(agRepo, '.git'), { recursive: true });
      mkdirSync(join(agRepo, 'src'), { recursive: true });
      writeFileSync(
        join(agRepo, 'src', 'theme.css'),
        ':root { --brand-accent: #2563EB; --brand-surface: #0F172A; }\n',
        'utf8',
      );
      writeFileSync(
        join(agRepo, 'src', 'LoginView.tsx'),
        'export function LoginView() { return <main>Sign in</main>; }\n',
        'utf8',
      );

      const neutralWs = makeTmp('ag-neutral-host-');
      const server = createDesignMcpServer({
        pluginRoot: PLUGIN_ROOT,
        defaultWorkspaceRoot: neutralWs,
      });

      const callTool = async (name: string, args: Record<string, unknown> = {}) => {
        const reply = (await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        })) as { result: { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: Record<string, unknown> } };
        assert.notEqual(reply.result.isError, true, `Tool ${name} failed: ${JSON.stringify(reply.result)}`);
        return reply.result;
      };

      // 1. First /design in an unlinked Antigravity workspace reports needsProjectLinkChoice=true and writes NO .design/ into repo
      const firstOpen = await callTool('design_open_canvas', { antigravityWorkspace: agRepo });
      const firstAg = firstOpen.structuredContent?.antigravityProject as Record<string, unknown>;
      assert.equal(firstAg?.needsProjectLinkChoice, true);
      assert.equal(firstAg?.linkedCount, 0);
      assert.equal(existsSync(join(agRepo, '.design')), false, 'Must not pollute repo with .design/ on unlinked open');

      // 2. User chooses to create a Local Managed design project linked to agRepo
      const created = await callTool('design_create_project', {
        name: 'App Redesign',
        storage: 'standalone',
        platform: 'web',
        linkedWorkspacePath: agRepo,
        setAsDefault: true,
      });
      const designRoot = String(created.structuredContent?.workspaceRoot);
      assert.notEqual(designRoot, resolve(agRepo));
      assert.equal(existsSync(join(agRepo, '.design')), false);

      // 3. Subsequent /design in agRepo auto-resolves to the linked Local Managed design project
      const secondOpen = await callTool('design_open_canvas', { antigravityWorkspace: agRepo });
      assert.equal(secondOpen.structuredContent?.workspaceRoot, designRoot);
      const secondAg = secondOpen.structuredContent?.antigravityProject as Record<string, unknown>;
      assert.equal(secondAg?.needsProjectLinkChoice, false);
      assert.equal(secondAg?.linkedCount, 1);

      // 4. Code-sync separation: upsert board, index tokens from agRepo into designRoot/.design/, then link code & check drift
      assert.equal(resolveCodeWorkspaceRoot(designRoot), resolve(agRepo));
      await callTool('design_upsert_board', {
        workspaceRoot: designRoot,
        id: 'login',
        label: 'Login',
        platform: 'web',
        html: '<main data-ue-id="login">Sign in</main>',
      });
      await callTool('design_link_code', {
        workspaceRoot: designRoot,
        boardId: 'login',
        path: 'src/LoginView.tsx',
      });
      const idx = await callTool('design_index_system', { workspaceRoot: designRoot });
      assert.ok(Number(idx.structuredContent?.tokenCount ?? 0) >= 2, 'Expected tokens scanned from linked code repo');
      assert.equal(existsSync(join(designRoot, '.design', 'tokens.json')), true);
      assert.equal(existsSync(join(agRepo, '.design')), false, 'Indexing must not create .design/ inside git repo');

      const cleanSync = await callTool('design_sync_check', { workspaceRoot: designRoot });
      assert.equal(cleanSync.structuredContent?.hasDrift, false);

      writeFileSync(
        join(agRepo, 'src', 'LoginView.tsx'),
        'export function LoginView() { return <main>Sign in v2</main>; }\n',
        'utf8',
      );
      const driftedSync = await callTool('design_sync_check', { workspaceRoot: designRoot });
      assert.equal(driftedSync.structuredContent?.hasDrift, true);
    });
  });

  it('SessionStart hook stays silent for unlinked projects and injects concise context once linked', async () => {
    await withIsolatedRegistry(async ({ registryPath }) => {
      const agRepo = makeTmp('ag-hook-repo-');
      mkdirSync(join(agRepo, '.git'), { recursive: true });

      const env = {
        ...process.env,
        AGY_DESIGN_REGISTRY_PATH: registryPath,
        ANTIGRAVITY_PROJECT_ID: 'ag-proj-hook-99',
      };

      // Unlinked workspace -> catalogs project, stays completely silent ({}), creates no .design/
      const silentOut = runSessionStartPayload({ workspacePaths: [agRepo] }, env);
      assert.deepEqual(silentOut, {});
      assert.equal(existsSync(join(agRepo, '.design')), false);
      const known = listAntigravityProjects();
      assert.equal(known.some((p) => p.workspacePath === resolve(agRepo) && p.projectId === 'ag-proj-hook-99'), true);

      // Link two standalone design projects to agRepo
      const p1 = createDesignProject({
        name: 'Primary Mobile UI',
        storage: 'standalone',
        linkedWorkspacePath: agRepo,
        setAsDefault: true,
      });
      const p2 = createDesignProject({
        name: 'Pitch Deck',
        storage: 'standalone',
        linkedWorkspacePath: agRepo,
        setAsDefault: false,
      });

      // Now SessionStart injects a single concise systemMessage naming default + sibling linked boards
      const activeOut = runSessionStartPayload({ workspacePaths: [agRepo] }, env) as {
        injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
      };
      const sysText = activeOut.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
      assert.match(sysText, /Primary Mobile UI/);
      assert.match(sysText, /Pitch Deck/);
      assert.ok(sysText.includes(p1.workspaceRoot));
      assert.ok(sysText.includes(p2.workspaceRoot));
      assert.equal(resolveLinkedAntigravityProjectId(p1.workspaceRoot), 'ag-proj-hook-99');

      // registerAntigravityProject helper agrees with hook state
      const regRes = registerAntigravityProject({ workspacePath: agRepo, setCurrent: true });
      assert.equal(regRes.defaultDesignProjectRoot, p1.workspaceRoot);
    });
  });
});
