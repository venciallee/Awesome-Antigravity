#!/usr/bin/env node
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import * as nodeModule from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Namespace import, because a named import fails to link on Node versions without this function.
const { stripTypeScriptTypes } = nodeModule;

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(rootDir, 'src');
const distDir = join(rootDir, 'dist');

function walk(dir) {
  const entries = [];
  for (const name of readdirSync(dir)) {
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
    .replace(
      /(from\s+['"])(\.\.?\/[^'"]+?)\.ts(['"])/g,
      '$1$2.js$3',
    )
    .replace(
      /(import\s*\(\s*['"])(\.\.?\/[^'"]+?)\.ts(['"]\s*\))/g,
      '$1$2.js$3',
    );
}

function compile() {
  for (const file of walk(srcDir)) {
    const rel = relative(srcDir, file);
    const outPath = join(distDir, rel.replace(/\.ts$/, '.js'));
    mkdirSync(dirname(outPath), { recursive: true });
    if (file.endsWith('.ts')) {
      const stripped = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' });
      writeFileSync(outPath, rewriteRelativeTsImports(stripped), 'utf8');
    } else {
      // Non-TS assets, such as hub/ui/index.html
      cpSync(file, outPath);
    }
  }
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

// dist/ is committed, so every build must produce the same bytes. Stripping types is the only
// build path, whether or not tsc is installed. It does not check types: `npm run typecheck` does.
function main() {
  if (typeof stripTypeScriptTypes !== 'function') {
    throw new Error(
      `Building needs module.stripTypeScriptTypes (Node 22.13+ or 23.2+), but this is Node ${process.versions.node}.`,
    );
  }
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
  compile();
  writeEntryShims();
  console.log(
    `Built mobile-use runtime -> ${relative(process.cwd(), distDir) || 'dist'} (types not checked, run: npm run typecheck)`,
  );
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
