import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import {
  applyOps,
  bulkUpdateBoards,
  createDesignProject,
  ensureDesignWorkspace,
  listAllDrafts,
  listProjects,
  manageDesignProject,
  migrateTopologyToV2,
  readBoardBundle,
  readComments,
  readManifest,
  readActiveProjectRoot,
  recordRecentProject,
  setActiveProject,
  setBoardStatus,
  upsertBoard,
} from '../src/storage/workspace.ts';
import { upsertComponent } from '../src/compiler/parts.ts';
import { getHubBoardPreviews } from '../src/compiler/hub-previews.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tempDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function withIsolatedRegistryEnv<T>(
  fn: (ctx: {
    registryPath: string;
    projectsDir: string;
    scratchDir: string;
  }) => Promise<T> | T,
): Promise<T> {
  const root = makeTmp('ag-hub-env-');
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

describe('Projects Hub & Cross-Project Drafts Backend', () => {
  it('supports v1 registry compatibility, auto-discovers repo/standalone/scratch, and enriches previewBoards', async () => {
    await withIsolatedRegistryEnv(async ({ registryPath, projectsDir, scratchDir }) => {
      // Create a git-repo project registered via legacy v1 registry format
      const repoRoot = makeTmp('ag-hub-repo-');
      mkdirSync(join(repoRoot, '.git'), { recursive: true });
      ensureDesignWorkspace(repoRoot, { title: 'Checkout Web App' });
      upsertBoard(repoRoot, {
        id: '01-cart',
        label: 'Cart',
        platform: 'web',
        dominantBg: '#FAF9F5',
        html: '<main data-ue-id="cart">Cart</main>',
      });
      upsertBoard(repoRoot, {
        id: '02-payment',
        label: 'Payment',
        platform: 'web',
        dominantBg: '#141413',
        html: '<main data-ue-id="pay">Payment</main>',
      });
      upsertBoard(repoRoot, {
        id: '03-receipt',
        label: 'Receipt',
        platform: 'web',
        html: '<main data-ue-id="rcpt">Receipt</main>',
      });
      await setBoardStatus(repoRoot, '02-payment', 'in-review');
      await setBoardStatus(repoRoot, '03-receipt', 'approved');

      // Write legacy v1 registry JSON manually (no activeProjectRoot, no source/archived)
      writeFileSync(
        registryPath,
        JSON.stringify({
          schemaVersion: 1,
          projects: [{ rootPath: repoRoot, updatedAt: '2026-01-01T00:00:00.000Z' }],
        }),
        'utf8',
      );

      // Auto-discovered standalone project in design-projects/
      const standaloneRoot = join(projectsDir, 'mobile-wallet');
      ensureDesignWorkspace(standaloneRoot, { title: 'Mobile Wallet' });
      upsertBoard(standaloneRoot, {
        id: 'home',
        label: 'Wallet Home',
        platform: 'ios',
        html: '<main data-ue-id="w">Wallet</main>',
      });

      // Auto-discovered legacy scratch project in scratch/
      const scratchRoot = join(scratchDir, 'notes-exploration');
      ensureDesignWorkspace(scratchRoot, { title: 'Notes Exploration' });
      upsertBoard(scratchRoot, {
        id: 'editor',
        label: 'Editor',
        platform: 'web',
        html: '<main data-ue-id="e">Editor</main>',
      });

      const neutralWs = makeTmp('ag-hub-neutral-');
      const listed = await listProjects(neutralWs);
      assert.equal(listed.projects.length, 3);

      const repoProj = listed.projects.find((p) => p.rootPath === resolve(repoRoot));
      assert.ok(repoProj, 'Expected repo project');
      assert.equal(repoProj.source, 'repo');
      assert.equal(repoProj.archived, false);
      assert.equal(repoProj.boardCount, 3);
      assert.equal(repoProj.draftCount, 1);
      assert.equal(repoProj.inReviewCount, 1);
      assert.equal(repoProj.approvedCount, 1);
      const previews = repoProj.previewBoards as Array<Record<string, unknown>>;
      assert.equal(previews.length, 2, 'previewBoards must be capped at 2');
      assert.equal(previews[0]?.id, '01-cart');
      assert.equal(previews[0]?.dominantBg, '#FAF9F5');
      assert.equal(previews[1]?.status, 'in-review');

      const standaloneProj = listed.projects.find((p) => p.rootPath === resolve(standaloneRoot));
      assert.equal(standaloneProj?.source, 'standalone');

      const scratchProj = listed.projects.find((p) => p.rootPath === resolve(scratchRoot));
      assert.equal(scratchProj?.source, 'standalone');
    });
  });

  it('creates standalone & repo projects, deduplicates slugs, and binds activeProjectRoot', async () => {
    await withIsolatedRegistryEnv(async ({ projectsDir }) => {
      const created1 = createDesignProject({
        name: 'Billing Console',
        storage: 'standalone',
        platform: 'web',
      });
      assert.equal(created1.ok, true);
      assert.equal(created1.workspaceRoot, resolve(join(projectsDir, 'billing-console')));
      assert.equal(created1.activeProjectRoot, created1.workspaceRoot);
      assert.equal(created1.project.source, 'standalone');
      assert.equal(created1.manifest.title, 'Billing Console');
      assert.deepEqual(created1.manifest.activePacks, ['web@wcag2.2']);
      assert.equal(readActiveProjectRoot(), created1.workspaceRoot);

      // Duplicate name allocates -2 slug
      const created2 = createDesignProject({
        name: 'Billing Console',
        storage: 'standalone',
        platform: 'ios',
      });
      assert.equal(created2.workspaceRoot, resolve(join(projectsDir, 'billing-console-2')));
      assert.equal(readActiveProjectRoot(), created2.workspaceRoot);

      // Create repo-linked project
      const repoDir = makeTmp('ag-hub-git-repo-');
      mkdirSync(join(repoDir, '.git'), { recursive: true });
      const createdRepo = createDesignProject({
        name: 'Core Platform',
        storage: 'repo',
        workspaceRoot: repoDir,
      });
      assert.equal(createdRepo.workspaceRoot, resolve(repoDir));
      assert.equal(createdRepo.project.source, 'repo');
      assert.equal(readActiveProjectRoot(), resolve(repoDir));

      // Switch active project back to created1
      const switched = setActiveProject(created1.workspaceRoot);
      assert.equal(switched.ok, true);
      assert.equal(switched.activeProjectRoot, created1.workspaceRoot);
      assert.equal(readActiveProjectRoot(), created1.workspaceRoot);

      const listed = await listProjects(repoDir);
      assert.equal(listed.activeProjectRoot, created1.workspaceRoot);
    });
  });

  it('manages projects: rename (v1 & v2), archive/unarchive, and safe delete (never deletes git repos)', async () => {
    await withIsolatedRegistryEnv(async ({ scratchDir }) => {
      const p1 = createDesignProject({ name: 'Alpha Studio', storage: 'standalone' });
      const p2 = createDesignProject({ name: 'Beta v2 App', storage: 'standalone' });
      await migrateTopologyToV2(p2.workspaceRoot);

      const scratchProj = join(scratchDir, 'temp-sketch');
      ensureDesignWorkspace(scratchProj, { title: 'Temp Sketch' });
      recordRecentProject(scratchProj);

      const repoDir = makeTmp('ag-hub-safe-repo-');
      mkdirSync(join(repoDir, '.git'), { recursive: true });
      writeFileSync(join(repoDir, 'README.md'), '# Important Repo\n', 'utf8');
      createDesignProject({ name: 'Protected Repo', storage: 'repo', workspaceRoot: repoDir });

      // Rename v1 & v2 projects
      manageDesignProject({ workspaceRoot: p1.workspaceRoot, action: 'rename', title: 'Alpha Studio Pro' });
      assert.equal(readManifest(p1.workspaceRoot).title, 'Alpha Studio Pro');

      manageDesignProject({ workspaceRoot: p2.workspaceRoot, action: 'rename', title: 'Beta v2 Renamed' });
      assert.equal(readManifest(p2.workspaceRoot).title, 'Beta v2 Renamed');
      const projV2Json = JSON.parse(readFileSync(join(p2.workspaceRoot, '.design', 'project.json'), 'utf8'));
      assert.equal(projV2Json.title, 'Beta v2 Renamed');

      // Archive active project (repoDir) -> hidden from default listProjects and activeProjectRoot shifts
      const archRes = manageDesignProject({ workspaceRoot: repoDir, action: 'archive' });
      assert.equal(archRes.ok, true);
      assert.notEqual(archRes.activeProjectRoot, resolve(repoDir));

      const defaultList = await listProjects(p1.workspaceRoot);
      assert.equal(
        defaultList.projects.some((p) => p.rootPath === resolve(repoDir)),
        false,
        'Archived project must be excluded by default',
      );
      const withArchived = await listProjects(p1.workspaceRoot, { includeArchived: true });
      const archivedEntry = withArchived.projects.find((p) => p.rootPath === resolve(repoDir));
      assert.equal(archivedEntry?.archived, true);

      // Unarchive brings it back
      manageDesignProject({ workspaceRoot: repoDir, action: 'unarchive' });
      const afterUnarchive = await listProjects(p1.workspaceRoot);
      assert.equal(
        afterUnarchive.projects.some((p) => p.rootPath === resolve(repoDir)),
        true,
      );

      // Delete standalone project -> removed from registry AND deleted on disk
      const delStandalone = manageDesignProject({ workspaceRoot: p1.workspaceRoot, action: 'delete' });
      assert.equal(delStandalone.deletedFromDisk, true);
      assert.equal(existsSync(p1.workspaceRoot), false);

      // Delete scratch project -> removed from registry AND deleted on disk
      const delScratch = manageDesignProject({ workspaceRoot: scratchProj, action: 'delete' });
      assert.equal(delScratch.deletedFromDisk, true);
      assert.equal(existsSync(scratchProj), false);

      // Delete git repo project -> removed from registry ONLY, NEVER deleted from disk!
      const delRepo = manageDesignProject({ workspaceRoot: repoDir, action: 'delete' });
      assert.equal(delRepo.deletedFromDisk, false);
      assert.equal(existsSync(repoDir), true);
      assert.equal(existsSync(join(repoDir, 'README.md')), true);
      assert.equal(existsSync(join(repoDir, '.design', 'canvas.json')), true);
    });
  });

  it('aggregates cross-project drafts sorted by mtime desc with commentCount, statusCounts, and filters', async () => {
    await withIsolatedRegistryEnv(async () => {
      const pA = createDesignProject({ name: 'Analytics Hub', storage: 'standalone', platform: 'web' });
      const pB = createDesignProject({ name: 'Companion iOS', storage: 'standalone', platform: 'ios' });
      const pArchived = createDesignProject({ name: 'Archived Old', storage: 'standalone', platform: 'web' });

      upsertBoard(pA.workspaceRoot, {
        id: 'dashboard',
        label: 'Revenue Dashboard',
        platform: 'web',
        html: '<main data-ue-id="dash">Dashboard</main>',
      });
      upsertBoard(pA.workspaceRoot, {
        id: 'settings',
        label: 'Workspace Settings',
        platform: 'web',
        html: '<main data-ue-id="set">Settings</main>',
      });
      await setBoardStatus(pA.workspaceRoot, 'settings', 'in-review');

      // Add 1 open comment and 1 resolved comment on dashboard
      applyOps(pA.workspaceRoot, [
        {
          type: 'comment.upsert',
          thread: {
            id: 'c-open',
            anchor: {
              boardId: 'dashboard',
              screenLabel: 'Revenue Dashboard',
              ueId: 'dash',
              astPath: 'main[0]',
              fingerprint: { tag: 'main', relRect: [0, 0, 1, 1] },
            },
            relX: 0.5,
            relY: 0.5,
            text: 'Check KPI alignment',
            resolved: false,
            createdAt: '2026-06-01T00:00:00Z',
            updatedAt: '2026-06-01T00:00:00Z',
            replies: [],
          },
        },
        {
          type: 'comment.upsert',
          thread: {
            id: 'c-closed',
            anchor: {
              boardId: 'dashboard',
              screenLabel: 'Revenue Dashboard',
              ueId: 'dash',
              astPath: 'main[0]',
              fingerprint: { tag: 'main', relRect: [0, 0, 1, 1] },
            },
            relX: 0.4,
            relY: 0.4,
            text: 'Resolved note',
            resolved: true,
            createdAt: '2026-06-01T00:00:00Z',
            updatedAt: '2026-06-01T00:00:00Z',
            replies: [],
          },
        },
      ]);

      upsertBoard(pB.workspaceRoot, {
        id: 'home-ios',
        label: 'Mobile Feed',
        platform: 'ios',
        html: '<main data-ue-id="feed">Feed</main>',
      });
      await setBoardStatus(pB.workspaceRoot, 'home-ios', 'approved');

      upsertBoard(pArchived.workspaceRoot, {
        id: 'old-board',
        label: 'Old Screen',
        platform: 'web',
        html: '<main data-ue-id="old">Old</main>',
      });
      manageDesignProject({ workspaceRoot: pArchived.workspaceRoot, action: 'archive' });

      // Stamp explicit mtimes so ordering is deterministic: home-ios > settings > dashboard
      const t1 = new Date('2026-05-01T10:00:00Z');
      const t2 = new Date('2026-05-02T10:00:00Z');
      const t3 = new Date('2026-05-03T10:00:00Z');
      utimesSync(join(pA.workspaceRoot, '.design', 'boards', 'dashboard.html'), t1, t1);
      utimesSync(join(pA.workspaceRoot, '.design', 'canvas.json'), t1, t1);
      utimesSync(join(pA.workspaceRoot, '.design', 'boards', 'settings.html'), t2, t2);
      utimesSync(join(pB.workspaceRoot, '.design', 'boards', 'home-ios.html'), t3, t3);
      utimesSync(join(pB.workspaceRoot, '.design', 'canvas.json'), t3, t3);

      const all = await listAllDrafts(pA.workspaceRoot);
      assert.equal(all.totalCount, 3, 'Archived project boards must be excluded');
      assert.deepEqual(all.statusCounts, {
        all: 3,
        draft: 1,
        'in-review': 1,
        approved: 1,
        implemented: 0,
        archived: 0,
      });
      assert.deepEqual(
        all.drafts.map((d) => d.boardId),
        ['home-ios', 'settings', 'dashboard'],
      );
      const dashItem = all.drafts.find((d) => d.boardId === 'dashboard');
      assert.equal(dashItem?.commentCount, 1);
      assert.equal(dashItem?.projectTitle, 'Analytics Hub');

      // Filters
      const onlyIos = await listAllDrafts(pA.workspaceRoot, { platform: 'ios' });
      assert.equal(onlyIos.totalCount, 1);
      assert.equal(onlyIos.drafts[0]?.boardId, 'home-ios');

      const onlyReview = await listAllDrafts(pA.workspaceRoot, { status: 'in-review' });
      assert.equal(onlyReview.totalCount, 1);
      assert.equal(onlyReview.drafts[0]?.boardId, 'settings');
      assert.equal(onlyReview.statusCounts.all, 3);

      const queryMatch = await listAllDrafts(pA.workspaceRoot, { query: 'revenue' });
      assert.equal(queryMatch.totalCount, 1);
      assert.equal(queryMatch.drafts[0]?.boardId, 'dashboard');
    });
  });

  it('performs bulkUpdateBoards: approve, archive, move (html+css+logic+meta+comments+parts), and delete', async () => {
    await withIsolatedRegistryEnv(async () => {
      const src = createDesignProject({ name: 'Source Suite', storage: 'standalone', platform: 'web' });
      const dst = createDesignProject({ name: 'Target Suite', storage: 'standalone', platform: 'web' });
      await migrateTopologyToV2(src.workspaceRoot);
      await migrateTopologyToV2(dst.workspaceRoot);

      upsertComponent(src.workspaceRoot, {
        name: 'top-bar',
        html: '<header data-ue-id="tb">Bar</header>',
        css: '.tb { display: flex; }',
      });

      upsertBoard(src.workspaceRoot, {
        id: 'b-approve',
        label: 'Approve Me',
        platform: 'web',
        html: '<main data-ue-id="a">Approve</main>',
      });
      upsertBoard(src.workspaceRoot, {
        id: 'b-archive',
        label: 'Archive Me',
        platform: 'web',
        html: '<main data-ue-id="ar">Archive</main>',
      });
      upsertBoard(src.workspaceRoot, {
        id: 'b-move',
        label: 'Move Me',
        platform: 'web',
        html: '<main data-ue-id="mv"><ag-part src="top-bar"></ag-part><button data-action="go">Go</button></main>',
        css: '.mv { padding: 16px; }',
        logicJs: 'export function init(root, onAction) { onAction("go", () => {}); }',
      });
      upsertBoard(src.workspaceRoot, {
        id: 'b-delete',
        label: 'Delete Me',
        platform: 'web',
        html: '<main data-ue-id="del">Delete</main>',
      });

      applyOps(src.workspaceRoot, [
        {
          type: 'comment.upsert',
          thread: {
            id: 'c-move',
            anchor: {
              boardId: 'b-move',
              screenLabel: 'Move Me',
              ueId: 'mv',
              astPath: 'main[0]',
              fingerprint: { tag: 'main', relRect: [0, 0, 1, 1] },
            },
            relX: 0.5,
            relY: 0.5,
            text: 'Carry comment on move',
            resolved: false,
            createdAt: '2026-06-02T00:00:00Z',
            updatedAt: '2026-06-02T00:00:00Z',
            replies: [],
          },
        },
      ]);

      // 1. Bulk approve
      const approveRes = await bulkUpdateBoards({
        action: 'approve',
        items: [{ projectRoot: src.workspaceRoot, boardId: 'b-approve' }],
      });
      assert.equal(approveRes.ok, true);
      assert.equal(approveRes.updatedCount, 1);
      assert.equal(readManifest(src.workspaceRoot).boards['b-approve']?.status, 'approved');

      // 2. Bulk archive
      const archiveRes = await bulkUpdateBoards({
        action: 'archive',
        items: [{ projectRoot: src.workspaceRoot, boardId: 'b-archive' }],
      });
      assert.equal(archiveRes.ok, true);
      assert.equal(readManifest(src.workspaceRoot).boards['b-archive']?.status, 'archived');

      // 3. Bulk move (copies html, css, logic, meta, component, comments and removes from source)
      const moveRes = await bulkUpdateBoards({
        action: 'move',
        items: [{ projectRoot: src.workspaceRoot, boardId: 'b-move' }],
        targetProjectRoot: dst.workspaceRoot,
      });
      assert.equal(moveRes.ok, true);
      assert.equal(moveRes.updatedCount, 1);
      assert.equal(readManifest(src.workspaceRoot).boards['b-move'], undefined);
      assert.equal(existsSync(join(src.workspaceRoot, '.design', 'boards', 'b-move.html')), false);
      assert.equal(existsSync(join(src.workspaceRoot, '.design', 'boards', 'b-move.css')), false);
      assert.equal(existsSync(join(src.workspaceRoot, '.design', 'logic', 'b-move.js')), false);

      const movedBundle = readBoardBundle(dst.workspaceRoot, 'b-move');
      assert.equal(movedBundle.board.label, 'Move Me');
      assert.match(movedBundle.css, /\.mv\s*\{/);
      assert.match(movedBundle.logicJs, /onAction/);
      assert.equal(existsSync(join(dst.workspaceRoot, '.design', 'components', 'top-bar.html')), true);
      assert.equal(readComments(dst.workspaceRoot).threads['c-move']?.text, 'Carry comment on move');

      // 4. Bulk delete (deletes draft, reports error on frozen approved board without aborting)
      const delRes = await bulkUpdateBoards({
        action: 'delete',
        items: [
          { projectRoot: src.workspaceRoot, boardId: 'b-delete' },
          { projectRoot: src.workspaceRoot, boardId: 'b-approve' },
        ],
      });
      assert.equal(delRes.ok, false);
      assert.equal(delRes.updatedCount, 1);
      assert.equal(delRes.errors.length, 1);
      assert.equal(delRes.errors[0]?.boardId, 'b-approve');
      assert.equal(readManifest(src.workspaceRoot).boards['b-delete'], undefined);
      assert.ok(readManifest(src.workspaceRoot).boards['b-approve']);
    });
  });

  it('wires MCP tools and active project resolution without breaking bound repos or temp isolation', async () => {
    await withIsolatedRegistryEnv(async () => {
      const neutralWs = makeTmp('ag-hub-mcp-neutral-');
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
        })) as { result: { isError?: boolean; structuredContent?: Record<string, unknown> } };
        assert.notEqual(reply.result.isError, true, `Tool ${name} failed: ${JSON.stringify(reply.result)}`);
        return reply.result.structuredContent ?? {};
      };

      // Verify tool visibility metadata
      const tools = server.listTools();
      const createTool = tools.find((t) => t.name === 'design_create_project');
      assert.deepEqual((createTool?._meta as { ui?: { visibility?: string[] } })?.ui?.visibility, ['model', 'app']);
      for (const appToolName of [
        'design_app_set_active_project',
        'design_app_manage_project',
        'design_app_list_projects',
        'design_app_list_all_drafts',
        'design_app_bulk_update_boards',
        'design_app_get_hub_previews',
      ]) {
        const def = tools.find((t) => t.name === appToolName);
        assert.ok(def, `Missing tool ${appToolName}`);
        assert.deepEqual((def?._meta as { ui?: { visibility?: string[] } })?.ui?.visibility, ['app']);
      }

      // 1. Create two projects via MCP
      const c1 = await callTool('design_create_project', { name: 'Studio Alpha', platform: 'web' });
      const c2 = await callTool('design_create_project', { name: 'Studio Beta', platform: 'ios' });
      const alphaRoot = String(c1.workspaceRoot);
      const betaRoot = String(c2.workspaceRoot);

      // 2. Switch active project to Alpha
      const setRes = await callTool('design_app_set_active_project', { workspaceRoot: alphaRoot });
      assert.equal(setRes.activeProjectRoot, alphaRoot);

      // 3. design_open_canvas({}) resolves to activeProjectRoot (Alpha) and exposes activeProjectRoot
      const opened = await callTool('design_open_canvas', {});
      assert.equal(opened.workspaceRoot, alphaRoot);
      assert.equal(opened.activeProjectRoot, alphaRoot);

      // 4. Model tool on unbound neutral defaultWorkspaceRoot resolves to activeProjectRoot (Alpha)
      await callTool('design_upsert_board', {
        id: 'alpha-home',
        label: 'Alpha Home',
        platform: 'web',
        html: '<main data-ue-id="ah">Alpha</main>',
      });
      assert.ok(readManifest(alphaRoot).boards['alpha-home'], 'Expected board created in active project Alpha');
      assert.equal(existsSync(join(neutralWs, '.design')), false, 'Neutral workspace must stay clean');

      // 5. List projects & list all drafts via MCP
      const projList = await callTool('design_app_list_projects', {});
      assert.equal(projList.activeProjectRoot, alphaRoot);
      assert.equal((projList.projects as unknown[]).length, 2);

      const draftsRes = await callTool('design_app_list_all_drafts', {});
      assert.equal(draftsRes.totalCount, 1);

      // 6. Bulk approve via MCP
      const bulkRes = await callTool('design_app_bulk_update_boards', {
        action: 'approve',
        items: [{ projectRoot: alphaRoot, boardId: 'alpha-home' }],
      });
      assert.equal(bulkRes.ok, true);
      assert.equal(bulkRes.updatedCount, 1);

      // 7. Manage project (rename Beta) via MCP
      const manageRes = await callTool('design_app_manage_project', {
        workspaceRoot: betaRoot,
        action: 'rename',
        title: 'Studio Beta Prime',
      });
      assert.equal(manageRes.ok, true);
      assert.equal(readManifest(betaRoot).title, 'Studio Beta Prime');

      // 8. Bound git repo server must NOT redirect model tools to activeProjectRoot
      const boundRepo = makeTmp('ag-hub-bound-repo-');
      mkdirSync(join(boundRepo, '.git'), { recursive: true });
      const repoServer = createDesignMcpServer({
        pluginRoot: PLUGIN_ROOT,
        defaultWorkspaceRoot: boundRepo,
      });
      const repoUpsert = (await repoServer.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'design_upsert_board',
          arguments: {
            id: 'repo-screen',
            label: 'Repo Screen',
            platform: 'web',
            html: '<main data-ue-id="rs">Repo</main>',
          },
        },
      })) as { result: { isError?: boolean } };
      assert.notEqual(repoUpsert.result.isError, true);
      assert.ok(readManifest(boundRepo).boards['repo-screen'], 'Bound git repo must keep its own .design/');
      assert.equal(readManifest(alphaRoot).boards['repo-screen'], undefined);
    });
  });

  it('serves real UI hub previews (fresh snapshot -> fresh eval shot -> compiled DOM + style dedup + byte budget)', async () => {
    await withIsolatedRegistryEnv(async () => {
      const p1 = createDesignProject({ name: 'Storefront UI', storage: 'standalone', platform: 'web' });
      const p2 = createDesignProject({ name: 'Mobile App', storage: 'standalone', platform: 'ios' });

      upsertBoard(p1.workspaceRoot, {
        id: 'hero-dom',
        label: 'Hero Landing',
        platform: 'web',
        dominantBg: '#FAF9F5',
        html: '<main data-ue-id="hero"><h1>Real Hero UI</h1><button>Launch</button></main>',
        css: 'main { background: #FAF9F5; padding: 24px; }',
      });
      upsertBoard(p1.workspaceRoot, {
        id: 'snap-board',
        label: 'Snap Screen',
        platform: 'web',
        dominantBg: '#111114',
        html: '<main data-ue-id="snap"><h1>Snapshot Screen</h1></main>',
      });
      upsertBoard(p2.workspaceRoot, {
        id: 'eval-board',
        label: 'Eval iOS Screen',
        platform: 'ios',
        dominantBg: '#FFFFFF',
        html: '<ag-ios-frame theme="light"><section data-ue-id="ios-home">Real iOS</section></ag-ios-frame>',
      });

      const manifest1 = readManifest(p1.workspaceRoot);
      const snapHash = manifest1.boards['snap-board']!.contentHash;
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      );
      writeFileSync(join(p1.workspaceRoot, '.design', 'snapshots', 'snap-board.png'), tinyPng);
      writeFileSync(join(p1.workspaceRoot, '.design', 'snapshots', 'snap-board.hash'), `${snapHash}\n`, 'utf8');

      // Fresh eval shot for p2/eval-board
      const evalShotsDir = join(p2.workspaceRoot, '.design', '.eval', 'latest', 'shots');
      mkdirSync(evalShotsDir, { recursive: true });
      const futureTime = new Date(Date.now() + 5000);
      const evalShotPath = join(evalShotsDir, 'eval-board.png');
      writeFileSync(evalShotPath, tinyPng);
      utimesSync(evalShotPath, futureTime, futureTime);

      // Verify contentHash is surfaced in listProjects & listAllDrafts
      const listed = await listProjects(p1.workspaceRoot);
      const p1Summary = listed.projects.find((p) => p.rootPath === p1.workspaceRoot);
      const previewBoards = (p1Summary?.previewBoards ?? []) as Array<Record<string, unknown>>;
      assert.ok(previewBoards.every((b) => typeof b.contentHash === 'string' && b.contentHash.length > 0));

      const drafts = await listAllDrafts(p1.workspaceRoot);
      assert.ok(drafts.drafts.every((d) => typeof d.contentHash === 'string' && d.contentHash.length > 0));

      // Fetch all 3 in one batch
      const batch1 = getHubBoardPreviews(PLUGIN_ROOT, [
        { projectRoot: p1.workspaceRoot, boardId: 'hero-dom' },
        { projectRoot: p1.workspaceRoot, boardId: 'snap-board' },
        { projectRoot: p2.workspaceRoot, boardId: 'eval-board' },
      ]);
      assert.equal(batch1.truncated, false);
      assert.equal(batch1.previews.length, 3);

      const heroEntry = batch1.previews.find((p) => p.boardId === 'hero-dom');
      assert.equal(heroEntry?.kind, 'dom');
      assert.match(heroEntry?.html ?? '', /Real Hero UI/);
      assert.match(heroEntry?.css ?? '', /#FAF9F5/i);
      assert.ok(heroEntry?.styleKey && batch1.projectStyles[heroEntry.styleKey], 'Expected shared project style bundle');

      const snapEntry = batch1.previews.find((p) => p.boardId === 'snap-board');
      assert.equal(snapEntry?.kind, 'image');
      assert.equal(snapEntry?.source, 'snapshot');
      assert.match(snapEntry?.dataUri ?? '', /^data:image\/png;base64,/);

      const evalEntry = batch1.previews.find((p) => p.boardId === 'eval-board');
      assert.equal(evalEntry?.kind, 'image');
      assert.equal(evalEntry?.source, 'eval-shot');

      // Style deduplication when client passes knownStyleKeys
      const batchDedup = getHubBoardPreviews(
        PLUGIN_ROOT,
        [{ projectRoot: p1.workspaceRoot, boardId: 'hero-dom' }],
        { knownStyleKeys: [heroEntry!.styleKey!] },
      );
      assert.equal(batchDedup.previews.length, 1);
      assert.deepEqual(Object.keys(batchDedup.projectStyles), []);

      // Stale snapshot (.hash mismatch) falls back to compiled DOM real UI
      writeFileSync(join(p1.workspaceRoot, '.design', 'snapshots', 'snap-board.hash'), 'stale-hash-000\n', 'utf8');
      const staleBatch = getHubBoardPreviews(PLUGIN_ROOT, [
        { projectRoot: p1.workspaceRoot, boardId: 'snap-board' },
      ]);
      assert.equal(staleBatch.previews[0]?.kind, 'dom');
      assert.match(staleBatch.previews[0]?.html ?? '', /Snapshot Screen/);

      // Tight byte budget truncates gracefully with remainingItems
      const bigHtml = `<main data-ue-id="big">${'<p>Block content padding text</p>'.repeat(400)}</main>`;
      upsertBoard(p1.workspaceRoot, { id: 'big-1', label: 'Big 1', platform: 'web', html: bigHtml });
      upsertBoard(p1.workspaceRoot, { id: 'big-2', label: 'Big 2', platform: 'web', html: bigHtml });
      const budgeted = getHubBoardPreviews(
        PLUGIN_ROOT,
        [
          { projectRoot: p1.workspaceRoot, boardId: 'big-1' },
          { projectRoot: p1.workspaceRoot, boardId: 'big-2' },
        ],
        { maxResponseBytes: 18 * 1024 },
      );
      assert.equal(budgeted.previews.length, 1);
      assert.equal(budgeted.truncated, true);
      assert.deepEqual(budgeted.remainingItems, [{ projectRoot: p1.workspaceRoot, boardId: 'big-2' }]);

      // Verify MCP tool roundtrip
      const server = createDesignMcpServer({
        pluginRoot: PLUGIN_ROOT,
        defaultWorkspaceRoot: p1.workspaceRoot,
      });
      const rpcReply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: {
          name: 'design_app_get_hub_previews',
          arguments: {
            items: [{ projectRoot: p1.workspaceRoot, boardId: 'hero-dom' }],
          },
        },
      })) as { result: { isError?: boolean; structuredContent?: { previews?: unknown[] } } };
      assert.notEqual(rpcReply.result.isError, true);
      assert.equal(rpcReply.result.structuredContent?.previews?.length, 1);
    });
  });

  it('prioritizes product UI boards over UE Spec docs for cover previews, orders platforms product-first, and indexes all boardLabels', async () => {
    await withIsolatedRegistryEnv(async () => {
      const iosApp = createDesignProject({ name: 'Flashcard iOS', storage: 'standalone', platform: 'ios' });
      upsertBoard(iosApp.workspaceRoot, {
        id: '00-ue-spec-sheet',
        label: 'Flashcard · UE Specification',
        platform: 'doc',
        w: 1440,
        h: 1200,
        html: '<main data-ue-id="spec">Spec</main>',
      });
      upsertBoard(iosApp.workspaceRoot, {
        id: '01-home',
        label: 'Today Deck',
        platform: 'ios',
        w: 393,
        h: 852,
        html: '<main data-ue-id="home">Home</main>',
      });
      upsertBoard(iosApp.workspaceRoot, {
        id: '02-review',
        label: 'Card Review',
        platform: 'ios',
        w: 393,
        h: 852,
        html: '<main data-ue-id="rev">Review</main>',
      });
      upsertBoard(iosApp.workspaceRoot, {
        id: '03-stats',
        label: 'Streak Insights',
        platform: 'ios',
        w: 393,
        h: 852,
        html: '<main data-ue-id="stats">Stats</main>',
      });

      const docOnly = createDesignProject({ name: 'Spec Only Project', storage: 'standalone', platform: 'doc' });
      upsertBoard(docOnly.workspaceRoot, {
        id: '00-ue-spec-sheet',
        label: 'Design System Spec',
        platform: 'doc',
        w: 1440,
        h: 1200,
        html: '<main data-ue-id="spec-only">Spec Only</main>',
      });

      const listed = await listProjects(iosApp.workspaceRoot);
      const iosSummary = listed.projects.find((p) => p.rootPath === iosApp.workspaceRoot);
      assert.ok(iosSummary, 'Expected Flashcard iOS summary');

      const iosPreviews = iosSummary.previewBoards as Array<{ id: string; platform: string }>;
      assert.deepEqual(
        iosPreviews.map((b) => b.id),
        ['01-home', '02-review'],
        'Product iOS screens must take precedence over 00-ue-spec-sheet',
      );
      assert.deepEqual(
        iosSummary.platforms,
        ['ios', 'doc'],
        'Primary UI platform must appear before doc',
      );
      const labels = iosSummary.boardLabels as string[];
      assert.ok(labels.includes('Streak Insights'), 'All visible board labels must be indexed for search');

      const docSummary = listed.projects.find((p) => p.rootPath === docOnly.workspaceRoot);
      assert.ok(docSummary, 'Expected Spec Only Project summary');
      const docPreviews = docSummary.previewBoards as Array<{ id: string }>;
      assert.deepEqual(
        docPreviews.map((b) => b.id),
        ['00-ue-spec-sheet'],
        'Doc-only project must still fall back to its spec board preview',
      );
    });
  });

  it('records non-dry-run Claude Design imports in project registry and discovers > 60 standalone projects', async () => {
    await withIsolatedRegistryEnv(async ({ registryPath, projectsDir }) => {
      for (let i = 1; i <= 65; i += 1) {
        const dir = join(projectsDir, `proj-${String(i).padStart(3, '0')}`);
        ensureDesignWorkspace(dir, { title: `Standalone ${i}` });
      }
      const neutralWs = makeTmp('ag-hub-many-neutral-');
      const listedMany = await listProjects(neutralWs);
      assert.equal(listedMany.projects.length, 65, 'All 65 standalone projects must be discovered (not truncated at 60)');

      const importWs = makeTmp('ag-hub-claude-import-ws-');
      const srcHtml = join(makeTmp('ag-hub-claude-src-'), 'landing.html');
      writeFileSync(
        srcHtml,
        '<!doctype html><html><head><title>Imported Hero</title></head><body><main data-screen-label="Hero"><h1>Hello</h1></main></body></html>',
        'utf8',
      );
      const server = createDesignMcpServer({
        pluginRoot: PLUGIN_ROOT,
        defaultWorkspaceRoot: neutralWs,
      });

      const dryRes = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 101,
        method: 'tools/call',
        params: {
          name: 'design_import_claude',
          arguments: {
            workspaceRoot: importWs,
            sourcePath: srcHtml,
            dryRun: true,
          },
        },
      })) as { result: { isError?: boolean } };
      assert.notEqual(dryRes.result.isError, true);
      assert.equal(existsSync(registryPath), false, 'dryRun import must not write to project registry');

      const realRes = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 102,
        method: 'tools/call',
        params: {
          name: 'design_import_claude',
          arguments: {
            workspaceRoot: importWs,
            sourcePath: srcHtml,
          },
        },
      })) as { result: { isError?: boolean } };
      assert.notEqual(realRes.result.isError, true);

      const listedAfter = await listProjects(neutralWs);
      assert.ok(
        listedAfter.projects.some((p) => p.rootPath === resolve(importWs)),
        'Non-dry-run Claude import must register workspace for Design Studio discovery',
      );
    });
  });

  it('wires Projects Hub auto-refresh on visibility/focus/reveal, background polling, and manual refresh button', () => {
    const hubSrc = readFileSync(join(PLUGIN_ROOT, 'runtime', 'ui', 'ue', 'projects-hub-controller.ts'), 'utf8');
    const canvasSrc = readFileSync(join(PLUGIN_ROOT, 'runtime', 'ui', 'canvas.ts'), 'utf8');
    assert.match(hubSrc, /public refreshIfStale\(/);
    assert.match(hubSrc, /id="hub-btn-refresh"/);
    assert.match(hubSrc, /startHubPoller\(/);
    assert.match(hubSrc, /computeProjectsSnapshotDigest\(/);
    assert.match(canvasSrc, /window\.addEventListener\(\s*'focus'/);
    assert.match(canvasSrc, /this\.projectsHub\?\.isOpen\(\)/);
    assert.match(canvasSrc, /revealedFromHidden/);
  });

  it('preserves pages, pageId, file, and sections in design_open_canvas compact manifest (>32 KiB)', async () => {
    await withIsolatedRegistryEnv(async () => {
      const ws = makeTmp('ag-compact-pages-');
      ensureDesignWorkspace(ws, { title: 'Large Multi-Page App' });
      const manifest = readManifest(ws);
      manifest.pages = [
        { id: 'overview', name: 'Overview', order: 0 },
        { id: 'flows', name: 'Flows', order: 1 },
        { id: 'popups', name: 'Popups', order: 2 },
      ];
      manifest.sections = {
        'sec-popups': { id: 'sec-popups', title: 'Popups Section', x: 0, y: 0, w: 2000, h: 1200, pageId: 'popups' },
      };
      for (let i = 0; i < 160; i += 1) {
        const pageId = i < 20 ? 'overview' : i < 90 ? 'flows' : 'popups';
        const id = `screen-${String(i).padStart(3, '0')}`;
        manifest.boards[id] = {
          id,
          label: `Long Descriptive Screen Title Number ${i} (${pageId})`,
          platform: 'ios',
          renderMode: 'shadow-static',
          file: `boards/${id}.html`,
          pageId,
          status: i % 10 === 0 ? 'approved' : 'draft',
          ...(pageId === 'popups' ? { sectionId: 'sec-popups' } : {}),
          x: (i % 10) * 440,
          y: Math.floor(i / 10) * 920,
          w: 393,
          h: 852,
          contentHash: `hash_${i}_abcdef123456`,
          dominantBg: '#141413',
        };
      }
      writeFileSync(join(ws, '.design', 'canvas.json'), JSON.stringify(manifest, null, 2), 'utf8');

      const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: ws });
      const reply = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 201,
        method: 'tools/call',
        params: { name: 'design_open_canvas', arguments: { workspaceRoot: ws } },
      })) as {
        result: {
          isError?: boolean;
          structuredContent?: {
            truncatedManifest?: boolean;
            manifest?: {
              pages?: Array<{ id: string; name: string }>;
              sections?: Record<string, unknown>;
              boards?: Record<string, { pageId?: string; file?: string; status?: string; sectionId?: string }>;
            };
          };
        };
      };

      assert.notEqual(reply.result.isError, true);
      const sc = reply.result.structuredContent;
      assert.equal(sc?.truncatedManifest, true, '160-board manifest must exercise compact fallback path');
      assert.deepEqual(
        sc?.manifest?.pages?.map((p) => p.id),
        ['overview', 'flows', 'popups'],
        'Compact fallback must preserve all pages',
      );
      assert.ok(sc?.manifest?.sections?.['sec-popups'], 'Compact fallback must preserve sections');
      assert.equal(sc?.manifest?.boards?.['screen-000']?.pageId, 'overview');
      assert.equal(sc?.manifest?.boards?.['screen-000']?.file, 'boards/screen-000.html');
      assert.equal(sc?.manifest?.boards?.['screen-000']?.status, 'approved');
      assert.equal(sc?.manifest?.boards?.['screen-120']?.pageId, 'popups');
      assert.equal(sc?.manifest?.boards?.['screen-120']?.sectionId, 'sec-popups');
    });
  });
});
