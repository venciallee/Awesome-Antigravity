import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { temporaryProfileArgs } from '../src/export/cdp.ts';
import { createZipBuffer, parseZipBuffer } from '../src/export/zip.ts';
import {
  buildPptxFromSlides,
  buildScreenshotPptx,
  CANONICAL_SLIDE_HEIGHT_PX,
  CANONICAL_SLIDE_WIDTH_PX,
  cssAngleToOoxmlGradAngle,
  cssBorderRadiusToAdj,
  cssBoxShadowToOuterShdw,
  cssFontPxToHundredthsPt,
  EMU_PER_CSS_PX,
  extractFallbackSlideIRFromHtml,
  mapFontFamily,
  pxToEmu,
  SLIDE_HEIGHT_EMU,
  SLIDE_WIDTH_EMU,
} from '../src/export/pptx-ooxml.ts';
import { buildStandaloneOfflineHtml } from '../src/export/standalone-html.ts';
import {
  checkDeliverableStaleness,
  createDesignRelease,
  exportDesign,
  importReviewFeedback,
  readSyncMap,
  render3dScene,
  scanDesignPrivacy,
  writeSyncMap,
} from '../src/export/index.ts';
import { applyOps, ensureDesignWorkspace, migrateTopologyToV2, upsertBoard } from '../src/storage/workspace.ts';

test('temporary Chrome profiles use the mock keychain only on macOS', () => {
  const profile = '--user-data-dir=temporary profile';
  assert.deepEqual(temporaryProfileArgs('temporary profile', 'darwin'), [profile, '--use-mock-keychain']);
  for (const platform of ['linux', 'win32'] as const) {
    assert.deepEqual(temporaryProfileArgs('temporary profile', platform), [profile]);
  }
});

function makeTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agy-export-test-'));
  mkdirSync(join(dir, '.design', 'boards'), { recursive: true });
  mkdirSync(join(dir, '.design', 'assets', '3d'), { recursive: true });

  const pngBuf = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  writeFileSync(join(dir, '.design', 'assets', 'logo.png'), pngBuf);
  writeFileSync(join(dir, '.design', 'assets', 'extra.css'), '.chip { color: #D97757; }\n', 'utf8');

  const glbFixture = Buffer.from('glTF\x02\x00\x00\x00\x0c\x00\x00\x00', 'binary');
  writeFileSync(join(dir, '.design', 'assets', '3d', 'hero-cube.glb'), glbFixture);

  writeFileSync(
    join(dir, '.design', 'tokens.json'),
    JSON.stringify(
      {
        color: {
          surface: { $type: 'color', $value: '#FAF9F5' },
          ink: { $type: 'color', $value: '#141413' },
          accent: { $type: 'color', $value: '#D97757' },
        },
        space: {
          md: { $type: 'dimension', $value: '16px' },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  writeFileSync(
    join(dir, '.design', 'tokens.css'),
    ':root {\n  --color-surface: #FAF9F5;\n  --color-ink: #141413;\n  --color-accent: #D97757;\n  --space-md: 16px;\n}\n',
    'utf8',
  );

  writeFileSync(
    join(dir, '.design', 'canvas.json'),
    JSON.stringify(
      {
        project: { name: 'Acme Launch Deck' },
        boards: {
          'slide-1': {
            id: 'slide-1',
            label: 'Opening Slide',
            file: 'boards/slide-1.html',
            platform: 'deck',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 1280,
            h: 720,
          },
          'cart-home': {
            id: 'cart-home',
            label: 'Cart Overview',
            file: 'boards/cart-home.html',
            platform: 'ios',
            renderMode: 'shadow-static',
            x: 1360,
            y: 0,
            w: 393,
            h: 852,
            viewport: { width: 393, height: 852, safeAreaTop: 59, safeAreaBottom: 34 },
          },
        },
        edges: {
          'flow-1': {
            id: 'flow-1',
            sourceBoardId: 'slide-1',
            sourceUeId: 'ue-cta-next',
            trigger: 'tap',
            branches: [{ id: 'b1', label: 'Next', targetBoardId: 'cart-home', transition: 'push' }],
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  writeFileSync(
    join(dir, '.design', 'boards', 'slide-1.html'),
    `<!DOCTYPE html>
<html>
<head>
  <link rel="stylesheet" href="https://cdn.example.com/blocked.css"/>
  <link rel="stylesheet" href=".design/assets/extra.css"/>
  <script src="https://cdn.example.com/blocked.js"></script>
</head>
<body style="background:#FAF9F5;">
  <h1 data-ue-id="ue-hero-title" style="color:var(--color-ink);">Acme Platform Architecture</h1>
  <p data-ue-id="ue-hero-sub" style="color:var(--color-ink);">Deterministic offline export pipeline.</p>
  <img src=".design/assets/logo.png" alt="Logo 1"/>
  <img src=".design/assets/logo.png" alt="Logo 2"/>
  <svg data-ue-id="ue-hero-icon" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="var(--color-accent)"/></svg>
  <button data-ue-id="ue-cta-next" style="background:var(--color-accent);color:#FAF9F5;">Continue</button>
</body>
</html>`,
    'utf8',
  );

  writeFileSync(
    join(dir, '.design', 'boards', 'cart-home.html'),
    `<!DOCTYPE html>
<html>
<body style="background:#FAF9F5;">
  <h1 data-ue-id="ue-cart-title">Your Bag</h1>
  <button data-ue-id="ue-btn-checkout" style="background:#D97757;color:#FAF9F5;">Pay Now</button>
</body>
</html>`,
    'utf8',
  );

  return dir;
}

test('zero-dep ZIP writer creates deterministic valid archives with CRC-32 verification', () => {
  const entries = [
    { name: 'hello.txt', data: 'AGY Design Export!' },
    { name: 'nested/utf8-文档.json', data: JSON.stringify({ ok: true }) },
    { name: 'media/pixel.png', data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), compress: false },
  ];

  const zip1 = createZipBuffer(entries);
  const zip2 = createZipBuffer(entries);
  assert.equal(Buffer.compare(zip1, zip2), 0, 'ZIP output must be byte-for-byte deterministic');

  const parsed = parseZipBuffer(zip1);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0]?.name, 'hello.txt');
  assert.equal(parsed[0]?.data.toString('utf8'), 'AGY Design Export!');
  assert.equal(parsed[1]?.name, 'nested/utf8-文档.json');
  assert.equal(parsed[2]?.compressionMethod, 0, 'Precompressed PNG should use STORE method');
});

test('OOXML PPTX coordinate math enforces exact 9525 EMU/px parity at 1280x720', () => {
  assert.equal(EMU_PER_CSS_PX, 9525);
  assert.equal(pxToEmu(CANONICAL_SLIDE_WIDTH_PX), SLIDE_WIDTH_EMU);
  assert.equal(pxToEmu(CANONICAL_SLIDE_HEIGHT_PX), SLIDE_HEIGHT_EMU);
  assert.equal(SLIDE_WIDTH_EMU, 12192000);
  assert.equal(SLIDE_HEIGHT_EMU, 6858000);

  assert.equal(cssFontPxToHundredthsPt(24), 1800);
  assert.equal(cssAngleToOoxmlGradAngle(180), 5400000);
  assert.equal(cssAngleToOoxmlGradAngle(90), 0);
  assert.equal(cssBorderRadiusToAdj(25, 200, 100), 25000);
  const sh = cssBoxShadowToOuterShdw({ dx: 0, dy: 4, blur: 8, color: { hex: '000000', alpha: 0.2 } });
  assert.equal(sh.blurRad, 8 * 9525);
  assert.equal(sh.dist, 4 * 9525);
  assert.equal(sh.dir, 5400000);
  assert.equal(mapFontFamily('Inter, sans-serif').font, 'Aptos');
  assert.equal(mapFontFamily('"JetBrains Mono", monospace').font, 'Consolas');
});

test('OOXML PPTX generator emits well-formed shapes, zero-inset text, gradients, tables, and asvg:svgBlip', () => {
  const pptxBuf = buildPptxFromSlides([
    {
      id: 's1',
      title: 'Rich Slide',
      widthPx: 1280,
      heightPx: 720,
      background: { hex: 'FAF9F5', alpha: 1 },
      notes: 'Presenter notes for searchability.',
      nodes: [
        {
          kind: 'shape',
          ueId: 'ue-card-1',
          rect: { x: 40, y: 40, w: 400, h: 200 },
          borderRadiusPx: 16,
          gradient: {
            angleDeg: 135,
            stops: [
              { posPct: 0, color: { hex: 'D97757', alpha: 1 } },
              { posPct: 100, color: { hex: '141413', alpha: 1 } },
            ],
          },
          shadow: { dx: 0, dy: 4, blur: 12, color: { hex: '000000', alpha: 0.25 } },
        },
        {
          kind: 'text',
          ueId: 'ue-title-1',
          rect: { x: 64, y: 64, w: 350, h: 60 },
          usesWebFont: true,
          paragraphs: [
            {
              align: 'l',
              lineHeightPx: 32,
              runs: [
                {
                  text: 'Hello & <World>',
                  fontFamily: 'Inter',
                  fontSizePx: 24,
                  bold: true,
                  italic: false,
                  underline: false,
                  strike: false,
                  color: { hex: 'FAF9F5', alpha: 1 },
                },
              ],
            },
          ],
        },
        {
          kind: 'table',
          ueId: 'ue-tbl-1',
          rect: { x: 480, y: 40, w: 400, h: 120 },
          colWidthsPx: [200, 200],
          rowHeightsPx: [60, 60],
          cells: [
            {
              row: 0,
              col: 0,
              rowSpan: 1,
              colSpan: 2,
              fill: { hex: 'EFECE4', alpha: 1 },
              paragraphs: [
                {
                  align: 'l',
                  runs: [
                    {
                      text: 'Header',
                      fontFamily: 'Inter',
                      fontSizePx: 16,
                      bold: true,
                      italic: false,
                      underline: false,
                      strike: false,
                      color: { hex: '141413', alpha: 1 },
                    },
                  ],
                },
              ],
            },
            { row: 0, col: 1, rowSpan: 1, colSpan: 1, hMerge: true, paragraphs: [] },
            { row: 1, col: 0, rowSpan: 1, colSpan: 1, paragraphs: [] },
            { row: 1, col: 1, rowSpan: 1, colSpan: 1, paragraphs: [] },
          ],
        },
        {
          kind: 'svg',
          ueId: 'ue-svg-1',
          rect: { x: 920, y: 40, w: 120, h: 120 },
          svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#D97757"/></svg>',
        },
      ],
    },
  ]);

  const entries = parseZipBuffer(pptxBuf);
  const byName = new Map(entries.map((e) => [e.name, e.data.toString('utf8')]));

  assert.ok(byName.has('[Content_Types].xml'));
  assert.ok(byName.has('ppt/presentation.xml'));
  assert.ok(byName.has('ppt/slides/slide1.xml'));
  assert.ok(byName.has('ppt/notesSlides/notesSlide1.xml'));

  const slide1 = byName.get('ppt/slides/slide1.xml') ?? '';
  assert.ok(slide1.includes('descr="ue-id:ue-card-1"'));
  assert.ok(slide1.includes('<a:gradFill>'));
  assert.ok(slide1.includes('<a:outerShdw'));
  assert.ok(slide1.includes('lIns="0" tIns="0" rIns="0" bIns="0"'));
  assert.ok(slide1.includes('Hello &amp; &lt;World&gt;'));
  assert.ok(slide1.includes('gridSpan="2"'));
  assert.ok(slide1.includes('{96DAC541-7B7A-43D3-8B79-37D633B846F1}'));
  assert.ok(slide1.includes('<asvg:svgBlip'));
  assert.ok(byName.get('ppt/notesSlides/notesSlide1.xml')?.includes('Presenter notes for searchability.'));

  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  const shotZip = parseZipBuffer(buildScreenshotPptx([{ id: 's1', title: 'S1', pngBuffer: png1x1, notes: 'Slide OCR text' }]));
  const shotSlide = shotZip.find((e) => e.name === 'ppt/slides/slide1.xml')?.data.toString('utf8') ?? '';
  assert.ok(shotSlide.includes(`cx="${SLIDE_WIDTH_EMU}" cy="${SLIDE_HEIGHT_EMU}"`));
});

test('Standalone Offline HTML inlines local assets, deduplicates repeats, and strips external URLs', () => {
  const ws = makeTempWorkspace();
  try {
    const { html, result } = buildStandaloneOfflineHtml({
      title: 'Acme Offline',
      rootDir: ws,
      boards: [
        {
          id: 'slide-1',
          title: 'Slide 1',
          widthPx: 1280,
          heightPx: 720,
          html: readFileSync(join(ws, '.design', 'boards', 'slide-1.html'), 'utf8'),
          sceneJson: { glbPath: '.design/assets/3d/hero-cube.glb' },
        },
      ],
      flows: [{ id: 'f1', fromBoard: 'slide-1', triggerUeId: 'ue-cta-next', toBoard: 'cart-home' }],
      tokensCss: readFileSync(join(ws, '.design', 'tokens.css'), 'utf8'),
    });

    assert.equal(result.strippedExternalUrls.length, 2);
    assert.ok(!html.includes('<link rel="stylesheet" href="https://'));
    assert.ok(!html.includes('<script src="https://'));
    assert.ok(html.includes('data:image/png;base64,'));
    assert.ok(html.includes('.chip { color: #D97757; }'));
    assert.ok(html.includes('data-agy-glb="slide-1"'));
    assert.equal(result.deduplicatedAssets, 1);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('exportDesign supports fallback pptx-editable, handoff bundle, figma-svg, figma-ir, and pdf degradation without Chromium', async () => {
  const ws = makeTempWorkspace();
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_CHROME_PATH'] = '';

  try {
    const pptxRes = await exportDesign(ws, { format: 'pptx-editable' });
    assert.ok(existsSync(pptxRes.outputPath));
    const pptxEntries = parseZipBuffer(readFileSync(pptxRes.outputPath));
    assert.ok(pptxEntries.some((e) => e.name === 'ppt/slides/slide1.xml'));
    assert.ok(pptxRes.warnings.some((w) => w.includes('Chromium not detected')));

    const handoffRes = await exportDesign(ws, { format: 'handoff' });
    assert.ok(existsSync(join(handoffRes.outputPath, 'MANIFEST.json')));
    assert.ok(existsSync(join(handoffRes.outputPath, 'SPEC.md')));
    assert.ok(existsSync(join(handoffRes.outputPath, 'tokens', 'tokens.dtcg.json')));
    assert.ok(existsSync(join(handoffRes.outputPath, 'tokens', 'tokens.swift')));
    assert.ok(existsSync(join(handoffRes.outputPath, 'tokens', 'tokens.kt')));
    assert.ok(existsSync(join(handoffRes.outputPath, 'geometry', 'slide-1.map.json')));
    const swiftTokens = readFileSync(join(handoffRes.outputPath, 'tokens', 'tokens.swift'), 'utf8');
    assert.ok(swiftTokens.includes('public static let colorAccent'));

    const svgRes = await exportDesign(ws, { format: 'figma-svg' });
    const svgText = readFileSync(svgRes.outputPath, 'utf8');
    assert.ok(svgText.includes('id="ue-hero-title"'));
    assert.ok(!svgText.includes('var(--color-accent)'));
    assert.ok(svgText.includes('#D97757'));

    const irRes = await exportDesign(ws, { format: 'figma-ir' });
    const irDoc = JSON.parse(readFileSync(irRes.outputPath, 'utf8')) as {
      boards: Array<{ layoutMode: string; syncKey: string; children: unknown[] }>;
      variables: unknown[];
    };
    assert.equal(irDoc.boards.length, 2);
    assert.equal(irDoc.boards[0]?.layoutMode, 'VERTICAL');
    assert.ok(irDoc.boards[0]?.syncKey.includes('slide-1'));
    assert.ok(irDoc.variables.length >= 3);

    const pdfRes = await exportDesign(ws, { format: 'pdf' });
    assert.ok(pdfRes.outputPath.endsWith('.print.html'));
    assert.ok(existsSync(pdfRes.outputPath));
    assert.equal(pdfRes.stats['degradedToHtml'], 'yes');

    const fb = extractFallbackSlideIRFromHtml('s', 'S', '<h1>Title</h1><p>Body</p>');
    assert.equal(fb.nodes.length, 2);
  } finally {
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});

test('render3dScene distinguishes unverified WebGL2 documents from rendered PNG files', async () => {
  const ws = makeTempWorkspace();
  const prevBlender = process.env['AGY_BLENDER_PATH'];
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_BLENDER_PATH'] = '';
  process.env['AGY_CHROME_PATH'] = '';

  try {
    const res = await render3dScene(ws, { boardId: 'hero-product', engine: 'auto', views: ['hero'] });
    assert.equal(res.engineUsed, 'unverified');
    assert.ok(res.renders.length >= 1);
    assert.ok(existsSync(res.renders[0]!));
    assert.ok(existsSync(join(ws, '.design', 'boards', 'hero-product.scene.json')));
    assert.ok(res.warnings.some((w) => w.includes('No verified render')));
    assert.match(readFileSync(res.renders[0]!, 'utf8'), /getContext\('webgl2'/);
    await assert.rejects(render3dScene(ws, {boardId:'hero-product', views:['../escape']}), /supported camera/);
  } finally {
    if (prevBlender === undefined) delete process.env['AGY_BLENDER_PATH'];
    else process.env['AGY_BLENDER_PATH'] = prevBlender;
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});

test('P0 regression: exportDesign reads workspace.ts Record<string, BoardEntry> & FlowEdge.branches[] accurately', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-p0-ws-test-'));
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_CHROME_PATH'] = '';

  try {
    ensureDesignWorkspace(ws, { title: 'Checkout Mobile Flow' });
    upsertBoard(ws, {
      id: 'home-ios',
      label: 'iOS Home Screen',
      platform: 'ios',
      w: 393,
      h: 852,
      html: '<main><h1 data-ue-id="ue-h1">Welcome</h1><button data-ue-id="ue-go">Checkout</button></main>',
    });
    upsertBoard(ws, {
      id: 'pay-sheet',
      label: 'Payment Sheet',
      platform: 'ios',
      w: 393,
      h: 620,
      html: '<section><h2 data-ue-id="ue-pay">Confirm Pay</h2></section>',
    });
    applyOps(ws, [
      {
        type: 'edge.upsert',
        edge: {
          id: 'edge-checkout',
          sourceBoardId: 'home-ios',
          sourceUeId: 'ue-go',
          trigger: 'tap',
          branches: [
            { id: 'br-1', label: 'Proceed', targetBoardId: 'pay-sheet', transition: 'presentSheet' },
          ],
        },
      },
    ]);

    const handoff = await exportDesign(ws, { format: 'handoff' });
    const manifest = JSON.parse(readFileSync(join(handoff.outputPath, 'MANIFEST.json'), 'utf8')) as {
      project: { name: string };
      boards: Array<{ id: string; title: string; platform: string; viewport: { width: number; height: number } }>;
      flows: Array<{ id: string; fromBoard: string; triggerUeId: string; toBoard: string; branches?: unknown[] }>;
    };

    assert.equal(manifest.project.name, 'Checkout Mobile Flow');
    const home = manifest.boards.find((b) => b.id === 'home-ios');
    assert.ok(home, 'Must preserve board from Record<string, BoardEntry>');
    assert.equal(home.title, 'iOS Home Screen');
    assert.equal(home.platform, 'ios');
    assert.equal(home.viewport.width, 393);
    assert.equal(home.viewport.height, 852);

    assert.equal(manifest.flows.length, 1, 'Must preserve FlowEdge from Record<string, FlowEdge>');
    assert.equal(manifest.flows[0]?.fromBoard, 'home-ios');
    assert.equal(manifest.flows[0]?.triggerUeId, 'ue-go');
    assert.equal(manifest.flows[0]?.toBoard, 'pay-sheet');
    assert.equal(manifest.flows[0]?.branches?.length, 1);

    // Format v2 regression: migrateTopologyToV2 shards flows into flows/*.edges.json as Record<string, FlowEdge>
    const migrated = await migrateTopologyToV2(ws);
    assert.equal(migrated.formatVersion, 2);
    const handoffV2 = await exportDesign(ws, { format: 'handoff' });
    const manifestV2 = JSON.parse(readFileSync(join(handoffV2.outputPath, 'MANIFEST.json'), 'utf8')) as {
      boards: Array<{ id: string; platform: string }>;
      flows: Array<{ id: string; fromBoard: string; toBoard: string }>;
    };
    assert.ok(manifestV2.boards.length >= 2, 'Format v2 export must preserve all boards');
    assert.ok(manifestV2.flows.length >= 1, 'Format v2 export must load flows/*.edges.json Record<string, FlowEdge>');
    assert.equal(manifestV2.flows[0]?.fromBoard, 'home-ios');
    assert.equal(manifestV2.flows[0]?.toBoard, 'pay-sheet');
  } finally {
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});

test('scanDesignPrivacy detects & redacts planted secrets, Luhn cards, home paths, and GLB JSON metadata', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-privacy-test-'));
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_CHROME_PATH'] = '';

  try {
    ensureDesignWorkspace(ws, { title: 'Privacy Check App' });
    // Construct synthetic secret strings dynamically to avoid tripping repo static scanners
    const fakeToken = ['sk', 'live', 'AbCdEfGhIjKlMnOpQrStUvWx'].join('_');
    const fakePath = ['/', 'Users', '/', 'alice_dev', '/secret-repo'].join('');
    const luhnCard = ['4532', '0151', '1283', '0366'].join(' ');
    const safeEmail = 'designer@example.com';

    upsertBoard(ws, {
      id: 'leak-board',
      label: 'Leak Screen',
      platform: 'web',
      html: `<section><p data-ue-id="ue-1">Key: ${fakeToken}</p><p data-ue-id="ue-2">Card: ${luhnCard}</p><p data-ue-id="ue-3">Path: ${fakePath}</p><p data-ue-id="ue-4">${safeEmail}</p><p data-ue-id="ue-5">Packs: web@wcag2.2 pkg@1.2.3</p></section>`,
    });

    // Build a valid GLB header with a JSON chunk containing a leaked home path
    const glbJsonStr = JSON.stringify({ asset: { generator: `Blender ${fakePath}` } });
    const padLen = (4 - (glbJsonStr.length % 4)) % 4;
    const jsonChunk = Buffer.from(glbJsonStr + ' '.repeat(padLen), 'utf8');
    const header = Buffer.alloc(20);
    header.writeUInt32LE(0x46546c67, 0); // 'glTF'
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(20 + jsonChunk.length, 8);
    header.writeUInt32LE(jsonChunk.length, 12);
    header.writeUInt32LE(0x4e4f534a, 16); // 'JSON'
    writeFileSync(join(ws, '.design', 'assets', '3d', 'leaked.glb'), Buffer.concat([header, jsonChunk]));

    // 1. Block mode fails with findings
    const scanBlock = await scanDesignPrivacy(ws, { mode: 'block' });
    assert.equal(scanBlock.passed, false);
    const ruleIds = new Set(scanBlock.findings.map((f) => f.ruleId));
    assert.ok(ruleIds.has('PRIV-SECRET-KEY'));
    assert.ok(ruleIds.has('PRIV-CREDIT-CARD'));
    assert.ok(ruleIds.has('PRIV-HOME-PATH-UNIX'));
    assert.ok(
      !ruleIds.has('PRIV-EMAIL'),
      'example.com emails and pack/semver strings (web@wcag2.2, pkg@1.2.3) must not trigger PRIV-EMAIL',
    );
    assert.ok(scanBlock.findings.some((f) => f.file.endsWith('leaked.glb')), 'Must scan GLB JSON chunk');

    // 2. exportDesign in block mode throws
    await assert.rejects(
      () => exportDesign(ws, { format: 'standalone-html', privacyMode: 'block' }),
      /Export blocked by privacy gate/,
    );

    // 3. exportDesign in redact mode succeeds and scrubs output without mutating source
    const redactedRes = await exportDesign(ws, { format: 'standalone-html', privacyMode: 'redact' });
    const outHtml = readFileSync(redactedRes.outputPath, 'utf8');
    assert.ok(!outHtml.includes(fakeToken), 'Secret token must be redacted in exported HTML');
    assert.ok(!outHtml.includes(luhnCard), 'Credit card must be redacted in exported HTML');
    assert.ok(!outHtml.includes(fakePath), 'Home path must be redacted in exported HTML');
    assert.ok(outHtml.includes('REDACTED_TOKEN_0001'));
  } finally {
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});

test('createDesignRelease + checkDeliverableStaleness tracks fresh -> edit -> stale transitions', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-release-test-'));
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_CHROME_PATH'] = '';

  try {
    ensureDesignWorkspace(ws, { title: 'Release App' });
    upsertBoard(ws, {
      id: 'welcome',
      label: 'Welcome',
      platform: 'web',
      html: '<main><h1 data-ue-id="ue-w">Version 1</h1></main>',
    });

    await exportDesign(ws, { format: 'standalone-html' });
    const freshCheck = await checkDeliverableStaleness(ws);
    assert.equal(freshCheck.status, 'fresh');
    assert.equal(freshCheck.staleTargets.length, 0);

    const rel = await createDesignRelease(ws, { tag: 'v1.0-alpha', note: 'Initial milestone' });
    assert.ok(existsSync(rel.releasePath));
    assert.equal(rel.boardCount, 1);
    const relCheckFresh = await checkDeliverableStaleness(ws, { tag: 'v1.0-alpha' });
    assert.equal(relCheckFresh.status, 'fresh');

    // Mutate board -> both exports-manifest and release must become stale
    upsertBoard(ws, {
      id: 'welcome',
      label: 'Welcome',
      platform: 'web',
      html: '<main><h1 data-ue-id="ue-w">Version 2 Updated</h1></main>',
    });

    const staleCheck = await checkDeliverableStaleness(ws);
    assert.equal(staleCheck.status, 'stale');
    assert.ok(staleCheck.staleTargets.includes('standalone-html'));
    const relCheckStale = await checkDeliverableStaleness(ws, { tag: 'v1.0-alpha' });
    assert.equal(relCheckStale.status, 'stale');
    assert.deepEqual(relCheckStale.details[0]?.['changedBoards'], ['welcome']);
  } finally {
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});

test('U5 compiled-DOM invariant: exportDesign runs compileBoard() so stamped IDs and <ag-part> expand into exports', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-u5-export-test-'));
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_CHROME_PATH'] = '';

  try {
    ensureDesignWorkspace(ws, { title: 'Compiled Export App' });
    mkdirSync(join(ws, '.design', 'components'), { recursive: true });
    writeFileSync(
      join(ws, '.design', 'components', 'nav-bar.html'),
      '<nav data-ue-id="bar"><span data-ue-id="title">{{title|Default Header}}</span></nav>',
      'utf8',
    );
    upsertBoard(ws, {
      id: 'dash',
      label: 'Dashboard',
      platform: 'deck',
      w: 1280,
      h: 720,
      html: '<main><ag-part src="nav-bar" title="Acme Analytics"></ag-part><h1 class="p-4">Revenue Overview</h1></main>',
    });

    const htmlRes = await exportDesign(ws, { format: 'standalone-html' });
    const exportedHtml = readFileSync(htmlRes.outputPath, 'utf8');
    // Stage 2 auto-stamping from compileBoard must have stamped <h1> with data-ue-id
    assert.ok(exportedHtml.includes('data-ue-id="txt-'), 'compileBoard() must auto-stamp data-ue-id before export');
    // Stage 3 utility CSS must have compiled .p-4
    assert.ok(exportedHtml.includes('.p-4'), 'compileBoard() utility CSS must be preserved in exported HTML');
    // Stage 1.5 <ag-part> expansion must replace <ag-part> with expanded component text in HTML & PPTX
    assert.ok(!exportedHtml.includes('<ag-part'), '<ag-part> tag must be expanded by compileBoard()');
    assert.ok(exportedHtml.includes('Acme Analytics'), 'Expanded <ag-part> prop must appear in standalone HTML');
    const pptxRes = await exportDesign(ws, { format: 'pptx-editable' });
    const entries = parseZipBuffer(readFileSync(pptxRes.outputPath));
    const slide1 = entries.find((e) => e.name === 'ppt/slides/slide1.xml')?.data.toString('utf8') ?? '';
    assert.ok(slide1.includes('Revenue Overview'));
  } finally {
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});

test('review-bundle + importReviewFeedback round-trip ingests stakeholder comments cleanly with deduplication', async () => {
  const ws = makeTempWorkspace();
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_CHROME_PATH'] = '';

  try {
    const revRes = await exportDesign(ws, { format: 'review-bundle', releaseTag: 'v1.2-review' });
    const revHtml = readFileSync(revRes.outputPath, 'utf8');
    assert.ok(revHtml.includes('btn-comment-mode'), 'Review bundle must include comment mode toggle');
    assert.ok(revHtml.includes('btn-export-feedback'), 'Review bundle must include feedback export button');
    assert.ok(revHtml.includes('v1.2-review'), 'Review bundle must show release tag');

    const feedbackPayload = JSON.stringify({
      schemaVersion: 1,
      releaseTag: 'v1.2-review',
      comments: [
        {
          boardId: 'cart-home',
          ueId: 'ue-btn-checkout',
          relX: 0.42,
          relY: 0.88,
          author: 'PM',
          text: 'Increase button contrast on dark mode.',
          createdAt: '2026-12-26T07:10:00Z',
        },
      ],
    });

    const firstImport = await importReviewFeedback(ws, feedbackPayload);
    assert.equal(firstImport.importedCount, 1);
    assert.deepEqual(firstImport.boardsUpdated, ['cart-home']);

    const commentsJson = JSON.parse(readFileSync(join(ws, '.design', 'comments.json'), 'utf8')) as {
      threads: Record<string, { text: string; anchor: { boardId: string; ueId: string } }>;
    };
    const threads = Object.values(commentsJson.threads);
    assert.equal(threads.length, 1);
    assert.equal(threads[0]?.anchor.boardId, 'cart-home');
    assert.equal(threads[0]?.anchor.ueId, 'ue-btn-checkout');
    assert.ok(threads[0]?.text.includes('Increase button contrast'));

    // Re-importing identical feedback must deduplicate (0 new comments)
    const secondImport = await importReviewFeedback(ws, feedbackPayload);
    assert.equal(secondImport.importedCount, 0);
  } finally {
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});

test('idempotent Figma Bridge reconciler updates frames in place, preserves manual positions, and archives removed children', async () => {
  const ws = makeTempWorkspace();
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_CHROME_PATH'] = '';

  try {
    // 1. Export figma-ir.json and verify sync-map.json creation
    const irRes1 = await exportDesign(ws, { format: 'figma-ir' });
    const ir1Text = readFileSync(irRes1.outputPath, 'utf8');
    const syncMap1 = readSyncMap(ws);
    assert.ok(Object.keys(syncMap1.figma.nodes).some((k) => k.includes('slide-1')));

    // 2. Run actual figma-bridge/code.js inside a lightweight mock Figma API VM sandbox
    let idSeq = 1;
    const nodeRegistry = new Map<string, Record<string, unknown>>();
    const makeNode = (type: string): Record<string, unknown> => {
      const id = `1:${idSeq++}`;
      const pluginData = new Map<string, string>();
      const node: Record<string, unknown> = {
        id,
        type,
        name: '',
        x: 0,
        y: 0,
        width: 100,
        height: 40,
        visible: true,
        parent: null,
        children: [] as Array<Record<string, unknown>>,
        resize(w: number, h: number) {
          this['width'] = w;
          this['height'] = h;
        },
        setPluginData(k: string, v: string) {
          pluginData.set(k, v);
        },
        getPluginData(k: string) {
          return pluginData.get(k) ?? '';
        },
        appendChild(child: Record<string, unknown>) {
          const oldParent = child['parent'] as Record<string, unknown> | null;
          if (oldParent && Array.isArray(oldParent['children'])) {
            const arr = oldParent['children'] as Array<Record<string, unknown>>;
            const idx = arr.indexOf(child);
            if (idx >= 0) arr.splice(idx, 1);
          }
          child['parent'] = this;
          (this['children'] as Array<Record<string, unknown>>).push(child);
        },
        insertChild(index: number, child: Record<string, unknown>) {
          child['parent'] = this;
          (this['children'] as Array<Record<string, unknown>>).splice(index, 0, child);
        },
        remove() {
          const p = this['parent'] as Record<string, unknown> | null;
          if (p && Array.isArray(p['children'])) {
            const arr = p['children'] as Array<Record<string, unknown>>;
            const idx = arr.indexOf(this);
            if (idx >= 0) arr.splice(idx, 1);
          }
          nodeRegistry.delete(id);
        },
        findAll(pred: (n: Record<string, unknown>) => boolean) {
          const found: Array<Record<string, unknown>> = [];
          const walk = (n: Record<string, unknown>) => {
            for (const c of (n['children'] as Array<Record<string, unknown>>) ?? []) {
              if (pred(c)) found.push(c);
              walk(c);
            }
          };
          walk(this);
          return found;
        },
      };
      nodeRegistry.set(id, node);
      return node;
    };

    const currentPage = makeNode('PAGE');
    const collections: Array<Record<string, unknown>> = [];
    const variablesMap = new Map<string, Record<string, unknown>>();
    const uiMessages: Array<Record<string, unknown>> = [];

    const mockFigma = {
      currentPage,
      showUI: () => {},
      loadFontAsync: async () => {},
      getNodeByIdAsync: async (id: string) => nodeRegistry.get(id) ?? null,
      createFrame: () => makeNode('FRAME'),
      createText: () => makeNode('TEXT'),
      createRectangle: () => makeNode('RECTANGLE'),
      createNodeFromSvg: () => makeNode('FRAME'),
      viewport: { scrollAndZoomIntoView: () => {} },
      variables: {
        getLocalVariableCollectionsAsync: async () => collections,
        getVariableByIdAsync: async (id: string) => variablesMap.get(id) ?? null,
        createVariableCollection: (name: string) => {
          const col = { id: `col:${collections.length + 1}`, name, defaultModeId: 'mode:1', variableIds: [] as string[] };
          collections.push(col);
          return col;
        },
        createVariable: (name: string, col: { variableIds: string[] }, type: string) => {
          const v = { id: `var:${variablesMap.size + 1}`, name, type, values: {} as Record<string, unknown>, setValueForMode(m: string, val: unknown) { this.values[m] = val; } };
          variablesMap.set(v.id, v);
          col.variableIds.push(v.id);
          return v;
        },
      },
      ui: {
        onmessage: null as null | ((msg: Record<string, unknown>) => Promise<void>),
        postMessage: (msg: Record<string, unknown>) => uiMessages.push(msg),
      },
    };

    const here = resolve(fileURLToPath(import.meta.url), '..');
    const bridgeCode = readFileSync(resolve(here, '..', '..', 'figma-bridge', 'code.js'), 'utf8');
    vm.runInNewContext(bridgeCode, { figma: mockFigma, __html__: '' });
    assert.ok(typeof mockFigma.ui.onmessage === 'function');

    // First sync: creates 2 top-level frames + 1 variable collection
    await mockFigma.ui.onmessage({ type: 'import-ir', payload: ir1Text });
    const firstMsg = uiMessages.at(-1);
    assert.equal(firstMsg?.['type'], 'done');
    const pageKids1 = currentPage['children'] as Array<Record<string, unknown>>;
    assert.equal(pageKids1.length, 2);
    assert.equal(collections.length, 1);

    // Simulate designer manually moving frame 0 to (999, 444) and adding a manual sticky note
    const firstFrame = pageKids1[0]!;
    firstFrame['x'] = 999;
    firstFrame['y'] = 444;
    const manualNote = makeNode('TEXT');
    manualNote['name'] = 'Designer Sticky Note';
    (firstFrame['appendChild'] as (c: Record<string, unknown>) => void)(manualNote);

    // Save returned sync-map back to workspace
    const returnedSync = JSON.parse(String(firstMsg?.['syncMapJson'] ?? '{}'));
    writeSyncMap(ws, returnedSync);

    // Edit slide-1 HTML: change title and remove <p data-ue-id="ue-hero-sub">
    writeFileSync(
      join(ws, '.design', 'boards', 'slide-1.html'),
      `<!DOCTYPE html><html><body style="background:#FAF9F5;"><h1 data-ue-id="ue-hero-title">Updated Title</h1></body></html>`,
      'utf8',
    );
    const irRes2 = await exportDesign(ws, { format: 'figma-ir' });
    const ir2Text = readFileSync(irRes2.outputPath, 'utf8');

    // Second sync: must update in place (still 2 frames, 1 variable collection!), preserve (999, 444), preserve manualNote, and move removed nodes to _agy-removed
    await mockFigma.ui.onmessage({ type: 'import-ir', payload: ir2Text });
    const secondMsg = uiMessages.at(-1);
    assert.equal(secondMsg?.['type'], 'done');
    assert.equal((currentPage['children'] as Array<Record<string, unknown>>).length, 2, 'Must NOT duplicate top-level board frames');
    assert.equal(collections.length, 1, 'Must NOT duplicate Figma Variable collections');
    assert.equal(firstFrame['x'], 999, 'Must preserve designer manual X position');
    assert.equal(firstFrame['y'], 444, 'Must preserve designer manual Y position');
    const frameKids = firstFrame['children'] as Array<Record<string, unknown>>;
    assert.ok(frameKids.some((c) => c['name'] === 'Designer Sticky Note'), 'Must preserve manual non-synced annotations');
    assert.ok(frameKids.some((c) => c['name'] === '_agy-removed' && c['visible'] === false), 'Must archive removed synced elements into hidden _agy-removed frame');
  } finally {
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});

test('universal pure-semantic Light-DOM alignment: handoff and standalone-html flatten <ag-ios-frame> with zero CDN', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-semantic-handoff-'));
  const prevChrome = process.env['AGY_CHROME_PATH'];
  process.env['AGY_CHROME_PATH'] = '';

  try {
    ensureDesignWorkspace(ws, { title: 'Semantic Handoff App' });
    writeFileSync(join(ws, '.design', 'ue-spec.json'), JSON.stringify({ schemaVersion: 1, project: 'Semantic Handoff App' }, null, 2), 'utf8');
    upsertBoard(ws, {
      id: 'ios-home',
      label: 'Home',
      platform: 'ios',
      w: 393,
      h: 852,
      html: `<ag-ios-frame preset="iphone-16" surface-mode="light"><main><h1 data-ue-id="ue-ios-title">Balance</h1><button data-ue-id="ue-ios-cta">Transfer</button></main></ag-ios-frame>`,
    });

    // 1. Universal handoff bundle flattens <ag-ios-frame> and includes all universal files
    const handoffRes = await exportDesign(ws, { format: 'handoff' });
    const outDir = handoffRes.outputPath;
    for (const rel of ['boards/ios-home.html', 'tokens.css', 'tokens.json', 'ue-spec.json', 'DESIGN.md', 'HANDOFF.md', 'MANIFEST.json', 'manifest.json', 'SPEC.md']) {
      assert.ok(existsSync(join(outDir, rel)), `Expected universal handoff file: ${rel}`);
    }
    const handoffBoardHtml = readFileSync(join(outDir, 'boards', 'ios-home.html'), 'utf8');
    assert.ok(!handoffBoardHtml.includes('<ag-ios-frame'), 'handoff board HTML must flatten <ag-ios-frame>');
    assert.ok(handoffBoardHtml.includes('data-agy-starter="ag-ios-frame"'), 'handoff board must preserve provenance');
    assert.ok(handoffBoardHtml.includes('data-ue-id="ue-ios-cta"'), 'handoff board must preserve data-ue-id');
    assert.ok(handoffBoardHtml.includes('data-screen-label="01 Home"'), 'handoff board must stamp 1-indexed screen label');
    assert.ok(!/https?:\/\//i.test(handoffBoardHtml), 'handoff board must contain zero external CDN URLs');

    // 2. Standalone offline HTML also flattens <ag-ios-frame> cleanly with zero CDN
    const standaloneRes = await exportDesign(ws, { format: 'standalone-html' });
    const standaloneHtml = readFileSync(standaloneRes.outputPath, 'utf8');
    assert.ok(!standaloneHtml.includes('<ag-ios-frame'), 'standalone-html must flatten <ag-ios-frame>');
    assert.ok(standaloneHtml.includes('data-agy-starter="ag-ios-frame"'));
    assert.ok(standaloneHtml.includes('data-ue-id="ue-ios-cta"'));
    assert.ok(!/https?:\/\//i.test(standaloneHtml), 'standalone-html must contain zero external CDN URLs');
  } finally {
    if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
    else process.env['AGY_CHROME_PATH'] = prevChrome;
    rmSync(ws, { recursive: true, force: true });
  }
});
