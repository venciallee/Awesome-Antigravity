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

      // 9. Review notes queue: comment.upsert -> design_open_canvas surfaces unresolved notes -> comment.delete & design_resolve_comments clear them
      await callTool('design_app_apply_ops', {
        workspaceRoot: alphaRoot,
        ops: [
          {
            type: 'comment.upsert',
            thread: {
              id: 'cmt-q1',
              anchor: {
                boardId: 'alpha-home',
                screenLabel: 'Alpha Home',
                ueId: 'btn-primary',
                astPath: 'main[0]/button[0]',
                fingerprint: { tag: 'button', relRect: [0.1, 0.8, 0.8, 0.08] },
              },
              relX: 0.5,
              relY: 0.84,
              text: 'Use warmer amber gold for primary CTA',
              resolved: false,
              createdAt: '2026-12-28T03:00:00Z',
              updatedAt: '2026-12-28T03:00:00Z',
              replies: [],
            },
          },
          {
            type: 'comment.upsert',
            thread: {
              id: 'cmt-q2',
              anchor: {
                boardId: 'alpha-home',
                screenLabel: 'Alpha Home',
                ueId: 'hero-title',
                astPath: 'main[0]/h1[0]',
                fingerprint: { tag: 'h1', relRect: [0.1, 0.1, 0.6, 0.1] },
              },
              relX: 0.3,
              relY: 0.15,
              text: 'Increase title contrast slightly',
              resolved: false,
              createdAt: '2026-12-28T03:01:00Z',
              updatedAt: '2026-12-28T03:01:00Z',
              replies: [],
            },
          },
        ],
      });

      const openedWithNotes = await callTool('design_open_canvas', { workspaceRoot: alphaRoot });
      assert.equal(openedWithNotes.unresolvedCommentCount, 2);
      assert.equal((openedWithNotes.unresolvedComments as unknown[]).length, 2);

      await callTool('design_app_apply_ops', {
        workspaceRoot: alphaRoot,
        ops: [{ type: 'comment.delete', threadId: 'cmt-q2' }],
      });
      const openedAfterDelete = await callTool('design_open_canvas', { workspaceRoot: alphaRoot });
      assert.equal(openedAfterDelete.unresolvedCommentCount, 1);

      const resolveRes = await callTool('design_resolve_comments', {
        workspaceRoot: alphaRoot,
        resolveAll: true,
        replyText: 'Updated CTA fill to warm amber gold.',
      });
      assert.equal(resolveRes.resolvedCount, 1);
      assert.equal(resolveRes.remainingUnresolvedCount, 0);

      const openedAfterResolve = await callTool('design_open_canvas', { workspaceRoot: alphaRoot });
      assert.equal(openedAfterResolve.unresolvedCommentCount, undefined);

      // 10. Origin conversation ID memory
      const prevConv = process.env.ANTIGRAVITY_CONVERSATION_ID;
      process.env.ANTIGRAVITY_CONVERSATION_ID = 'conv-sea-breeze-123';
      try {
        await callTool('design_open_canvas', { workspaceRoot: alphaRoot });
        const listWithOrigin = await callTool('design_app_list_projects', {});
        const alphaSummary = (listWithOrigin.projects as Array<Record<string, unknown>>).find(
          (p) => p.rootPath === alphaRoot,
        );
        assert.equal(alphaSummary?.lastConversationId, 'conv-sea-breeze-123');
      } finally {
        if (prevConv === undefined) delete process.env.ANTIGRAVITY_CONVERSATION_ID;
        else process.env.ANTIGRAVITY_CONVERSATION_ID = prevConv;
      }
    });
  });
});
