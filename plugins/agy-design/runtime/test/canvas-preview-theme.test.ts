import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import {
  BoardMounter,
  computeCssColorLuminance,
  resolveBoardSurfaceMode,
} from '../ui/engine/board-mounter.ts';
import { HydrationPool } from '../ui/lod.ts';
import { initUeSpecFromTemplate, isDarkFirstSpec } from '../src/spec-template/index.ts';
import {
  createDesignMcpServer,
  inferDefaultPacksForPlatform,
} from '../src/mcp/server.ts';
import { AgMiniprogramFrame } from '../../starters/src/ag-miniprogram-frame.js';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tempDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

class MiniElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public dataset: Record<string, string> = {};
  public style: Record<string, string> = { cssText: '' };
  public children: MiniElement[] = [];
  public textContent = '';
  public parentElement: MiniElement | null = null;
  public shadowRoot: MiniShadowRoot | null = null;
  private readonly attrs = new Map<string, string>();
  private _innerHTML = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(val: string) {
    this._innerHTML = val;
    this.children = [];
    // Parse top-level starter frame tags for mock DOM verification
    const re = /<(ag-(?:miniprogram|ios|android|window)-frame)\b([^>]*)>/gi;
    for (const m of val.matchAll(re)) {
      const child = new MiniElement(m[1]!);
      const attrsRaw = m[2] ?? '';
      for (const a of attrsRaw.matchAll(/([a-z0-9-]+)\s*=\s*["']([^"']*)["']/gi)) {
        child.setAttribute(a[1]!, a[2]!);
      }
      child.parentElement = this;
      this.children.push(child);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name.toLowerCase(), value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase());
  }

  appendChild(el: MiniElement): MiniElement {
    el.parentElement = this;
    this.children.push(el);
    return el;
  }

  append(...els: MiniElement[]): void {
    for (const el of els) this.appendChild(el);
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  attachShadow(_init: { mode: 'open' | 'closed' }): MiniShadowRoot {
    this.shadowRoot = new MiniShadowRoot(this);
    return this.shadowRoot;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 375, height: 812 };
  }

  querySelectorAll(selector: string): MiniElement[] {
    const tags = selector
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const matches: MiniElement[] = [];
    const walk = (node: MiniElement) => {
      for (const ch of node.children) {
        if (tags.includes(ch.tagName)) matches.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return matches;
  }
}

class MiniShadowRoot {
  public readonly host: MiniElement;
  public children: MiniElement[] = [];
  constructor(host: MiniElement) {
    this.host = host;
  }
  appendChild(el: MiniElement): MiniElement {
    this.children.push(el);
    return el;
  }
  append(...els: MiniElement[]): void {
    for (const el of els) this.appendChild(el);
  }
  querySelector(sel: string): MiniElement | null {
    if (sel === 'div') return this.children.find((c) => c.tagName === 'DIV') ?? null;
    if (sel.startsWith('#')) {
      const id = sel.slice(1);
      return this.children.find((c) => c.id === id) ?? null;
    }
    return null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    for (const ch of this.children) {
      out.push(...ch.querySelectorAll(selector));
    }
    return out;
  }
}

describe('Fix 1: P0 Dark-IDE Canvas Theme Inversion Guard', () => {
  it('computes accurate relative luminance and resolves board surfaceMode in strict priority order', () => {
    const creamLum = computeCssColorLuminance('#FAF9F5');
    const darkLum = computeCssColorLuminance('#0D0E12');
    assert.ok(creamLum !== null && creamLum > 0.9);
    assert.ok(darkLum !== null && darkLum < 0.05);
    assert.ok((computeCssColorLuminance('rgb(250, 249, 245)') ?? 0) > 0.9);
    assert.equal(computeCssColorLuminance('transparent'), null);

    // 1. Explicit HTML data-surface-mode wins over dominantBg & manifest
    assert.equal(
      resolveBoardSurfaceMode(
        { dominantBg: '#FFFFFF', surfaceMode: 'light' },
        '<main data-surface-mode="dark">Dark App</main>',
      ),
      'dark',
    );
    // 2. Manifest surfaceMode wins over dominantBg
    assert.equal(
      resolveBoardSurfaceMode({ dominantBg: '#09090B', surfaceMode: 'light' }, '<main>Hello</main>'),
      'light',
    );
    // 3. dominantBg luminance (< 0.4 dark, >= 0.4 light)
    assert.equal(resolveBoardSurfaceMode({ dominantBg: '#FAF9F5' }, '<main>Coffee Shop</main>'), 'light');
    assert.equal(resolveBoardSurfaceMode({ dominantBg: '#0B0F17' }, '<main>Tactical HUD</main>'), 'dark');
    // 4. Fallback to light when unspecified
    assert.equal(resolveBoardSurfaceMode({}, '<main>Neutral</main>'), 'light');
    // 5. Explicit user preview override wins ONLY when supplied
    assert.equal(resolveBoardSurfaceMode({ dominantBg: '#FAF9F5' }, '<main>Coffee</main>', 'dark'), 'dark');
  });

  it('never lets dark IDE host theme invert a light board and keeps <ag-miniprogram-frame> aligned', () => {
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).document = {
        createElement: (tag: string) => new MiniElement(tag),
      };
      (globalThis as Record<string, unknown>).window = {
        getComputedStyle: () => ({
          display: 'block',
          visibility: 'visible',
          backgroundColor: 'rgba(0, 0, 0, 0)',
          borderWidth: '0px',
        }),
      };

      const worldLayerEl = new MiniElement('div');
      const mounter = new BoardMounter(
        {
          worldLayerEl: worldLayerEl as unknown as HTMLElement,
          getZoom: () => 1,
          // Simulate dark Antigravity IDE host shell!
          getSurfaceMode: () => 'dark',
          getShowRawDom: () => false,
          getLocalOverrides: () => undefined,
        },
        new HydrationPool({ maxLiveBoards: 8, maxTotalDomNodes: 4000 }),
      );

      // Mount a light WeChat Coffee MiniProgram board inside a dark IDE host
      const lightMpRec = mounter.mountBoard(
        {
          id: 'mp-coffee',
          label: 'Coffee Home',
          file: 'boards/mp-coffee.html',
          platform: 'miniprogram',
          x: 0,
          y: 0,
          w: 375,
          h: 812,
          contentHash: 'h-coffee',
          dominantBg: '#FAF9F5',
        },
        {
          html: '<ag-miniprogram-frame preset="wechat-375" title="Roast Coffee"><main>Warm Menu</main></ag-miniprogram-frame>',
          css: '',
          contentHash: 'h-coffee',
        },
        100,
      );

      assert.equal(lightMpRec.naturalSurfaceMode, 'light');
      assert.equal(lightMpRec.resolvedSurfaceMode, 'light');
      assert.equal(
        lightMpRec.hostEl.getAttribute('data-surface-mode'),
        'light',
        'Dark IDE host must NOT invert a light MiniProgram board',
      );
      const mpFrame = lightMpRec.shadow.querySelectorAll('ag-miniprogram-frame')[0];
      assert.ok(mpFrame, 'Expected <ag-miniprogram-frame> inside shadow');
      assert.equal(
        mpFrame.getAttribute('data-surface-mode'),
        'light',
        '<ag-miniprogram-frame> must align with the board resolved surfaceMode',
      );

      // Mount a dark board alongside the light board — each keeps its own natural surfaceMode
      const darkRec = mounter.mountBoard(
        {
          id: 'game-hud',
          label: 'Dungeon HUD',
          file: 'boards/game-hud.html',
          platform: 'web',
          x: 450,
          y: 0,
          w: 1280,
          h: 720,
          contentHash: 'h-game',
          dominantBg: '#0B0F17',
        },
        {
          html: '<main data-ue-id="hud-root">HP 100</main>',
          css: '',
          contentHash: 'h-game',
        },
        101,
      );
      assert.equal(darkRec.hostEl.getAttribute('data-surface-mode'), 'dark');
      assert.equal(darkRec.hostEl.style.background, '#0B0F17');

      // Explicit user preview toggle overrides boards & frames; clearing restores natural modes
      mounter.setUserSurfaceModeOverride('dark');
      assert.equal(lightMpRec.hostEl.getAttribute('data-surface-mode'), 'dark');
      assert.equal(mpFrame.getAttribute('data-surface-mode'), 'dark');

      mounter.setUserSurfaceModeOverride(null);
      assert.equal(lightMpRec.hostEl.getAttribute('data-surface-mode'), 'light');
      assert.equal(mpFrame.getAttribute('data-surface-mode'), 'light');
      assert.equal(darkRec.hostEl.getAttribute('data-surface-mode'), 'dark');
    } finally {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  });

  it('aligns AgMiniprogramFrame._resolveSurfaceMode() with its ShadowRoot host when no explicit attribute is set', () => {
    const attrs = new Map<string, string>();
    const fakeFrame = Object.create(AgMiniprogramFrame.prototype) as {
      getAttribute: (k: string) => string | null;
      setAttribute: (k: string, v: string) => void;
      closest: (s: string) => null;
      getRootNode: () => { host: { getAttribute: (k: string) => string | null } };
      _resolveSurfaceMode: () => string;
    };
    fakeFrame.getAttribute = (k: string) => attrs.get(k) ?? null;
    fakeFrame.setAttribute = (k: string, v: string) => {
      attrs.set(k, v);
    };
    fakeFrame.closest = () => null;
    fakeFrame.getRootNode = () => ({
      host: { getAttribute: (k: string) => (k === 'data-surface-mode' ? 'dark' : null) },
    });

    assert.equal(fakeFrame._resolveSurfaceMode(), 'dark');
    attrs.set('data-surface-mode', 'light');
    assert.equal(fakeFrame._resolveSurfaceMode(), 'light');
  });
});

describe('Fix 2A: Self-Contained 00-ue-spec-sheet.html & Dark-Project Spec Support', () => {
  it('inlines tokens.css vars and explicit hex fallbacks on every swatch while staying <= 500 lines', async () => {
    const ws = makeTmp('ag-spec-selfcontained-');
    const res = await initUeSpecFromTemplate(PLUGIN_ROOT, ws, {
      templateId: 'custom-blank',
      brandName: 'Roast Studio',
      brandAccent: '#C86D44',
      customSpec: {
        colors: {
          light: {
            bgCanvas: '#FAF9F5',
            bgSurface: '#FFFFFF',
            textPrimary: '#1C1917',
          },
        },
      },
    });

    assert.equal(res.specBoardId, '00-ue-spec-sheet');
    const html = readFileSync(join(ws, '.design', 'boards', '00-ue-spec-sheet.html'), 'utf8');
    assert.ok(html.split('\n').length <= 500, `Expected <= 500 lines, got ${html.split('\n').length}`);
    // Inlines CSS custom properties directly inside <style>
    assert.match(html, /:root,\s*:host\s*\{[^}]*--color-bg-canvas:\s*#FAF9F5;/i);
    assert.match(html, /--color-accent:\s*#C86D44;/i);
    // Every swatch-chip carries an explicit inline hex background AND var fallback
    assert.match(
      html,
      /class="swatch-chip"\s+style="background:\s*#FAF9F5;\s*background:\s*var\(--color-bg-canvas,\s*#FAF9F5\);"/i,
    );
    assert.match(
      html,
      /class="swatch-chip"\s+style="background:\s*#C86D44;\s*background:\s*var\(--color-accent,\s*#C86D44\);"/i,
    );
  });

  it('renders dark-project customSpec 00-ue-spec-sheet.html in dark mode with real dark tokens (not #FAFAFA)', async () => {
    const ws = makeTmp('ag-spec-dark-');
    await initUeSpecFromTemplate(PLUGIN_ROOT, ws, {
      templateId: 'custom-blank',
      brandName: 'Obsidian Forge',
      customSpec: {
        styleBrief: 'Atmospheric obsidian fantasy RPG interface with warm amber gold accents.',
        colors: {
          dark: {
            bgCanvas: '#0A0D14',
            bgSurface: '#141925',
            textPrimary: '#F4F1EA',
            accent: '#E89B4F',
            arcaneGlow: '#7C6AF2',
          },
        },
      },
    });

    assert.equal(
      isDarkFirstSpec(
        { styleBrief: 'Custom', colors: { light: { bgCanvas: '#0A0D14' }, dark: {} } },
        { colors: { light: { bgCanvas: '#0A0D14' } } },
      ),
      true,
    );

    const html = readFileSync(join(ws, '.design', 'boards', '00-ue-spec-sheet.html'), 'utf8');
    assert.match(html, /<html lang="en" data-surface-mode="dark">/);
    assert.match(html, /<body data-surface-mode="dark">/);
    assert.match(html, /background:\s*#0A0D14;/i);
    assert.match(html, /--color-arcane-glow:\s*#7C6AF2;/i);
    // Must render active dark swatch chips using the real dark tokens, NOT #FAFAFA custom-blank light defaults
    assert.match(
      html,
      /class="swatch-chip"\s+style="background:\s*#0A0D14;\s*background:\s*var\(--color-bg-canvas,\s*#0A0D14\);"/i,
    );
    assert.match(
      html,
      /class="swatch-chip"\s+style="background:\s*#E89B4F;\s*background:\s*var\(--color-accent,\s*#E89B4F\);"/i,
    );
    assert.doesNotMatch(
      html,
      /class="swatch-chip"\s+style="background:\s*#FAFAFA;/i,
      'Dark-first spec sheet must not display #FAFAFA custom-blank light bg as the active canvas swatch',
    );
  });
});

describe('Fix 2B & Fix 3: Auto-Compiled Standalone Previews & Neutral Default Active Packs', () => {
  it('defaults design_open_canvas({}) to activePacks: [] and infers platform packs when requested', async () => {
    assert.deepEqual(inferDefaultPacksForPlatform(undefined), []);
    assert.deepEqual(inferDefaultPacksForPlatform('web'), ['web@wcag2.2']);
    assert.deepEqual(inferDefaultPacksForPlatform('android'), ['android-m3@expressive']);
    assert.deepEqual(inferDefaultPacksForPlatform('miniprogram'), ['miniprogram@wechat']);
    assert.deepEqual(inferDefaultPacksForPlatform('game'), ['game-ui']);
    assert.deepEqual(inferDefaultPacksForPlatform('ios'), ['apple-ios@26-liquid-glass']);

    // Empty {} workspace must NOT force apple-ios@26-liquid-glass
    const wsEmpty = makeTmp('ag-open-empty-');
    const serverEmpty = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: wsEmpty });
    const openEmpty = (await serverEmpty.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'design_open_canvas', arguments: {} },
    })) as { result: { structuredContent: { manifest: { activePacks: string[] } } } };
    assert.deepEqual(openEmpty.result.structuredContent.manifest.activePacks, []);

    // Platform-specific launch infers matching pack
    const wsWeb = makeTmp('ag-open-web-');
    const serverWeb = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: wsWeb });
    const openWeb = (await serverWeb.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'design_open_canvas', arguments: { platform: 'web' } },
    })) as { result: { structuredContent: { manifest: { activePacks: string[] } } } };
    assert.deepEqual(openWeb.result.structuredContent.manifest.activePacks, ['web@wcag2.2']);
  });

  it('auto-compiles 100% self-contained .design/previews/<id>.html on upsert, patch, and init_spec', async () => {
    const ws = makeTmp('ag-preview-compile-');
    const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: ws });

    // 1. init_spec_from_template writes preview for 00-ue-spec-sheet
    const initRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'design_init_spec_from_template',
        arguments: {
          templateId: 'miniprogram',
          brandName: 'Morning Roast',
          brandAccent: '#8C4A27',
        },
      },
    })) as { result: { structuredContent: { previewFile?: string; specBoardId?: string } } };

    assert.equal(initRes.result.structuredContent.previewFile, '.design/previews/00-ue-spec-sheet.html');
    assert.ok(existsSync(join(ws, '.design', 'previews', '00-ue-spec-sheet.html')));

    // 2. Add a local image asset and a reusable <ag-part> component
    const assetsDir = join(ws, '.design', 'assets');
    mkdirSync(assetsDir, { recursive: true });
    // Minimal 1x1 PNG bytes
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=',
      'base64',
    );
    writeFileSync(join(assetsDir, 'latte-hero.png'), tinyPng);

    await server.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'design_upsert_component',
        arguments: {
          name: 'coffee-badge',
          html: '<span class="coffee-badge">Single Origin</span>',
          css: '.coffee-badge { background: #F3E8DD; color: #5C2E14; padding: 4px 10px; border-radius: 999px; }',
        },
      },
    });

    // 3. Upsert a 4-layer MiniProgram board with <ag-miniprogram-frame>, <ag-part>, ../assets/, css, and ESM logicJs
    const upsertRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'design_upsert_board',
        arguments: {
          id: '01-roast-home',
          label: '01 Roast Home',
          platform: 'miniprogram',
          dominantBg: '#FAF9F5',
          html: [
            '<ag-miniprogram-frame preset="wechat-375" title="Morning Roast">',
            '  <main class="roast-page" data-ue-id="roast-main">',
            '    <img src="../assets/latte-hero.png" alt="Oat Latte" class="hero-img" />',
            '    <ag-part src="coffee-badge"></ag-part>',
            '    <button type="button" data-action="order" data-ue-id="btn-order">Order Now</button>',
            '  </main>',
            '</ag-miniprogram-frame>',
          ].join('\n'),
          css: '.roast-page { background: var(--color-bg-canvas, #FAF9F5); padding: 16px; } .hero-img { width: 100%; border-radius: 16px; }',
          logicJs: 'export function init() { onAction("order", (_e, btn) => { btn.textContent = "Added"; }); } init();',
        },
      },
    })) as { result: { structuredContent: { previewFile?: string } } };

    assert.equal(upsertRes.result.structuredContent.previewFile, '.design/previews/01-roast-home.html');
    const previewPath = join(ws, '.design', 'previews', '01-roast-home.html');
    assert.ok(existsSync(previewPath), 'Standalone preview file must be written on upsert');

    const previewHtml = readFileSync(previewPath, 'utf8');
    // Light board preserves light surface mode
    assert.match(previewHtml, /<html lang="en" data-surface-mode="light"/);
    // Inlines tokens.css, component CSS, and board CSS
    assert.match(previewHtml, /--color-accent:\s*#8C4A27;/i);
    assert.match(previewHtml, /\.coffee-badge\s*\{/);
    assert.match(previewHtml, /\.roast-page\s*\{/);
    // Expands <ag-part>
    assert.match(previewHtml, /Single Origin/);
    assert.doesNotMatch(previewHtml, /<ag-part\b/i);
    // Inlines ../assets/latte-hero.png as data URI
    assert.match(previewHtml, /data:image\/png;base64,/);
    // Inlines <ag-miniprogram-frame> starter JS so custom element renders in raw HTML preview
    assert.match(previewHtml, /customElements\.define\('ag-miniprogram-frame'/);
    // Inlines sanitized logicJs (no raw ESM export syntax error)
    assert.match(previewHtml, /onAction\("order"/);
    assert.doesNotMatch(previewHtml, /^\s*export\s+function\b/m);

    // 4. Surgical patch refreshes .design/previews/01-roast-home.html
    const patchRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'design_patch_board',
        arguments: {
          boardId: '01-roast-home',
          textPatch: { ueId: 'btn-order', text: 'Brew Now' },
        },
      },
    })) as { result: { structuredContent: { previewFile?: string } } };

    assert.equal(patchRes.result.structuredContent.previewFile, '.design/previews/01-roast-home.html');
    const updatedPreview = readFileSync(previewPath, 'utf8');
    assert.match(updatedPreview, /Brew Now/);

    // 5. Verify >128 KiB chunked assets AND bare "assets/..." + CSS url(...) resolve cleanly in both previews and CDP probes
    const bigPng = Buffer.alloc(150 * 1024, 0x42);
    writeFileSync(join(ws, '.design', 'assets', 'harbor-big.png'), bigPng);
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: {
        name: 'design_upsert_board',
        arguments: {
          id: '02-game-big-art',
          label: '02 Game Big Art',
          platform: 'ios',
          dominantBg: '#F6EFE2',
          html: '<main class="bg-stage"><img src="assets/harbor-big.png" alt="Harbor" /></main>',
          css: '.bg-stage { background-image: url("../assets/harbor-big.png"); min-height: 400px; }',
        },
      },
    });
    const gamePreview = readFileSync(join(ws, '.design', 'previews', '02-game-big-art.html'), 'utf8');
    assert.match(gamePreview, /src="data:image\/png;base64,/);
    assert.match(gamePreview, /url\("data:image\/png;base64,/);

    const { inlineLocalAssetsForCdpProbe } = await import('../src/eval/index.ts');
    const probeInlined = inlineLocalAssetsForCdpProbe(
      join(ws, '.design'),
      '<style>.s{background:url("assets/harbor-big.png")}</style><img src="" data-ag-asset="assets/harbor-big.png" />',
    );
    assert.match(probeInlined, /src="data:image\/png;base64,/);
    assert.match(probeInlined, /url\("data:image\/png;base64,/);
  });

  it('maps :host and :host(...) selectors onto Light DOM .ag-board-root in compiler, standalone previews, and standalone-html exports', async () => {
    const { rewriteCssForShadowDom, expandHostSelectorsForLightDom } = await import('../src/compiler/index.ts');
    const { scopeBoardCssForStandalone } = await import('../src/export/standalone-html.ts');

    // 1. Unit checks on rewriteCssForShadowDom
    const bareHost = rewriteCssForShadowDom(':host { --ds-bg: #111112; --ds-ink: #F4F4F5; }');
    assert.equal(bareHost, ':host, .ag-board-root { --ds-bg: #111112; --ds-ink: #F4F4F5; }');

    // Idempotent when already paired or combined with :root
    assert.equal(
      rewriteCssForShadowDom(':host, .ag-board-root { --a: 1; }'),
      ':host, .ag-board-root { --a: 1; }',
    );
    assert.equal(
      rewriteCssForShadowDom(':host, :root { --a: 1; }'),
      ':host, .ag-board-root { --a: 1; }',
    );

    // Functional :host(...) and single-line @layer blocks
    const scopedHost = rewriteCssForShadowDom(
      '@layer board { :host([data-board-id="hero"]) { --accent: #3B82F6; } :host(.dark) .title { color: #fff; } }',
    );
    assert.match(scopedHost, /:host\(\[data-board-id="hero"\]\), \.ag-board-root\[data-board-id="hero"\]/);
    assert.match(scopedHost, /:host\(\.dark\) \.title, \.ag-board-root\.dark \.title/);

    // Preserves :host-context(...) and string literals inside declarations
    const untouched = rewriteCssForShadowDom(':host-context(.dark) .x { content: ":host"; }');
    assert.equal(untouched, ':host-context(.dark) .x { content: ":host"; }');

    // Light DOM expander handles tweaks.css :host([data-board-id="..."]) cleanly
    const expandedTweaks = expandHostSelectorsForLightDom(
      '@layer tweaks {\n  :host([data-board-id="03-host-only"]) {\n    --gap: 20px;\n  }\n}\n',
    );
    assert.match(expandedTweaks, /\.ag-board-root\[data-board-id="03-host-only"\]/);

    // 2. End-to-end standalone preview (.design/previews/<id>.html) for a :host-only dark board + board-scoped tweak
    const ws = makeTmp('ag-host-preview-');
    const server = createDesignMcpServer({
      pluginRoot: PLUGIN_ROOT,
      defaultWorkspaceRoot: ws,
    });

    await server.handleMessage({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'design_upsert_board',
        arguments: {
          id: '03-host-only',
          label: 'Host-Only Dark Board',
          platform: 'web',
          dominantBg: '#111112',
          html: '<main class="panel" data-surface-mode="dark" data-ue-id="panel"><h1>Hello Dark</h1></main>',
          css: ':host { --ds-bg: #111112; --ds-ink: #F4F4F5; } .panel { background: var(--ds-bg); color: var(--ds-ink); }',
        },
      },
    });

    // Write a board-scoped tweak and recompile preview via writeStandaloneBoardPreview
    writeFileSync(
      join(ws, '.design', 'tweaks.json'),
      JSON.stringify({
        schemaVersion: 1,
        rev: 2,
        controls: [
          {
            id: 'accent',
            label: 'Accent',
            type: 'color',
            cssVar: '--ds-accent',
            value: '#3B82F6',
            boardScope: '03-host-only',
          },
        ],
      }),
    );

    const { compileStandaloneBoardPreviewHtml } = await import('../src/export/board-preview.ts');
    const { html: previewHtml } = compileStandaloneBoardPreviewHtml(ws, '03-host-only', {
      pluginRoot: PLUGIN_ROOT,
    });
    assert.match(previewHtml, /:host,\s*\.ag-board-root\s*\{\s*--ds-bg:\s*#111112;/);
    assert.match(previewHtml, /\.ag-board-root\[data-board-id="03-host-only"\]/);

    // 3. Multi-board standalone-html CSS scoping maps :host, :host(...), and .ag-board-root onto .agy-board[data-board-id="..."]
    const scopedStandalone = scopeBoardCssForStandalone(
      ':host { --ds-bg: #111; } :host([data-surface-mode="dark"]) .panel { color: #fff; } .ag-board-root { padding: 8px; }',
      '03-host-only',
    );
    assert.match(scopedStandalone, /\.agy-board\[data-board-id="03-host-only"\]\s*\{\s*--ds-bg:\s*#111;/);
    assert.match(scopedStandalone, /\.agy-board\[data-board-id="03-host-only"\]\[data-surface-mode="dark"\] \.panel/);
    assert.doesNotMatch(scopedStandalone, /\.agy-board\[data-board-id="03-host-only"\]\s+:host/);
  });
});
