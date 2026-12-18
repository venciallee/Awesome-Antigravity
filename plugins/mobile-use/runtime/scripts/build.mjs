#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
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
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

async function compileWithNodeStrip() {
  const mod = await import('node:module');
  if (typeof mod.stripTypeScriptTypes !== 'function') {
    throw new Error(
      'TypeScript compiler (tsc) is not installed and this Node version lacks module.stripTypeScriptTypes. Install typescript or run on Node 22.13+/23+.',
    );
  }
  for (const file of walk(srcDir)) {
    const rel = relative(srcDir, file);
    if (file.endsWith('.ts')) {
      const source = readFileSync(file, 'utf8');
      const stripped = mod.stripTypeScriptTypes(source, { mode: 'strip' });
      const js = rewriteRelativeTsImports(stripped);
      const outPath = join(distDir, rel.replace(/\.ts$/, '.js'));
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, js, 'utf8');
    } else {
      const outPath = join(distDir, rel);
      mkdirSync(dirname(outPath), { recursive: true });
      cpSync(file, outPath);
    }
  }
}

function tryCompileWithTsc() {
  const localTsc = join(rootDir, 'node_modules', '.bin', 'tsc');
  if (!existsSync(localTsc)) return false;
  execFileSync(localTsc, ['-p', join(rootDir, 'tsconfig.json')], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  // Copy non-TS assets (such as hub/ui/index.html)
  for (const file of walk(srcDir)) {
    if (!file.endsWith('.ts')) {
      const outPath = join(distDir, relative(srcDir, file));
      mkdirSync(dirname(outPath), { recursive: true });
      cpSync(file, outPath);
    }
  }
  return true;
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

async function main() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
  const usedTsc = tryCompileWithTsc();
  if (!usedTsc) {
    await compileWithNodeStrip();
  }
  writeEntryShims();
  console.log(
    `Built mobile-use runtime -> ${relative(process.cwd(), distDir) || 'dist'} (${usedTsc ? 'tsc' : 'node:stripTypeScriptTypes'})`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
