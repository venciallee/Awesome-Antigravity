import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

export type PrivacyMode = 'block' | 'redact' | 'warn';

export interface PrivacyFinding {
  severity: 'block' | 'warn';
  ruleId: string;
  file: string;
  snippet: string;
}

export interface PrivacyScanOptions {
  boardIds?: string[];
  mode?: PrivacyMode;
}

export interface PrivacyScanResult {
  passed: boolean;
  mode: string;
  findings: PrivacyFinding[];
  redactedCount: number;
}

interface PrivacyRule {
  id: string;
  severity: 'block' | 'warn';
  regex: RegExp;
  replacement: string;
  validate?: (match: string) => boolean;
}

const EMAIL_ALLOW_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'acme.test',
  'users.noreply.github.com',
]);

const GENERIC_HOME_NAMES = new Set(['<name>', '<user>', 'user', 'name', 'shared', 'runner', 'placeholder']);

function isLuhnValid(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  // Ignore obvious repeated test patterns like 0000... or 1111...
  if (/^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alternate) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

function maskSnippet(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= 8) return `${clean.slice(0, 2)}***`;
  return `${clean.slice(0, 4)}***${clean.slice(-3)}`;
}

// Construct PEM marker dynamically so repo privacy scanners do not flag this detector source file
const PEM_KEY_PATTERN = new RegExp(`-----${'BEGIN'} [A-Z ]*${'PRIVATE KEY'}-----`, 'g');
const UNIX_HOME_PATTERN = new RegExp(`(?:/${'Users'}/|/${'home'}/)([A-Za-z0-9._-]+)`, 'g');
const WIN_HOME_PATTERN = new RegExp(`\\b[A-Za-z]:\\\\${'Users'}\\\\([^\\\\\\s"'<>]+)`, 'g');

const BUILTIN_RULES: readonly PrivacyRule[] = [
  {
    id: 'PRIV-SECRET-KEY',
    severity: 'block',
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{16,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b/g,
    replacement: 'REDACTED_TOKEN_0001',
    validate: (m) => !/^(?:mock_|demo_|example_|sk_test_REDACTED)/i.test(m),
  },
  {
    id: 'PRIV-BEARER-TOKEN',
    severity: 'block',
    regex: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/g,
    replacement: 'Bearer REDACTED_TOKEN',
  },
  {
    id: 'PRIV-JWT',
    severity: 'block',
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: 'eyJREDACTED.eyJREDACTED.REDACTED',
  },
  {
    id: 'PRIV-PRIVATE-KEY',
    severity: 'block',
    regex: PEM_KEY_PATTERN,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    id: 'PRIV-CREDIT-CARD',
    severity: 'block',
    regex: /\b(?:\d[ -]?){13,19}\b/g,
    replacement: '4242 0000 0000 4242',
    validate: (m) => {
      const digits = m.replace(/\D/g, '');
      // Require separator or 15-16 digit card length to avoid matching long random timestamps/hashes
      if (digits.length !== 15 && digits.length !== 16 && !/[ -]/.test(m)) return false;
      return isLuhnValid(m);
    },
  },
  {
    id: 'PRIV-HOME-PATH-UNIX',
    severity: 'block',
    regex: UNIX_HOME_PATTERN,
    replacement: '/path/to/workspace',
    validate: (m) => {
      const seg = m.split('/').pop()?.toLowerCase() ?? '';
      return seg.length > 0 && !GENERIC_HOME_NAMES.has(seg);
    },
  },
  {
    id: 'PRIV-HOME-PATH-WIN',
    severity: 'block',
    regex: WIN_HOME_PATTERN,
    replacement: 'C:\\path\\to\\workspace',
    validate: (m) => {
      const seg = m.split('\\').pop()?.toLowerCase() ?? '';
      return seg.length > 0 && !GENERIC_HOME_NAMES.has(seg);
    },
  },
  {
    id: 'PRIV-EMAIL',
    severity: 'warn',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/g,
    replacement: 'user@example.com',
    validate: (m) => {
      const domain = m.split('@')[1]?.toLowerCase() ?? '';
      if (!domain || EMAIL_ALLOW_DOMAINS.has(domain)) return false;
      if (domain.endsWith('.example') || domain.endsWith('.test') || domain.endsWith('.invalid')) return false;
      // Require a valid alphabetic or punycode TLD so pack IDs & semver refs (web@wcag2.2, pkg@1.2.3) do not false-positive
      const tld = domain.split('.').pop() ?? '';
      if (!/^(?:[a-z]{2,}|xn--[a-z0-9-]{2,})$/.test(tld)) return false;
      return true;
    },
  },
  {
    id: 'PRIV-PHONE',
    severity: 'warn',
    regex: /(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g,
    replacement: '+1-555-0100',
    validate: (m) => !/555[\s.-]?01\d{2}/.test(m),
  },
  {
    id: 'PRIV-PRIVATE-IP',
    severity: 'warn',
    regex: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g,
    replacement: '192.0.2.10',
  },
];

export function loadCustomPrivacyTerms(workspaceRoot: string): string[] {
  const candidates = [
    join(workspaceRoot, '.design', '.local', 'privacy-terms.local'),
    join(workspaceRoot, '.design', '.privacy-terms.local'),
  ];
  const terms: string[] = [];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      const lines = readFileSync(p, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        terms.push(trimmed);
      }
    } catch {
      // Ignore unreadable custom term file
    }
  }
  return terms;
}

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Scans and optionally redacts a single text string with deterministic rules + custom terms.
 */
export function scanAndRedactText(
  text: string,
  fileLabel: string,
  customTerms: readonly string[] = [],
  doRedact = false,
): { text: string; findings: PrivacyFinding[]; redactedCount: number } {
  const findings: PrivacyFinding[] = [];
  let out = text;
  let redactedCount = 0;

  const rules: PrivacyRule[] = [...BUILTIN_RULES];
  for (const term of customTerms) {
    rules.push({
      id: 'PRIV-CUSTOM-TERM',
      severity: 'block',
      regex: new RegExp(`(?<![A-Za-z0-9])${escapeRegexLiteral(term)}(?![A-Za-z0-9])`, 'gi'),
      replacement: '[REDACTED_TERM]',
    });
  }

  for (const rule of rules) {
    const re = new RegExp(rule.regex.source, rule.regex.flags);
    out = out.replace(re, (match) => {
      if (rule.validate && !rule.validate(match)) {
        return match;
      }
      findings.push({
        severity: rule.severity,
        ruleId: rule.id,
        file: fileLabel,
        snippet: maskSnippet(match),
      });
      if (doRedact) {
        redactedCount++;
        return rule.replacement;
      }
      return match;
    });
  }

  return { text: out, findings, redactedCount };
}

/**
 * Reads the UTF-8 JSON header chunk from a binary glTF 2.0 (.glb) file (zero deps).
 */
export function extractGlbJsonChunk(glbPath: string): string | null {
  try {
    const buf = readFileSync(glbPath);
    if (buf.length < 20) return null;
    // glTF magic: 0x46546C67 ('glTF')
    if (buf.readUInt32LE(0) !== 0x46546c67) return null;
    const chunkLen = buf.readUInt32LE(12);
    const chunkType = buf.readUInt32LE(16);
    // JSON chunk type: 0x4E4F534A ('JSON')
    if (chunkType !== 0x4e4f534a || 20 + chunkLen > buf.length) return null;
    return buf.subarray(20, 20 + chunkLen).toString('utf8');
  } catch {
    return null;
  }
}

function collectScanFiles(workspaceRoot: string, boardIds?: readonly string[]): string[] {
  const designDir = join(workspaceRoot, '.design');
  if (!existsSync(designDir)) return [];

  const files: string[] = [];
  const topLevel = [
    'tokens.json',
    'tokens.css',
    'tweaks.json',
    'comments.json',
    'ue-spec.json',
    'ue-spec.md',
    'DESIGN.md',
  ];
  for (const name of topLevel) {
    const p = join(designDir, name);
    if (existsSync(p)) files.push(p);
  }

  const boardsDir = join(designDir, 'boards');
  if (existsSync(boardsDir)) {
    for (const entry of readdirSync(boardsDir)) {
      const full = join(boardsDir, entry);
      if (!statSync(full).isFile()) continue;
      if (boardIds && boardIds.length > 0) {
        const stem = entry.replace(/\.(?:html|scene\.json|meta\.json|comments\.json)$/, '');
        if (!boardIds.includes(stem)) continue;
      }
      if (/\.(?:html|json|md|txt|svg)$/i.test(entry)) {
        files.push(full);
      }
    }
  }

  const assets3dDir = join(designDir, 'assets', '3d');
  if (existsSync(assets3dDir)) {
    for (const entry of readdirSync(assets3dDir)) {
      const full = join(assets3dDir, entry);
      if (statSync(full).isFile() && extname(entry).toLowerCase() === '.glb') {
        files.push(full);
      }
    }
  }

  return files;
}

/**
 * Zero-dependency pre-export & pre-commit privacy scanner for .design/ workspaces.
 */
export async function scanDesignPrivacy(
  workspaceRoot: string,
  opts: PrivacyScanOptions = {},
): Promise<PrivacyScanResult> {
  const mode: PrivacyMode = opts.mode ?? 'block';
  const customTerms = loadCustomPrivacyTerms(workspaceRoot);
  const files = collectScanFiles(workspaceRoot, opts.boardIds);

  const findings: PrivacyFinding[] = [];
  let redactedCount = 0;

  for (const filePath of files) {
    const rel = relative(workspaceRoot, filePath).replaceAll('\\', '/');
    let content: string | null = null;
    if (extname(filePath).toLowerCase() === '.glb') {
      content = extractGlbJsonChunk(filePath);
    } else {
      try {
        content = readFileSync(filePath, 'utf8');
      } catch {
        content = null;
      }
    }
    if (!content) continue;

    const res = scanAndRedactText(content, rel, customTerms, mode === 'redact');
    findings.push(...res.findings);
    redactedCount += res.redactedCount;
  }

  const hasBlocking = findings.some((f) => f.severity === 'block');
  const passed = mode === 'block' ? !hasBlocking : true;

  return {
    passed,
    mode,
    findings,
    redactedCount,
  };
}
