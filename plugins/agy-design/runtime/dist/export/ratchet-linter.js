/**
 * Target-Repo Ratchet Compliance Linter Generator for AGY Design Handoff.
 *
 * Emits a zero-dependency, self-contained `verification/verify-ui-standard.mjs` CLI
 * and `verification/ui-standard-baseline.json` so engineering repos can enforce
 * `specs/ue/ue-spec.json` with strict "baseline only goes down" CI semantics across
 * Swift (iOS), Kotlin (Android/KMP), and CSS/TSX/JSX (Web).
 */

export function buildInitialRatchetBaseline()         {
  return '{}\n';
}

export function buildVerifyUiStandardScript()         {
  return `#!/usr/bin/env node
/**
 * Ratchet UI standard compliance verifier driven by specs/ue/ue-spec.json.
 *
 * Usage:
 *   node verification/verify-ui-standard.mjs                       CI check against baseline
 *   node verification/verify-ui-standard.mjs --list                List every hand-written finding + replacement
 *   node verification/verify-ui-standard.mjs --list --file Home    Filter findings by path substring
 *   node verification/verify-ui-standard.mjs --summary             Per-file & per-rule summary counts
 *   node verification/verify-ui-standard.mjs --update              Lower baseline (refuses to raise any count)
 *   node verification/verify-ui-standard.mjs --self-test           Run built-in deterministic self-test
 *   node verification/verify-ui-standard.mjs --root <dir>          Scan a specific target repository root
 *
 * Escape hatch on the same line or the line directly above:
 *   // ui-standard-allow: <rule-id|all> <reason>  (or CSS block comment form)
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(SCRIPT_DIR, '..');

const IGNORE_DIRS = new Set([
  '.git',
  '.design',
  '.design-delta',
  'node_modules',
  'dist',
  'build',
  '.next',
  'DerivedData',
  'Pods',
  'verification',
  'scripts',
  'specs',
  'prompts',
  'views',
  'boards',
  'components',
  'logic',
  'geometry',
  'screenshots',
  'tokens',
]);

const SKIP_PATH_SUBSTRINGS = [
  '/Generated/',
  'DesignSpec.',
  'DesignTokens.',
  'tokens.css',
  'tokens.ts',
  '/theme/',
  '/Tests/',
  '/Test/',
  '.test.',
  '.spec.',
];

const ALLOW_RE = /ui-standard-allow:\\s*([a-z0-9-]+)/i;

function loadSpec(specPath) {
  if (!existsSync(specPath)) {
    return {
      spacing: { scalePx: [0, 4, 8, 12, 16, 20, 24, 32] },
      radii: { sm: 4, md: 8, lg: 12, xl: 16, pill: 9999 },
      terminology: { terms: [], bannedCopyRegex: { en: {}, zh: {} } },
      components: [],
    };
  }
  return JSON.parse(readFileSync(specPath, 'utf8'));
}

function stripTrailingLineComment(line) {
  return line.replace(/(?<!:)\\/\\/.*$/, '');
}

function isAllowed(lines, idx, rule) {
  for (const j of [idx, idx - 1]) {
    if (j >= 0 && j < lines.length) {
      const m = ALLOW_RE.exec(lines[j]);
      if (m && (m[1] === rule || m[1] === 'all')) return true;
    }
  }
  return false;
}

function nearestStep(val, steps) {
  const positive = steps.filter((n) => n > 0);
  if (positive.length === 0) return val;
  let best = positive[0];
  let dist = Math.abs(val - best);
  for (const s of positive) {
    const d = Math.abs(val - s);
    if (d < dist) {
      best = s;
      dist = d;
    }
  }
  return best;
}

function suggestRadius(val, radii) {
  if (val >= 99) return 'pill (' + radii.pill + ')';
  const candidates = [
    ['sm', radii.sm],
    ['md', radii.md],
    ['lg', radii.lg],
    ['xl', radii.xl],
  ];
  let best = candidates[0];
  let dist = Math.abs(val - best[1]);
  for (const c of candidates) {
    const d = Math.abs(val - c[1]);
    if (d < dist) {
      best = c;
      dist = d;
    }
  }
  return best[0] + ' (' + best[1] + ')';
}

function compileTerminologyMatchers(spec) {
  const matchers = [];
  const terms = (spec.terminology && spec.terminology.terms) || [];
  for (const t of terms) {
    if (t.catchRegex && t.catchRegex.en) {
      matchers.push({ rx: new RegExp(t.catchRegex.en, 'g'), use: t.preferred.en });
    }
    if (t.catchRegex && t.catchRegex.zh) {
      matchers.push({ rx: new RegExp(t.catchRegex.zh, 'g'), use: t.preferred.zh || t.preferred.en });
    }
  }
  const banned = (spec.terminology && spec.terminology.bannedCopyRegex) || {};
  for (const lang of ['en', 'zh']) {
    const table = banned[lang] || {};
    for (const [pattern, replacement] of Object.entries(table)) {
      matchers.push({ rx: new RegExp(pattern, 'g'), use: replacement });
    }
  }
  return matchers;
}

function compilePartMatchers(spec, platform) {
  const out = [];
  for (const comp of spec.components || []) {
    const raw = comp.catchRegex && comp.catchRegex[platform];
    if (raw) {
      out.push({
        rx: new RegExp(raw, 'g'),
        use: comp[platform] || comp.name,
      });
    }
  }
  return out;
}

export function checkSwift(rel, text, spec) {
  const out = [];
  const lines = text.split(/\\r?\\n/);
  const steps = (spec.spacing && spec.spacing.scalePx) || [4, 8, 12, 16, 20, 24, 32];
  const radii = spec.radii || { sm: 4, md: 8, lg: 12, xl: 16, pill: 9999 };
  const wordMatchers = compileTerminologyMatchers(spec);
  const partMatchers = compilePartMatchers(spec, 'ios');

  const add = (rule, i, value, use) => {
    if (!isAllowed(lines, i, rule)) {
      out.push({ rule, file: rel, line: i + 1, value, use });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const code = stripTrailingLineComment(lines[i]);
    for (const m of code.matchAll(/\\.font\\(\\s*\\.system\\(\\s*size:\\s*(\\d+(?:\\.\\d+)?)/g)) {
      add('ios-text-size', i, m[1], 'named typography style from DesignSpec / Dynamic Type');
    }
    for (const m of code.matchAll(/\\.padding\\(\\s*(?:(?:\\.\\w+|\\[[^\\]]*\\])\\s*,\\s*)?(\\d+(?:\\.\\d+)?)\\s*\\)/g)) {
      const n = Number(m[1]);
      if (n > 1) add('ios-space', i, m[1], 'DesignSpec.Spacing (nearest step: ' + nearestStep(n, steps) + ')');
    }
    for (const m of code.matchAll(/\\bspacing:\\s*(\\d+(?:\\.\\d+)?)\\b/g)) {
      const n = Number(m[1]);
      if (n > 1) add('ios-space', i, m[1], 'DesignSpec.Spacing (nearest step: ' + nearestStep(n, steps) + ')');
    }
    for (const m of code.matchAll(/\\bcornerRadius:\\s*(\\d+(?:\\.\\d+)?)/g)) {
      const n = Number(m[1]);
      if (n > 2) add('ios-radius', i, m[1], 'DesignSpec.Radii.' + suggestRadius(n, radii));
    }
    for (const m of code.matchAll(/\\b(?:Color|UIColor)\\(\\s*(?:red:|hex:|\\.sRGB)/g)) {
      add('ios-color', i, m[0], 'DesignSpec.Palette semantic color');
    }
    for (const strMatch of code.matchAll(/"((?:[^"\\\\]|\\\\.)*)"/g)) {
      const literal = strMatch[1];
      for (const wm of wordMatchers) {
        wm.rx.lastIndex = 0;
        let hit;
        while ((hit = wm.rx.exec(literal)) !== null) {
          add('ios-word', i, hit[0], wm.use);
        }
      }
    }
    for (const pm of partMatchers) {
      pm.rx.lastIndex = 0;
      let hit;
      while ((hit = pm.rx.exec(code)) !== null) {
        add('ios-part', i, hit[0], pm.use);
      }
    }
  }
  return out;
}

export function checkKotlin(rel, text, spec) {
  const out = [];
  const lines = text.split(/\\r?\\n/);
  const steps = (spec.spacing && spec.spacing.scalePx) || [4, 8, 12, 16, 20, 24, 32];
  const radii = spec.radii || { sm: 4, md: 8, lg: 12, xl: 16, pill: 9999 };
  const wordMatchers = compileTerminologyMatchers(spec);
  const partMatchers = compilePartMatchers(spec, 'android');

  const add = (rule, i, value, use) => {
    if (!isAllowed(lines, i, rule)) {
      out.push({ rule, file: rel, line: i + 1, value, use });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const code = stripTrailingLineComment(lines[i]);
    for (const m of code.matchAll(/\\bfontSize\\s*=\\s*(\\d+(?:\\.\\d+)?)\\.sp/g)) {
      add('android-text-size', i, m[1] + '.sp', 'MaterialTheme.typography semantic style');
    }
    for (const m of code.matchAll(/\\b(?:padding|PaddingValues)\\(([^()]*)\\)/g)) {
      for (const d of (m[1] || '').matchAll(/(\\d+(?:\\.\\d+)?)\\.dp/g)) {
        const n = Number(d[1]);
        if (n > 1) add('android-space', i, d[1] + '.dp', 'DesignSpec.Spacing (nearest step: ' + nearestStep(n, steps) + ')');
      }
    }
    for (const m of code.matchAll(/\\bspacedBy\\(\\s*(\\d+(?:\\.\\d+)?)\\.dp/g)) {
      const n = Number(m[1]);
      if (n > 1) add('android-space', i, m[1] + '.dp', 'DesignSpec.Spacing (nearest step: ' + nearestStep(n, steps) + ')');
    }
    for (const m of code.matchAll(/\\bRoundedCornerShape\\(([^()]*)\\)/g)) {
      for (const d of (m[1] || '').matchAll(/(\\d+(?:\\.\\d+)?)\\.dp/g)) {
        const n = Number(d[1]);
        if (n > 2) add('android-radius', i, d[1] + '.dp', 'DesignSpec.Radii.' + suggestRadius(n, radii));
      }
    }
    for (const m of code.matchAll(/\\bColor\\(0x[0-9A-Fa-f]{6,8}\\)/g)) {
      add('android-color', i, m[0], 'DesignSpec.Palette semantic color');
    }
    for (const strMatch of code.matchAll(/"((?:[^"\\\\]|\\\\.)*)"/g)) {
      const literal = strMatch[1];
      for (const wm of wordMatchers) {
        wm.rx.lastIndex = 0;
        let hit;
        while ((hit = wm.rx.exec(literal)) !== null) {
          add('android-word', i, hit[0], wm.use);
        }
      }
    }
    for (const pm of partMatchers) {
      pm.rx.lastIndex = 0;
      let hit;
      while ((hit = pm.rx.exec(code)) !== null) {
        add('android-part', i, hit[0], pm.use);
      }
    }
  }
  return out;
}

export function checkWeb(rel, text, spec) {
  const out = [];
  const lines = text.split(/\\r?\\n/);
  const steps = (spec.spacing && spec.spacing.scalePx) || [4, 8, 12, 16, 20, 24, 32];
  const radii = spec.radii || { sm: 4, md: 8, lg: 12, xl: 16, pill: 9999 };
  const wordMatchers = compileTerminologyMatchers(spec);
  const partMatchers = compilePartMatchers(spec, 'web');

  const add = (rule, i, value, use) => {
    if (!isAllowed(lines, i, rule)) {
      out.push({ rule, file: rel, line: i + 1, value, use });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const code = stripTrailingLineComment(lines[i]);
    // Strip CSS custom property declarations (both standalone and inline :root token blocks)
    const withoutTokenDefs = code.replace(/--[a-zA-Z0-9-]+\\s*:[^;{}]+/g, '');
    // Raw hex colors outside var(...) fallback
    const noVar = withoutTokenDefs.replace(/var\\([^)]*\\)/g, 'var()');
    for (const m of noVar.matchAll(/#[0-9a-fA-F]{6}\\b/g)) {
      add('web-color', i, m[0], 'var(--color-*) token from tokens.css');
    }
    for (const m of noVar.matchAll(/\\bfont-size\\s*:\\s*(\\d+(?:\\.\\d+)?)px/g)) {
      add('web-text-size', i, m[1] + 'px', 'var(--text-*) typography scale token');
    }
    for (const m of noVar.matchAll(/\\bborder-radius\\s*:\\s*(\\d+(?:\\.\\d+)?)px/g)) {
      const n = Number(m[1]);
      if (n > 2) add('web-radius', i, m[1] + 'px', 'var(--radius-' + suggestRadius(n, radii).split(' ')[0] + ')');
    }
    for (const m of noVar.matchAll(/\\b(?:padding|margin|gap)\\s*:\\s*(\\d+(?:\\.\\d+)?)px/g)) {
      const n = Number(m[1]);
      if (n > 1 && !steps.includes(n)) {
        add('web-space', i, m[1] + 'px', 'var(--space-*) (nearest step: ' + nearestStep(n, steps) + 'px)');
      }
    }
    for (const strMatch of code.matchAll(/(?:"((?:[^"\\\\]|\\\\.)*)"|'((?:[^'\\\\]|\\\\.)*)')/g)) {
      const literal = strMatch[1] || strMatch[2] || '';
      for (const wm of wordMatchers) {
        wm.rx.lastIndex = 0;
        let hit;
        while ((hit = wm.rx.exec(literal)) !== null) {
          add('web-word', i, hit[0], wm.use);
        }
      }
    }
    for (const pm of partMatchers) {
      pm.rx.lastIndex = 0;
      let hit;
      while ((hit = pm.rx.exec(code)) !== null) {
        add('web-part', i, hit[0], pm.use);
      }
    }
  }
  return out;
}

export function summarizeCounts(findings) {
  const table = {};
  for (const f of findings) {
    if (!table[f.rule]) table[f.rule] = {};
    table[f.rule][f.file] = (table[f.rule][f.file] || 0) + 1;
  }
  const sorted = {};
  for (const rule of Object.keys(table).sort()) {
    const files = {};
    for (const file of Object.keys(table[rule]).sort()) {
      files[file] = table[rule][file];
    }
    sorted[rule] = files;
  }
  return sorted;
}

export function compareRatchet(now, base) {
  const worse = [];
  let slack = 0;
  const effectiveBase =
    base && Object.keys(base).length > 0
      ? { ...Object.fromEntries(Object.entries(now).filter(([r]) => !(r in base))), ...base }
      : {};
  const rules = Array.from(new Set([...Object.keys(now), ...Object.keys(effectiveBase)])).sort();
  for (const rule of rules) {
    const nowFiles = now[rule] || {};
    const baseFiles = effectiveBase[rule] || {};
    const files = Array.from(new Set([...Object.keys(nowFiles), ...Object.keys(baseFiles)])).sort();
    for (const file of files) {
      const a = nowFiles[file] || 0;
      const b = baseFiles[file] || 0;
      if (a > b) {
        worse.push(rule + ': ' + file + ': ' + b + ' -> ' + a);
      } else if (b > a) {
        slack += b - a;
      }
    }
  }
  return { worse, slack };
}

function walkSourceFiles(rootDir) {
  const results = [];
  function visit(dir) {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      if (IGNORE_DIRS.has(name)) continue;
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) {
        visit(full);
      } else {
        const rel = relative(rootDir, full).split('\\\\').join('/');
        if (SKIP_PATH_SUBSTRINGS.some((s) => rel.includes(s))) continue;
        const ext = extname(name).toLowerCase();
        if (['.swift', '.kt', '.css', '.tsx', '.jsx', '.vue', '.svelte'].includes(ext)) {
          results.push({ full, rel, ext });
        }
      }
    }
  }
  visit(rootDir);
  return results;
}

export function scanRepository(rootDir, spec) {
  const findings = [];
  for (const file of walkSourceFiles(rootDir)) {
    const text = readFileSync(file.full, 'utf8');
    if (file.ext === '.swift') findings.push(...checkSwift(file.rel, text, spec));
    else if (file.ext === '.kt') findings.push(...checkKotlin(file.rel, text, spec));
    else findings.push(...checkWeb(file.rel, text, spec));
  }
  return findings;
}

function runSelfTest() {
  const sampleSpec = {
    spacing: { scalePx: [0, 4, 8, 12, 16, 24, 32] },
    radii: { sm: 6, md: 12, lg: 16, xl: 24, pill: 9999 },
    terminology: {
      terms: [{ preferred: { en: 'workspace', zh: '工作台' }, catchRegex: { en: '\\\\bproject\\\\b' } }],
      bannedCopyRegex: { en: { '\\\\bFailed to\\\\b': "Couldn't ...", '\\\\bLoading\\\\b': 'Use skeleton/ring' } },
    },
    components: [{ key: 'spinner', name: 'BrandSpinner', ios: 'BrandSpinner', android: 'BrandSpinner', web: 'BrandSpinner', catchRegex: { ios: '\\\\bProgressView\\\\(\\\\)' } }],
  };

  const swiftSample = [
    'Text("Failed to open project").font(.system(size: 13.5))',
    'VStack(spacing: 14) { RoundedRectangle(cornerRadius: 18) }',
    '// ui-standard-allow: ios-color camera overlay',
    'Color(red: 0, green: 0, blue: 0)',
    'Color(red: 1, green: 0, blue: 0)',
    'ProgressView()',
  ].join('\\n');
  const swiftRules = checkSwift('Home.swift', swiftSample, sampleSpec).map((f) => f.rule);
  assert.deepEqual(swiftRules, ['ios-text-size', 'ios-word', 'ios-word', 'ios-space', 'ios-radius', 'ios-color', 'ios-part']);

  const ktSample = [
    'Text(fontSize = 15.sp, text = "Loading")',
    'Modifier.padding(14.dp).clip(RoundedCornerShape(18.dp))',
    'val c = Color(0xFF123456)',
  ].join('\\n');
  const ktRules = checkKotlin('Home.kt', ktSample, sampleSpec).map((f) => f.rule);
  assert.deepEqual(ktRules, ['android-text-size', 'android-word', 'android-space', 'android-radius', 'android-color']);

  const webSample = [
    ':root { --color-accent: #2563EB; }',
    '.card { color: #123456; padding: 14px; border-radius: 18px; font-size: 15px; }',
    '/* ui-standard-allow: web-color brand gradient exception */',
    '.hero { color: #ABCDEF; }',
  ].join('\\n');
  const webRules = checkWeb('Card.css', webSample, sampleSpec).map((f) => f.rule);
  assert.deepEqual(webRules, ['web-color', 'web-text-size', 'web-radius', 'web-space']);

  const cmp = compareRatchet({ r: { 'a.swift': 2, 'b.swift': 1 } }, { r: { 'a.swift': 1, 'b.swift': 3 } });
  assert.deepEqual(cmp, { worse: ['r: a.swift: 1 -> 2'], slack: 2 });

  console.log('verify-ui-standard self-test passed');
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return 0;
  }

  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
  };

  const rootDir = resolve(getArg('--root', DEFAULT_ROOT));
  const specPath = resolve(getArg('--spec', join(rootDir, 'specs', 'ue', 'ue-spec.json')));
  const baselinePath = resolve(getArg('--baseline', join(rootDir, 'verification', 'ui-standard-baseline.json')));
  const fileFilter = getArg('--file', '');

  const spec = loadSpec(specPath);
  const found = scanRepository(rootDir, spec).filter((f) => !fileFilter || f.file.includes(fileFilter));

  if (args.includes('--list')) {
    for (const f of found) {
      console.log(f.file + ':' + f.line + ': ' + f.rule + ': ' + f.value + ' -> ' + f.use);
    }
    console.log(found.length + ' places');
    return 0;
  }

  if (args.includes('--summary')) {
    const byFile = {};
    for (const f of found) byFile[f.file] = (byFile[f.file] || 0) + 1;
    for (const [file, count] of Object.entries(byFile).sort((a, b) => b[1] - a[1])) {
      console.log(String(count).padStart(4) + '  ' + file);
    }
    console.log(found.length + ' total findings across ' + Object.keys(byFile).length + ' files');
    return 0;
  }

  const now = summarizeCounts(found);
  const hasBaseline = existsSync(baselinePath);
  const base = hasBaseline ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
  const { worse, slack } = compareRatchet(now, base);

  if (args.includes('--update')) {
    if (hasBaseline && Object.keys(base).length > 0 && worse.length > 0) {
      console.error('FAIL: Ratchet baseline only goes down:\\n  ' + worse.join('\\n  '));
      return 1;
    }
    mkdirSync(dirname(baselinePath), { recursive: true });
    writeFileSync(baselinePath, JSON.stringify(now, null, 2) + '\\n', 'utf8');
    console.log('OK: Updated ratchet baseline (' + found.length + ' remaining hand-written places)');
    return 0;
  }

  if (worse.length > 0) {
    console.error('FAIL: Hand-written UI values/copy/parts exceeded baseline:\\n  ' + worse.join('\\n  '));
    console.error('Run: node verification/verify-ui-standard.mjs --list --file <name>');
    return 1;
  }

  console.log(
    'OK: UI standard ratchet passed (' +
      found.length +
      ' remaining' +
      (slack > 0 ? '; ' + slack + ' below baseline, run --update' : '') +
      ')',
  );
  return 0;
}

if (process.argv[1]) {
  const invoked = existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : resolve(process.argv[1]);
  const self = realpathSync(fileURLToPath(import.meta.url));
  if (invoked === self) {
    process.exit(main());
  }
}
`;
}
