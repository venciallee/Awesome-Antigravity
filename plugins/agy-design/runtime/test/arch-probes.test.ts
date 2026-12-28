import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkArchitectureSeparation,
  runStaticProbesForBoard,
} from '../src/eval/static-probes.ts';
import type { BoardEntry } from '../src/types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(__dirname, '../../evals/fixtures');

function makeBoard(overrides: Partial<BoardEntry> = {}): BoardEntry {
  return {
    id: 'home-screen',
    label: 'Home Screen',
    file: 'boards/home-screen.html',
    platform: 'web',
    renderMode: 'shadow-static',
    x: 0,
    y: 0,
    w: 1440,
    h: 900,
    contentHash: 'abc123def456',
    ...overrides,
  };
}

test('ARCH-UI-LOGIC-01: clean pure declarative HTML with data-action & data-ue-id passes', () => {
  const html = `
    <style>
      .card { background: var(--color-surface); padding: var(--space-4); border-radius: var(--radius-md); }
    </style>
    <main data-ue-id="root-home">
      <header data-ue-id="hdr-home"><h1>Dashboard</h1></header>
      <section data-ue-id="sec-actions" class="card">
        <button data-ue-id="btn-save" data-action="save-draft" type="button">Save Draft</button>
        <input data-ue-id="inp-search" data-action="filter-items" type="search" />
      </section>
      <script type="application/json" id="mock-data">{"items": [1, 2, 3]}</script>
    </main>
  `;
  const findings = checkArchitectureSeparation(makeBoard(), html, html);
  assert.equal(findings.filter((f) => f.id === 'ARCH-UI-LOGIC-01').length, 0);
  assert.equal(findings.filter((f) => f.id === 'ARCH-COMP-MOD-01').length, 0);
});

test('ARCH-UI-LOGIC-01: flags inline <script> exceeding 10 non-empty lines as P1', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `const step${i} = ${i} * 2;`).join('\n');
  const html = `
    <main data-ue-id="root-1">
      <button data-ue-id="btn-1" data-action="run">Run</button>
    </main>
    <script>
      ${lines}
    </script>
  `;
  const result = runStaticProbesForBoard({ board: makeBoard(), html, rawSource: html });
  const hit = result.findings.find((f) => f.id === 'ARCH-UI-LOGIC-01');
  assert.ok(hit, 'Expected ARCH-UI-LOGIC-01 finding');
  assert.equal(hit.severity, 'P1');
  assert.match(hit.message, /non-empty lines/i);
});

test('ARCH-UI-LOGIC-01: flags short inline <script> containing state/fetch/DOM mutation as P1', () => {
  const html = `
    <main data-ue-id="root-2">
      <button data-ue-id="btn-sync" data-action="sync">Sync</button>
    </main>
    <script>
      const btn = document.querySelector('[data-action="sync"]');
      btn?.addEventListener('click', () => fetch('/api/sync'));
    </script>
  `;
  const findings = checkArchitectureSeparation(makeBoard(), html, html);
  const hit = findings.find((f) => f.id === 'ARCH-UI-LOGIC-01');
  assert.ok(hit, 'Expected ARCH-UI-LOGIC-01 finding for DOM/fetch script');
  assert.equal(hit.severity, 'P1');
  assert.match(hit.message, /state\/fetch\/DOM mutation/i);
});

test('ARCH-UI-LOGIC-01: flags inline DOM event handler attributes (onclick, oninput, onchange, onsubmit) as P1', () => {
  const html = `
    <main data-ue-id="root-3">
      <form data-ue-id="frm-1" onsubmit="return handleSubmit(event)">
        <input data-ue-id="inp-1" oninput="updateQuery(this.value)" onchange="commitQuery()" />
        <button data-ue-id="btn-go" onclick="submitNow()">Go</button>
      </form>
    </main>
  `;
  const findings = checkArchitectureSeparation(makeBoard(), html, html);
  const hit = findings.find((f) => f.id === 'ARCH-UI-LOGIC-01');
  assert.ok(hit, 'Expected ARCH-UI-LOGIC-01 finding for inline event handlers');
  assert.equal(hit.severity, 'P1');
  assert.match(hit.message, /onchange/);
  assert.match(hit.message, /onclick/);
  assert.match(hit.message, /oninput/);
  assert.match(hit.message, /onsubmit/);
});

test('ARCH-UI-LOGIC-01: ignores commented-out scripts and handlers', () => {
  const html = `
    <!-- <button onclick="legacy()">Old</button> <script>document.querySelector('#x').innerHTML = 'y';</script> -->
    <main data-ue-id="root-clean">
      <button data-ue-id="btn-clean" data-action="open-modal">Open</button>
    </main>
  `;
  const findings = checkArchitectureSeparation(makeBoard(), html, html);
  assert.equal(findings.filter((f) => f.id === 'ARCH-UI-LOGIC-01').length, 0);
});

test('ARCH-COMP-MOD-01: flags > 40 lines of inline <style> without var(--*) tokens as P2 advisory', () => {
  const rawRules = Array.from({ length: 45 }, (_, i) => `.row-${i} { color: #18181b; padding: 8px; }`).join('\n');
  const html = `
    <style>
      ${rawRules}
    </style>
    <main data-ue-id="root-style"><section data-ue-id="s1">Hello</section></main>
  `;
  const findings = checkArchitectureSeparation(makeBoard(), html, html);
  const hit = findings.find((f) => f.id === 'ARCH-COMP-MOD-01');
  assert.ok(hit, 'Expected ARCH-COMP-MOD-01 finding for > 40 lines of raw inline <style>');
  assert.equal(hit.severity, 'P2');
  assert.match(hit.message, /without var\(--\*\) token usage/);
});

test('ARCH-COMP-MOD-01: passes > 40 lines of inline <style> when var(--*) tokens are used', () => {
  const tokenizedRules = Array.from(
    { length: 45 },
    (_, i) => `.row-${i} { color: var(--color-ink); padding: var(--space-2); }`,
  ).join('\n');
  const html = `
    <style>
      ${tokenizedRules}
    </style>
    <main data-ue-id="root-tok"><section data-ue-id="s1">Tokenized</section></main>
  `;
  const findings = checkArchitectureSeparation(makeBoard(), html, html);
  assert.equal(findings.filter((f) => f.id === 'ARCH-COMP-MOD-01').length, 0);
});

test('ARCH-COMP-MOD-01: flags > 500-line board without <ag-part> or external cssFile, passes when modularized', () => {
  const repeatedRows = Array.from(
    { length: 510 },
    (_, i) => `  <div data-ue-id="r-${i}">Row ${i}</div>`,
  ).join('\n');
  const monolithicHtml = `<main data-ue-id="root-big">\n${repeatedRows}\n</main>`;

  const monoFindings = checkArchitectureSeparation(makeBoard(), monolithicHtml, monolithicHtml);
  const hit = monoFindings.find((f) => f.id === 'ARCH-COMP-MOD-01');
  assert.ok(hit, 'Expected ARCH-COMP-MOD-01 on 510-line monolithic board');
  assert.equal(hit.severity, 'P2');
  assert.match(hit.message, /> 500/);

  // Modularized via <ag-part>
  const withPartHtml = `<main data-ue-id="root-big"><ag-part name="nav-bar"></ag-part>\n${repeatedRows}\n</main>`;
  const partFindings = checkArchitectureSeparation(makeBoard(), withPartHtml, withPartHtml);
  assert.equal(partFindings.filter((f) => f.id === 'ARCH-COMP-MOD-01').length, 0);

  // Modularized via external cssFile metadata on board entry
  const boardWithCss = makeBoard() as BoardEntry & { cssFile?: string };
  boardWithCss.cssFile = 'boards/home-screen.css';
  const cssFileFindings = checkArchitectureSeparation(boardWithCss, monolithicHtml, monolithicHtml);
  assert.equal(cssFileFindings.filter((f) => f.id === 'ARCH-COMP-MOD-01').length, 0);
});

test('ARCH-UI-LOGIC-01: zero false positives across all 18 Gold benchmark fixtures', () => {
  const goldFiles = readdirSync(fixturesDir)
    .filter((f) => f.startsWith('gold-') && f.endsWith('.html'))
    .sort();
  assert.equal(goldFiles.length, 18, 'Expected 18 Gold benchmark fixtures');

  for (const file of goldFiles) {
    const html = readFileSync(join(fixturesDir, file), 'utf8');
    const board = makeBoard({ id: file.replace(/\.html$/, ''), file: `boards/${file}` });
    const findings = checkArchitectureSeparation(board, html, html);
    const p0OrP1 = findings.filter((f) => f.severity === 'P0' || f.severity === 'P1');
    assert.equal(
      p0OrP1.length,
      0,
      `Gold fixture ${file} must have 0 P0/P1 architecture findings, got: ${JSON.stringify(p0OrP1)}`,
    );
  }
});
