/**
 * Engineering Delivery Pack builders for AGY Design Handoff:
 *   - PR-sized Agent execution prompt DAG (`prompts/00-read-first.md`, `01-design-package.md`, `02+`)
 *   - Incremental sync manifest & pre-written commit/PR copy (`.design-delta/`)
 *   - Retired board tombstones & deprecation map (`RETIRED.md` + lightweight redirect cards)
 *   - Board catalog (`BOARDS.md`) & zero-CDN offline browseable gallery (`index.html`)
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { HandoffBoard, HandoffComponent, HandoffFlowEdge } from './handoff.ts';
import { escapeXml } from './pptx-ooxml.ts';

export interface RetiredBoardInfo {
  id: string;
  title: string;
  platform: string;
  supersededBy?: string;
  retiredAt?: string;
  note?: string;
}

export interface PrPromptSummary {
  number: string;
  file: string;
  branch: string;
  title: string;
  dependsOn: string[];
  boardIds: string[];
}

function slugifyId(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'screen';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function buildTombstoneHtml(retired: RetiredBoardInfo): string {
  const replacement = retired.supersededBy?.trim();
  const title = `${retired.title} (Retired)`;
  const targetLink = replacement ? `./${encodeURIComponent(replacement)}.html` : null;
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8"/>',
    '  <meta name="viewport" content="width=device-width, initial-scale=1"/>',
    `  <title>${escapeXml(title)}</title>`,
    '  <style>',
    '    :root { color-scheme: light dark; --bg: #F4F5F7; --card: #FFFFFF; --fg: #141413; --muted: #5E6066; --border: rgba(12,13,16,0.12); --accent: #2563EB; }',
    '    @media (prefers-color-scheme: dark) { :root { --bg: #0B0C0E; --card: #151619; --fg: #F4F5F6; --muted: #8B8D93; --border: rgba(255,255,255,0.12); --accent: #60A5FA; } }',
    '    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 24px; box-sizing: border-box; }',
    '    .tombstone { max-width: 520px; width: 100%; background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 24px; }',
    '    .badge { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); margin-bottom: 8px; }',
    '    h1 { margin: 0 0 8px; font-size: 20px; }',
    '    p { margin: 6px 0; color: var(--muted); }',
    '    a { color: var(--accent); font-weight: 600; text-decoration: none; }',
    '    a:hover { text-decoration: underline; }',
    '    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }',
    '  </style>',
    '</head>',
    `<body data-board-id="${escapeXml(retired.id)}" data-board-retired="true"${replacement ? ` data-superseded-by="${escapeXml(replacement)}"` : ''}>`,
    '  <main class="tombstone">',
    '    <div class="badge">Retired Board</div>',
    `    <h1><code>${escapeXml(retired.id)}</code> is no longer active</h1>`,
    replacement
      ? `    <p>Replaced by <a href="${targetLink}"><code>${escapeXml(replacement)}</code></a>. Follow the active board and <code>STANDARD.md</code> instead.</p>`
      : '    <p>This board was archived. Follow active boards in <code>BOARDS.md</code> and <code>STANDARD.md</code> instead.</p>',
    ...(retired.note ? [`    <p>Note: ${escapeXml(retired.note)}</p>`] : []),
    ...(retired.retiredAt ? [`    <p>Retired at: <code>${escapeXml(retired.retiredAt)}</code></p>`] : []),
    '  </main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

export function buildRetiredMd(retiredBoards: readonly RetiredBoardInfo[]): string {
  const lines: string[] = [
    '# Retired Boards',
    '',
    'Only active boards in `BOARDS.md` and rules in `STANDARD.md` apply. When a board and `STANDARD.md` disagree, `STANDARD.md` wins.',
    '',
  ];
  if (retiredBoards.length === 0) {
    lines.push('No retired or superseded boards in this handoff delivery.', '');
    return lines.join('\n');
  }
  lines.push(
    'Retired boards remain as lightweight tombstone files (`views/<id>.html`) so existing links and code comments always point to their replacement instead of silently failing.',
    '',
    '| Retired Board | Platform | Replaced By | Retired At | Note |',
    '|---|---|---|---|---|',
  );
  for (const r of retiredBoards) {
    lines.push(
      `| \`${r.id}\` | ${r.platform} | ${r.supersededBy ? `\`${r.supersededBy}\`` : 'archived'} | ${r.retiredAt ?? '-'} | ${r.note ?? '-'} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

export function buildBoardsCatalogMd(
  boards: readonly HandoffBoard[],
  retiredBoards: readonly RetiredBoardInfo[],
): string {
  const lines: string[] = [
    '# Boards Catalog',
    '',
    `Active boards: **${boards.length}** · Retired tombstones: **${retiredBoards.length}**`,
    '',
    'Browse visually offline in `index.html`. Read `STANDARD.md` before implementing any screen.',
    '',
    '## Active Boards',
    '',
    '| Board ID | Title | Platform | Status | Viewport | View |',
    '|---|---|---|---|---|---|',
  ];
  for (const b of boards) {
    lines.push(
      `| \`${b.id}\` | ${b.title} | ${b.platform} | ${b.status ?? 'draft'} | ${b.widthPx}x${b.heightPx} | \`views/${b.id}.html\` |`,
    );
  }
  if (retiredBoards.length > 0) {
    lines.push('', '## Retired Boards (Tombstones)', '');
    lines.push('| Board ID | Title | Platform | Replaced By | Tombstone |');
    lines.push('|---|---|---|---|---|');
    for (const r of retiredBoards) {
      lines.push(
        `| \`${r.id}\` | ${r.title} | ${r.platform} | ${r.supersededBy ? `\`${r.supersededBy}\`` : 'archived'} | \`views/${r.id}.html\` |`,
      );
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function buildOfflineGalleryIndexHtml(opts: {
  projectName: string;
  boards: readonly HandoffBoard[];
  retiredBoards: readonly RetiredBoardInfo[];
  screenshotsByBoardId: ReadonlyMap<string, string>;
}): string {
  const groups = new Map<string, HandoffBoard[]>();
  for (const b of opts.boards) {
    const key = b.platform || 'other';
    const arr = groups.get(key) ?? [];
    arr.push(b);
    groups.set(key, arr);
  }

  const sectionsHtml: string[] = [];
  for (const [platform, list] of groups.entries()) {
    const cards = list
      .map((b) => {
        const shot = opts.screenshotsByBoardId.get(b.id);
        const aspect = `${b.widthPx} / ${b.heightPx}`;
        const preview = shot
          ? `<img loading="lazy" src="${escapeXml(shot)}" alt="${escapeXml(b.title)}" />`
          : `<div class="placeholder" style="aspect-ratio: ${aspect}"><span>${escapeXml(b.title)}</span><small>${b.widthPx}×${b.heightPx}</small></div>`;
        return [
          `      <a class="card" href="views/${encodeURIComponent(b.id)}.html">`,
          `        <div class="thumb">${preview}</div>`,
          `        <span class="title">${escapeXml(b.title)}</span>`,
          `        <span class="meta"><code>${escapeXml(b.id)}</code> · ${escapeXml(b.status ?? 'draft')} · ${b.widthPx}×${b.heightPx}</span>`,
          '      </a>',
        ].join('\n');
      })
      .join('\n');
    sectionsHtml.push(
      `  <section>\n    <h2>${escapeXml(platform)} (${list.length})</h2>\n    <div class="grid">\n${cards}\n    </div>\n  </section>`,
    );
  }

  const retiredHtml =
    opts.retiredBoards.length > 0
      ? `  <section>\n    <h2>Retired Tombstones (${opts.retiredBoards.length})</h2>\n    <ul class="retired-list">\n${opts.retiredBoards
          .map(
            (r) =>
              `      <li><a href="views/${encodeURIComponent(r.id)}.html"><code>${escapeXml(r.id)}</code></a>${r.supersededBy ? ` → <code>${escapeXml(r.supersededBy)}</code>` : ' (archived)'}</li>`,
          )
          .join('\n')}\n    </ul>\n  </section>`
      : '';

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8"/>',
    '  <meta name="viewport" content="width=device-width, initial-scale=1"/>',
    `  <title>${escapeXml(opts.projectName)} · UE Gallery</title>`,
    '  <style>',
    '    :root { color-scheme: light dark; --bg: #F4F5F7; --fg: #141413; --sec: #5E6066; --card: #FFFFFF; --hair: rgba(12,13,16,0.09); --accent: #2563EB; }',
    '    @media (prefers-color-scheme: dark) { :root { --bg: #08090A; --fg: #F4F5F6; --sec: #8B8D93; --card: #131416; --hair: rgba(255,255,255,0.1); --accent: #60A5FA; } }',
    '    * { box-sizing: border-box; }',
    '    body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }',
    '    header { padding: 28px 32px 16px; border-bottom: 1px solid var(--hair); }',
    '    h1 { margin: 0; font-size: 24px; letter-spacing: -0.02em; }',
    '    .links { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 14px; font-size: 13px; color: var(--sec); }',
    '    .links a { color: var(--accent); text-decoration: none; font-weight: 500; }',
    '    .links a:hover { text-decoration: underline; }',
    '    section { padding: 20px 32px; }',
    '    h2 { margin: 0 0 14px; font-size: 15px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--sec); }',
    '    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 18px; }',
    '    .card { text-decoration: none; color: inherit; display: flex; flex-direction: column; gap: 6px; }',
    '    .thumb { background: var(--card); border: 1px solid var(--hair); border-radius: 12px; overflow: hidden; }',
    '    .thumb img { width: 100%; height: auto; display: block; }',
    '    .placeholder { min-height: 160px; max-height: 260px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; padding: 16px; text-align: center; color: var(--sec); }',
    '    .placeholder span { color: var(--fg); font-weight: 600; }',
    '    .title { font-size: 14px; font-weight: 600; }',
    '    .meta { font-size: 12px; color: var(--sec); }',
    '    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }',
    '    .retired-list { margin: 0; padding-left: 18px; color: var(--sec); }',
    '    .retired-list a { color: var(--accent); text-decoration: none; }',
    '  </style>',
    '</head>',
    '<body>',
    '  <header>',
    `    <h1>${escapeXml(opts.projectName)} · UE Delivery Gallery</h1>`,
    '    <div class="links">',
    '      <a href="STANDARD.md">STANDARD.md</a>',
    '      <a href="HANDOFF.md">HANDOFF.md</a>',
    '      <a href="BOARDS.md">BOARDS.md</a>',
    '      <a href="RETIRED.md">RETIRED.md</a>',
    '      <a href="prompts/00-read-first.md">prompts/00-read-first.md</a>',
    '    </div>',
    '  </header>',
    ...sectionsHtml,
    ...(retiredHtml ? [retiredHtml] : []),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

export function writePrPromptPack(opts: {
  outDir: string;
  projectName: string;
  boards: readonly HandoffBoard[];
  components: ReadonlyArray<{ name: string; html: string; css: string }>;
  flows: readonly HandoffFlowEdge[];
  retiredBoards: readonly RetiredBoardInfo[];
  exportedControllers: readonly string[];
}): PrPromptSummary[] {
  const promptsDir = join(opts.outDir, 'prompts');
  mkdirSync(promptsDir, { recursive: true });

  const summaries: PrPromptSummary[] = [];

  // PR 01: Design package + CI gates (zero UI change)
  const pr01File = 'prompts/01-design-package.md';
  summaries.push({
    number: '01',
    file: pr01File,
    branch: 'docs/01-design-package',
    title: 'docs(ue): land UE spec, generated constants, and CI ratchet checks',
    dependsOn: [],
    boardIds: opts.boards.map((b) => b.id),
  });

  // PR 02: Tokens & shared components
  const pr02File = 'prompts/02-tokens-and-components.md';
  summaries.push({
    number: '02',
    file: pr02File,
    branch: 'ux/02-tokens-and-components',
    title: 'ux(design-system): wire generated DesignSpec tokens and canonical components',
    dependsOn: ['01'],
    boardIds: [],
  });

  // PR 03+: Screen implementation PRs (1 per board up to 10; grouped by platform if > 10)
  const screenGroups: Array<{ slug: string; title: string; boards: HandoffBoard[] }> = [];
  if (opts.boards.length <= 10) {
    for (const b of opts.boards) {
      screenGroups.push({ slug: slugifyId(b.id), title: b.title, boards: [b] });
    }
  } else {
    const byPlatform = new Map<string, HandoffBoard[]>();
    for (const b of opts.boards) {
      const k = b.platform || 'screens';
      const arr = byPlatform.get(k) ?? [];
      arr.push(b);
      byPlatform.set(k, arr);
    }
    for (const [plat, list] of byPlatform.entries()) {
      screenGroups.push({
        slug: slugifyId(`${plat}-screens`),
        title: `${plat} screens (${list.length})`,
        boards: list,
      });
    }
  }

  const retiredByReplacement = new Map<string, string[]>();
  for (const r of opts.retiredBoards) {
    if (r.supersededBy) {
      const arr = retiredByReplacement.get(r.supersededBy) ?? [];
      arr.push(r.id);
      retiredByReplacement.set(r.supersededBy, arr);
    }
  }

  let prNum = 3;
  for (const grp of screenGroups) {
    const numStr = pad2(prNum++);
    const file = `prompts/${numStr}-${grp.slug}.md`;
    const branch = `ux/${numStr}-${grp.slug}`;
    const prTitle = `ux(${grp.slug}): implement ${grp.title}`;
    const boardIds = grp.boards.map((b) => b.id);
    summaries.push({
      number: numStr,
      file,
      branch,
      title: prTitle,
      dependsOn: ['01', '02'],
      boardIds,
    });

    const replacedList = Array.from(
      new Set(boardIds.flatMap((id) => retiredByReplacement.get(id) ?? [])),
    );
    const relevantFlows = opts.flows.filter(
      (f) => boardIds.includes(f.fromBoard) || (f.toBoard ? boardIds.includes(f.toBoard) : false),
    );

    const lines = [
      `# ${numStr} — ${grp.title}`,
      '',
      `**One PR.** Branch \`${branch}\`, title \`${prTitle}\`. Depends on: PR 01, PR 02.`,
      '',
      'Read [`00-read-first.md`](00-read-first.md) and `STANDARD.md` before changing any code.',
      '',
      '## Boards',
      '',
      '| Build this | Replaces |',
      '|---|---|',
      `| ${boardIds.map((id) => `\`views/${id}.html\``).join(', ')} | ${replacedList.length > 0 ? replacedList.map((id) => `\`${id}\` (retired)`).join(', ') : 'None'} |`,
      '',
      '## What changes',
      '',
      ...grp.boards.map((b) => {
        const hasCtrl = opts.exportedControllers.includes(`logic/${b.id}.controller.js`);
        return `- **${b.title}** (\`${b.id}\`, \`${b.platform}\`, \`${b.widthPx}x${b.heightPx}\`): read \`views/${b.id}.html\`, \`views/${b.id}.css\`, \`geometry/${b.id}.map.json\`${hasCtrl ? `, and \`logic/${b.id}.controller.js\`` : ''}.`;
      }),
      '- Bind every color, spacing, corner radius, typography step, wait threshold, and semantic state from `DesignSpec` / `tokens/` — zero raw hex or ad-hoc numbers.',
      ...(opts.components.length > 0
        ? [`- Reuse shared components (${opts.components.map((c) => `\`${c.name}\``).join(', ')}) instead of creating screen-local duplicates.`]
        : []),
      ...(relevantFlows.length > 0
        ? [
            '',
            '### Navigation & Flow Edges',
            ...relevantFlows.map(
              (f) =>
                `- \`${f.fromBoard}\`${f.triggerUeId ? ` (\`${f.triggerUeId}\`)` : ''} --[${f.event ?? 'tap'} / ${f.transition ?? 'push'}]--> \`${f.toBoard ?? f.branches?.map((br) => br.toBoard).join(', ') ?? '-'}\``,
            ),
          ]
        : []),
      '',
      "## When it isn't the usual case",
      '',
      '| Condition | Required behavior |',
      '|---|---|',
      '| **Offline** | Keep cached data visible; mark only actions needing connectivity in-place. Never block the whole screen |',
      "| **Failed** | State what couldn't happen, why, and a Retry button inline; restore previous input/state |",
      '| **Empty** | One line stating what will appear here, one line stating how it gets here, and one primary action |',
      '| **Loading** | Under 300 ms show nothing; then skeleton (list) or ring (single action) held >= 500 ms; explain at 2 s; offer Cancel/Retry at 10 s |',
      '| **Large text** | Support up to 200% Dynamic Type / font scale: rows grow, multi-column collapses cleanly, zero clipping |',
      '| **Reduce Motion** | Replace spatial motion with <= 200 ms fade or instant transition |',
      '',
      '## Tests',
      '',
      '- Preserve existing accessibility identifiers and test tags unless explicitly renamed.',
      '- Assert layout bounds against `geometry/<id>.map.json` and verify light/dark contrast >= 4.5:1.',
      '- Cover Ideal, Empty, Loading, Offline, and Recoverable Error states.',
      '',
      '## Done when',
      '',
      '- `node scripts/render-ue-spec.mjs --check` passes.',
      '- `node verification/verify-ui-standard.mjs --update` passes (hand-written baseline count only goes down).',
      '- Visual check completed across Light & Dark, Large Text (200%), and Reduce Motion.',
      '',
    ];
    writeFileSync(join(opts.outDir, file), lines.join('\n'), 'utf8');
  }

  // Write PR 01
  const pr01Lines = [
    '# 01 — Land the UE design package and CI checks',
    '',
    '**One PR.** Branch `docs/01-design-package`, title `docs(ue): land UE spec, generated constants, and CI ratchet checks`. Depends on: nothing.',
    '',
    '**What users see:** nothing changes on screen yet. This PR lands the single-source spec, generated platform constants/tests, and ratchet CI checks.',
    '',
    '## Boards',
    '',
    '| Build this | Replaces |',
    '|---|---|',
    `| All active boards in \`BOARDS.md\` (${opts.boards.length}) & \`STANDARD.md\` | ${opts.retiredBoards.length > 0 ? `See \`RETIRED.md\` (${opts.retiredBoards.length} retired tombstones)` : 'None'} |`,
    '',
    '## Apply it',
    '',
    '1. Copy repo-bound files listed in `.design-delta/manifest.json` (`specs/`, `scripts/`, `verification/`, `tokens/`, `STANDARD.md`, `DESIGN.md`). Do **not** copy `prompts/`, `index.html`, or `README.md` into app source trees.',
    '2. Verify single-source derivation and ratchet self-test:',
    '   ```sh',
    '   node scripts/render-ue-spec.mjs --check',
    '   node verification/verify-ui-standard.mjs --self-test',
    '   node verification/verify-ui-standard.mjs --root . --update',
    '   ```',
    '3. Wire both checks into CI (`node scripts/render-ue-spec.mjs --check` and `node verification/verify-ui-standard.mjs --root .`).',
    '',
    "## When it isn't the usual case",
    '',
    '| Condition | Required behavior |',
    '|---|---|',
    '| **Offline / Failed / Empty** | Untouched in PR 01; rules locked in `STANDARD.md` |',
    '| **Large text / Reduce Motion** | Untouched in PR 01; verified in screen PRs |',
    '',
    '## Tests',
    '',
    '- Run generated parity tests (`tokens/DesignSpecTests.swift`, `tokens/DesignSpecTest.kt`, `node --test tokens/design-spec.test.mjs`).',
    '- Confirm editing a number in `specs/ue/ue-spec.json` without running `render-ue-spec.mjs` makes `--check` fail.',
    '',
    '## Done when',
    '',
    '- `node scripts/render-ue-spec.mjs --check` passes in CI.',
    '- `node verification/verify-ui-standard.mjs --root .` passes against the committed baseline.',
    '- Zero visible UI changes in PR 01.',
    '',
  ];
  writeFileSync(join(opts.outDir, pr01File), pr01Lines.join('\n'), 'utf8');

  // Write PR 02
  const pr02Lines = [
    '# 02 — Wire generated tokens and canonical components',
    '',
    '**One PR.** Branch `ux/02-tokens-and-components`, title `ux(design-system): wire generated DesignSpec tokens and canonical components`. Depends on: PR 01.',
    '',
    '## Boards',
    '',
    '| Build this | Replaces |',
    '|---|---|',
    `| \`tokens/\` (${opts.components.length} shared component${opts.components.length === 1 ? '' : 's'} under \`components/\`) | Ad-hoc hardcoded tokens and duplicate screen-local primitives |`,
    '',
    '## What changes',
    '',
    '- Point platform theme layers to `tokens/DesignSpec.swift`, `tokens/DesignSpec.kt`, `tokens/design-spec.ts`, and `tokens/tokens.css`.',
    ...(opts.components.length > 0
      ? opts.components.map((c) => `- Implement canonical component \`${c.name}\` from \`${c.html}\` + \`${c.css}\`.`)
      : ['- Audit existing shared UI primitives against `STANDARD.md` so each purpose has one canonical component.']),
    '',
    "## When it isn't the usual case",
    '',
    '| Condition | Required behavior |',
    '|---|---|',
    '| **Offline / Failed / Empty / Loading** | Shared state card / skeleton / spinner primitives honor `DesignSpec.Wait` thresholds |',
    '| **Large text / Reduce Motion** | Shared components scale up to 200% and obey `prefers-reduced-motion` / platform Reduce Motion |',
    '',
    '## Tests',
    '',
    '- Unit-test `DesignSpec` bindings and component states (default, hover/focus, active, disabled, loading).',
    '',
    '## Done when',
    '',
    '- `node scripts/render-ue-spec.mjs --check` passes.',
    '- `node verification/verify-ui-standard.mjs --root . --update` reduces the hand-written baseline.',
    '',
  ];
  writeFileSync(join(opts.outDir, pr02File), pr02Lines.join('\n'), 'utf8');

  // Write 00-read-first.md
  const readFirstLines = [
    `# Read First — ${opts.projectName} Implementation Playbook`,
    '',
    `${summaries.length} ordered PR briefs. Execute PR 01 first, then PR 02; PRs 03+ have no cross-dependencies unless noted and can run in parallel.`,
    '',
    '## Global Rules',
    '',
    '- **Authority order:** Platform native conventions (HIG / Material 3 / WCAG) > `STANDARD.md` (`specs/ue/ue-spec.json`) > individual board.',
    '- **Single source of truth:** Never hardcode spacing, radii, hex colors, wait timings, semantic state copy, or motion curves. Edit `specs/ue/ue-spec.json` and run `node scripts/render-ue-spec.mjs`.',
    '- **Ratchet invariant:** After every PR, run `node verification/verify-ui-standard.mjs --root . --update`. The hand-written violation count **only goes down**.',
    '- **No duplicate components:** Reuse canonical primitives before creating a new part.',
    '- **Preserve test contracts:** Keep existing accessibility IDs and test tags unless a prompt explicitly renames them.',
    '',
    '## Universal Non-Ideal States',
    '',
    '| State | Standard |',
    '|---|---|',
    '| **Offline** | Keep stored content visible; annotate only actions requiring connectivity in-place |',
    "| **Failed** | Inline `Couldn't ...` + cause + Retry; restore previous state |",
    '| **Empty** | What will appear + how it gets here + primary action |',
    '| **Waiting** | <300 ms nothing; >=300 ms skeleton/ring (hold >=500 ms); 2 s explanation; 10 s Cancel/Retry |',
    '| **Large text** | Clean layout up to 200% font scale with zero unexpected clipping |',
    '| **Reduce Motion** | <=200 ms fade or instant state change; no spatial flights |',
    '',
    '## PR Execution Order (DAG)',
    '',
    '| PR | Prompt | Branch | Depends On |',
    '|---|---|---|---|',
    ...summaries.map(
      (s) =>
        `| ${s.number} | [\`${s.file.replace(/^prompts\//, '')}\`](${s.file.replace(/^prompts\//, '')}) | \`${s.branch}\` | ${s.dependsOn.length > 0 ? s.dependsOn.join(', ') : '—'} |`,
    ),
    '',
  ];
  writeFileSync(join(promptsDir, '00-read-first.md'), readFirstLines.join('\n'), 'utf8');

  return summaries;
}

const HUMAN_ONLY_PREFIXES = ['prompts/', 'README.md', 'BOARDS.md', 'RETIRED.md', 'index.html', '.design-delta/'];

function walkAllFiles(dir: string, baseDir: string = dir): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkAllFiles(full, baseDir));
    } else {
      out.push(relative(baseDir, full).split('\\').join('/'));
    }
  }
  return out;
}

export function writeDesignDeltaLayer(opts: {
  outDir: string;
  projectName: string;
  boardCount: number;
  retiredCount: number;
  componentCount: number;
  tokenCount: number;
  promptCount: number;
}): { manifestPath: string; repoFileCount: number } {
  const deltaDir = join(opts.outDir, '.design-delta');
  mkdirSync(deltaDir, { recursive: true });

  const allFiles = walkAllFiles(opts.outDir);
  const repoFiles: Record<string, string> = {};
  const humanOnlyFiles: string[] = [];

  for (const rel of allFiles) {
    if (HUMAN_ONLY_PREFIXES.some((p) => rel === p || rel.startsWith(p))) {
      if (!rel.startsWith('.design-delta/')) humanOnlyFiles.push(rel);
      continue;
    }
    const sha = createHash('sha256').update(readFileSync(join(opts.outDir, rel))).digest('hex');
    repoFiles[rel] = sha;
  }

  const slug = slugifyId(opts.projectName);
  const manifest = {
    format: 1,
    project: slug,
    title: `docs(ue): ${opts.projectName} UE delivery package`,
    branch: `docs/ue-${slug}`,
    exportedAt: new Date().toISOString(),
    repoBoundFileCount: Object.keys(repoFiles).length,
    humanOnlyFiles,
    files: repoFiles,
  };
  const manifestPath = join(deltaDir, 'manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const commitMsg = [
    `docs(ue): ${opts.projectName} UE spec, derived constants, and ratchet checks`,
    '',
    `Single-source UE specification (specs/ue/ue-spec.json) with derived STANDARD.md,`,
    `Swift/Kotlin/TypeScript constants & parity tests, ${opts.boardCount} active view(s),`,
    `${opts.componentCount} reusable component(s), and ratchet UI compliance verifier.`,
    '',
    'No application screens change in this commit.',
    '',
  ].join('\n');
  writeFileSync(join(deltaDir, 'COMMIT_MSG'), commitMsg, 'utf8');

  const prBody = [
    `# ${opts.projectName} — UE Design Package`,
    '',
    'Lands the single-source UE specification, derived platform constants/tests, and ratchet CI checks. No application screen changes yet.',
    '',
    '## Included',
    '',
    `- **Single source of truth**: \`specs/ue/ue-spec.json\` + \`scripts/render-ue-spec.mjs\` (\`--check\` for CI)`,
    `- **Generated platform specs & parity tests**: \`STANDARD.md\`, \`tokens/DesignSpec.swift\`, \`tokens/DesignSpec.kt\`, \`tokens/design-spec.ts\`, and parity test suites (${opts.tokenCount} tokens)`,
    `- **Ratchet compliance gate**: \`verification/verify-ui-standard.mjs\` + \`verification/ui-standard-baseline.json\``,
    `- **Modular handoff views**: ${opts.boardCount} active screen view(s), ${opts.componentCount} component(s)${opts.retiredCount > 0 ? `, ${opts.retiredCount} retired tombstone(s)` : ''}`,
    `- **Agent PR playbook (human/agent only, not synced to app tree)**: ${opts.promptCount} ordered prompts under \`prompts/\``,
    '',
    '## Verification',
    '',
    '- [ ] `node scripts/render-ue-spec.mjs --check` passes',
    '- [ ] `node verification/verify-ui-standard.mjs --self-test` passes',
    '- [ ] `node verification/verify-ui-standard.mjs --root . --update` baseline committed',
    '- [ ] `node --test tokens/design-spec.test.mjs` passes',
    '',
  ].join('\n');
  writeFileSync(join(deltaDir, 'PR_BODY.md'), prBody, 'utf8');

  return { manifestPath, repoFileCount: Object.keys(repoFiles).length };
}
