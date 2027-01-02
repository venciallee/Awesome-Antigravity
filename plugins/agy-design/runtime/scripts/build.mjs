#!/usr/bin/env node
import { syncMobileFrames } from './mobile-frames.mjs';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import * as nodeModule from 'node:module';
import { dirname, extname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { stripTypeScriptTypes } = nodeModule;

const runtimeDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pluginRoot = resolve(runtimeDir, '..');
const srcDir = join(runtimeDir, 'src');
const uiDir = join(runtimeDir, 'ui');
const startersDir = join(pluginRoot, 'starters', 'src');
const distDir = join(runtimeDir, 'dist');
const MAX_CANVAS_HTML_BYTES = 10 * 1024 * 1024; // 10 MiB Antigravity MCP App cap

function walk(dir) {
  if (!existsSync(dir)) return [];
  const entries = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      entries.push(...walk(full));
    } else {
      entries.push(full);
    }
  }
  return entries;
}

function rewriteRelativeTsImports(code) {
  return code
    .replace(/(from\s+['"])(\.\.?\/[^'"]+?)\.ts(['"])/g, '$1$2.js$3')
    .replace(/(import\s*\(\s*['"])(\.\.?\/[^'"]+?)\.ts(['"]\s*\))/g, '$1$2.js$3')
    .replace(/(import\s+['"])(\.\.?\/[^'"]+?)\.ts(['"])/g, '$1$2.js$3');
}

function compileServerSources() {
  for (const file of walk(srcDir)) {
    const rel = relative(srcDir, file);
    const outPath = join(distDir, rel.replace(/\.ts$/, '.js'));
    mkdirSync(dirname(outPath), { recursive: true });
    if (file.endsWith('.ts')) {
      const stripped = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' });
      writeFileSync(outPath, rewriteRelativeTsImports(stripped), 'utf8');
    } else {
      cpSync(file, outPath);
    }
  }
}

function normalizeModuleId(fromModuleId, specifier) {
  if (!specifier.startsWith('.')) return specifier;
  const baseDir = posix.dirname(fromModuleId);
  let resolved = posix.normalize(posix.join(baseDir, specifier));
  if (!resolved.startsWith('./') && !resolved.startsWith('../')) {
    resolved = `./${resolved}`;
  }
  if (resolved.endsWith('.ts')) {
    resolved = `${resolved.slice(0, -3)}.js`;
  } else if (!extname(resolved)) {
    resolved = `${resolved}.js`;
  }
  return resolved;
}

/**
 * Lightweight zero-dependency ES module to synchronous CJS-wrapper transformer
 * used strictly to bundle our own local `starters/src/*.js` and `runtime/ui/*.ts`
 * into a single offline `<script>` inside `dist/ui/canvas.html` (CSP `default-src 'none'`).
 */
export function transformEsmToInlineModule(rawCode, moduleId) {
  let code = rawCode;
  const namedExports = [];

  // 1. Re-exports: `export * from './x.js';`
  code = code.replace(
    /^\s*export\s+\*\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    (_m, spec) => `Object.assign(exports, __agReq(${JSON.stringify(normalizeModuleId(moduleId, spec))}));`,
  );

  // 2. Re-exports: `export { a, b as c } from './x.js';`
  code = code.replace(
    /^\s*export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm,
    (_m, list, spec) => {
      const target = normalizeModuleId(moduleId, spec);
      const items = list
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((item) => {
          const parts = item.split(/\s+as\s+/);
          const srcName = parts[0].trim();
          const outName = (parts[1] ?? parts[0]).trim();
          return `exports[${JSON.stringify(outName)}] = _re[${JSON.stringify(srcName)}];`;
        });
      return `(() => { const _re = __agReq(${JSON.stringify(target)}); ${items.join(' ')} })();`;
    },
  );

  // 3. Combined default + named import: `import def, { a, b as c } from './x.js';`
  code = code.replace(
    /^\s*import\s+([A-Za-z_$][\w$]*)\s*,\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm,
    (_m, defName, list, spec) => {
      const target = normalizeModuleId(moduleId, spec);
      const destructured = list.replace(/\s+as\s+/g, ': ');
      return `const _m_${defName} = __agReq(${JSON.stringify(target)}); const ${defName} = ('default' in _m_${defName} ? _m_${defName}.default : _m_${defName}); const {${destructured}} = _m_${defName};`;
    },
  );

  // 4. Namespace import: `import * as ns from './x.js';`
  code = code.replace(
    /^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    (_m, ns, spec) => `const ${ns} = __agReq(${JSON.stringify(normalizeModuleId(moduleId, spec))});`,
  );

  // 5. Named import: `import { a, b as c } from './x.js';`
  code = code.replace(
    /^\s*import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm,
    (_m, list, spec) => {
      const target = normalizeModuleId(moduleId, spec);
      const destructured = list.replace(/\s+as\s+/g, ': ');
      return `const {${destructured}} = __agReq(${JSON.stringify(target)});`;
    },
  );

  // 6. Default import: `import def from './x.js';`
  code = code.replace(
    /^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    (_m, defName, spec) => {
      const target = normalizeModuleId(moduleId, spec);
      return `const _m_${defName} = __agReq(${JSON.stringify(target)}); const ${defName} = ('default' in _m_${defName} ? _m_${defName}.default : _m_${defName});`;
    },
  );

  // 7. Side-effect import: `import './x.js';`
  code = code.replace(
    /^\s*import\s+['"]([^'"]+)['"]\s*;?/gm,
    (_m, spec) => `__agReq(${JSON.stringify(normalizeModuleId(moduleId, spec))});`,
  );

  // 8. Export default function / class / expression
  code = code.replace(
    /^\s*export\s+default\s+(async\s+function|function|class)\s+([A-Za-z_$][\w$]*)/gm,
    (_m, decl, name) => {
      namedExports.push(['default', name]);
      return `${decl} ${name}`;
    },
  );
  code = code.replace(/^\s*export\s+default\s+/gm, 'exports.default = ');

  // 9. Export declarations: `export async function foo`, `export function foo`, `export class Foo`
  code = code.replace(
    /^\s*export\s+(async\s+function\*?|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm,
    (_m, decl, name) => {
      namedExports.push([name, name]);
      return `${decl} ${name}`;
    },
  );

  // 10. Export const/let/var declarations (single identifier or destructured)
  code = code.replace(
    /^\s*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
    (_m, kw, name) => {
      namedExports.push([name, name]);
      return `${kw} ${name}`;
    },
  );

  // 11. Export list: `export { a, b as c };`
  code = code.replace(/^\s*export\s*\{([\s\S]*?)\}\s*;?/gm, (_m, list) => {
    const statements = [];
    for (const rawItem of list.split(',')) {
      const item = rawItem.trim();
      if (!item) continue;
      const parts = item.split(/\s+as\s+/);
      const localName = parts[0].trim();
      const exportName = (parts[1] ?? parts[0]).trim();
      statements.push(`exports[${JSON.stringify(exportName)}] = ${localName};`);
    }
    return statements.join('\n');
  });

  if (namedExports.length > 0) {
    const tail = namedExports
      .map(([exportName, localName]) => `exports[${JSON.stringify(exportName)}] = ${localName};`)
      .join('\n');
    code = `${code}\n${tail}\n`;
  }

  return code;
}

export function bundleDirectoryToIife(dir, entryCandidates, globalExportName) {
  const files = walk(dir).filter((f) => !f.endsWith('.d.ts') && (f.endsWith('.ts') || f.endsWith('.js')));
  // The preview and the pager must interpret the same declarative choices.
  if (resolve(dir) === uiDir) files.push(join(srcDir, 'shared', 'flow-choices.ts'));
  if (files.length === 0) {
    return `/* No modules found in ${relative(pluginRoot, dir)} */`;
  }

  const modules = [];
  for (const file of files) {
    const rel = relative(dir, file).split('\\').join('/');
    const modId = (rel.startsWith('../') ? '' : './') + rel.replace(/\.ts$/, '.js');
    let source = readFileSync(file, 'utf8');
    if (file.endsWith('.ts')) {
      // Strip mode pads erased types to preserve source offsets. The inline
      // page needs line breaks, but not columns. Leave original whitespace
      // (including string and template content) untouched.
      const original = source;
      source = stripTypeScriptTypes(original, { mode: 'strip' });
      if (source.length === original.length) {
        source = source.replace(/ {2,}/g, (spaces, start) =>
          original.slice(start, start + spaces.length) === spaces ? spaces : ' ');
      }
    }
    const transformed = transformEsmToInlineModule(source, modId);
    modules.push({ modId, code: transformed });
  }

  const availableIds = new Set(modules.map((m) => m.modId));
  const entryIds = entryCandidates.filter((id) => availableIds.has(id));
  const bootIds = entryIds.length > 0 ? entryIds : modules.map((m) => m.modId);

  const lines = [
    '(function() {',
    '  const __agMods = Object.create(null);',
    '  const __agCache = Object.create(null);',
    '  function __agDef(id, factory) { __agMods[id] = factory; }',
    '  function __agReq(id) {',
    '    if (__agCache[id]) return __agCache[id].exports;',
    '    const factory = __agMods[id];',
    '    if (!factory) throw new Error("Missing bundled module: " + id);',
    '    const mod = { exports: {} };',
    '    __agCache[id] = mod;',
    '    factory(mod.exports, __agReq, mod);',
    '    return mod.exports;',
    '  }',
  ];

  for (const mod of modules) {
    lines.push(`  __agDef(${JSON.stringify(mod.modId)}, function(exports, __agReq, module) {`);
    lines.push(mod.code);
    lines.push('  });');
  }

  for (const entryId of bootIds) {
    if (globalExportName) {
      lines.push(`  window[${JSON.stringify(globalExportName)}] = __agReq(${JSON.stringify(entryId)});`);
    } else {
      lines.push(`  __agReq(${JSON.stringify(entryId)});`);
    }
  }

  lines.push('})();');
  return lines.join('\n').replace(/<\/script>/gi, '<\\/script>');
}

function getFallbackHtmlShell() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AGY Design Canvas</title>
  <style>
    :root {
      --bg: var(--color-background-primary, #FAF9F5);
      --fg: var(--color-text-primary, #141413);
      --accent: #D97757;
    }
    html, body { margin: 0; height: 100%; background: var(--bg); color: var(--fg); font-family: var(--font-sans, system-ui, sans-serif); }
    #app { display: grid; place-items: center; height: 100%; }
  </style>
</head>
<body>
  <div id="app">AGY Design Canvas Shell</div>
  <!-- INJECT_STARTERS -->
  <!-- INJECT_APP_JS -->
</body>
</html>
`;
}

function assertOfflineCspClean(html) {
  const byteLen = Buffer.byteLength(html, 'utf8');
  if (byteLen > MAX_CANVAS_HTML_BYTES) {
    throw new Error(
      `canvas.html exceeds Antigravity 10 MiB MCP App limit: ${(byteLen / (1024 * 1024)).toFixed(2)} MiB`,
    );
  }
  const externalTagMatch = html.match(
    /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*['"]https?:\/\/[^'"]+['"][^>]*>/i,
  );
  if (externalTagMatch) {
    throw new Error(`Offline CSP violation in canvas.html: external resource tag found: ${externalTagMatch[0]}`);
  }
  return byteLen;
}

export function bundleUiStyles(targetUiDir = uiDir) {
  const stylesDir = join(targetUiDir, 'styles');
  if (!existsSync(stylesDir)) return '';
  const cssFiles = readdirSync(stylesDir)
    .filter((name) => !name.startsWith('.') && name.endsWith('.css'))
    .sort();
  if (cssFiles.length === 0) return '';
  const chunks = [];
  for (const name of cssFiles) {
    const content = readFileSync(join(stylesDir, name), 'utf8').trimEnd();
    if (!content) continue;
    chunks.push(`/* === ${name} === */\n${content}`);
  }
  return chunks.join('\n\n').replace(/<\/style>/gi, '<\\/style>');
}

function buildCanvasHtml() {
  const indexPath = join(uiDir, 'index.html');
  let html = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : getFallbackHtmlShell();

  // Ship the example artwork inside the existing offline Studio document.
  html = html.replace(/\{\{cg:([a-z]+)\}\}/g, (_, name) => {
    const image = readFileSync(join(uiDir, 'cg', name + '.webp'));
    return 'data:image/webp;base64,' + image.toString('base64');
  });

  if (html.includes('<!-- INJECT_STYLES -->')) {
    const stylesCss = bundleUiStyles(uiDir);
    const stylesTag = stylesCss ? `<style>\n${stylesCss}\n</style>` : '';
    html = html.replace('<!-- INJECT_STYLES -->', () => stylesTag);
  }

  const startersBundle = bundleDirectoryToIife(startersDir, ['./index.js'], '__AG_STARTERS__');
  const uiBundle = bundleDirectoryToIife(uiDir, ['./canvas-app.js'], '__AG_CANVAS_APP__');

  const startersTag = `<script>\n${startersBundle}\n</script>`;
  const appTag = `<script>\n${uiBundle}\n</script>`;

  if (html.includes('<!-- INJECT_STARTERS -->')) {
    html = html.replace('<!-- INJECT_STARTERS -->', () => startersTag);
  } else {
    html = html.replace('</body>', () => `${startersTag}\n</body>`);
  }

  if (html.includes('<!-- INJECT_APP_JS -->')) {
    html = html.replace('<!-- INJECT_APP_JS -->', () => appTag);
  } else {
    html = html.replace('</body>', () => `${appTag}\n</body>`);
  }

  const byteLen = assertOfflineCspClean(html);
  const outPath = join(distDir, 'ui', 'canvas.html');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html, 'utf8');
  return { outPath, byteLen };
}

function writeEntryShims() {
  writeFileSync(
    join(distDir, 'mcp-server.js'),
    "#!/usr/bin/env node\nimport './mcp/server.js';\n",
    { encoding: 'utf8', mode: 0o755 },
  );
  writeFileSync(
    join(distDir, 'doctor.js'),
    "#!/usr/bin/env node\nimport './cli/doctor.js';\n",
    { encoding: 'utf8', mode: 0o755 },
  );
}

function main() {
  if (typeof stripTypeScriptTypes !== 'function') {
    throw new Error(
      `Building needs module.stripTypeScriptTypes (Node 22.13+ or 23.2+), but this is Node ${process.versions.node}.`,
    );
  }
  syncMobileFrames(pluginRoot);
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
  compileServerSources();
  const { outPath, byteLen } = buildCanvasHtml();
  writeEntryShims();
  console.log(
    `Built agy-design runtime -> ${relative(process.cwd(), distDir) || 'dist'} | ${relative(process.cwd(), outPath)} (${(byteLen / 1024).toFixed(1)} KiB)`,
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
