/**
 * Single-Source UE Spec Compiler: `specs/ue/ue-spec.json` ->
 *   1. `STANDARD.md` (human + coding-agent normative reference)
 *   2. `tokens/DesignSpec.swift` + `tokens/DesignSpecTests.swift` (iOS/watchOS parity)
 *   3. `tokens/DesignSpec.kt` + `tokens/DesignSpecTest.kt` (Android/KMP parity)
 *   4. `tokens/design-spec.ts` + `tokens/design-spec.test.mjs` (Web/TS parity)
 *   5. `scripts/render-ue-spec.mjs` (standalone zero-dependency generator + `--check` CI gate)
 *
 * Notice: `compileUeSpecArtifacts` and the emitted `render-ue-spec.mjs` share the exact same
 * deterministic renderer functions so running `node scripts/render-ue-spec.mjs --check` right
 * after handoff export exits 0, and hand-editing any derived file fails `--check` with exit 1.
 */
import type { ResolvedUeSpec, UeSpringCurve } from './index.ts';
import {
  DEFAULT_AUTHORITY_ORDER,
  DEFAULT_POPUP_LADDER,
  DEFAULT_SEMANTIC_STATES,
  DEFAULT_SPRINGS,
  DEFAULT_TERMINOLOGY,
  DEFAULT_TOAST_DURATIONS,
  DEFAULT_WAIT_THRESHOLDS,
} from './index.ts';

export interface CompiledUeSpecArtifacts {
  standardMd: string;
  swift: string;
  swiftTest: string;
  kotlin: string;
  kotlinTest: string;
  ts: string;
  tsTest: string;
  renderScript: string;
}

const GENERATED_HEADER =
  'Auto-generated from specs/ue/ue-spec.json by scripts/render-ue-spec.mjs. Do not edit by hand; update ue-spec.json and re-run the script.';

function toCamel(key: string): string {
  const cleaned = key
    .replace(/[^a-zA-Z0-9]+(.)/g, (_m, ch: string) => ch.toUpperCase())
    .replace(/^[^a-zA-Z]+/, '');
  if (!cleaned) return 'value';
  return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
}

function toPascal(key: string): string {
  const c = toCamel(key);
  return c.charAt(0).toUpperCase() + c.slice(1);
}

function normalizeHex6(raw: string): string | null {
  const trimmed = raw.trim();
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (m3?.[1]) {
    const [r, g, b] = m3[1].split('');
    return `${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const m6 = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (m6?.[1]) return m6[1].toUpperCase();
  const m8 = /^#([0-9a-fA-F]{6})[0-9a-fA-F]{2}$/.exec(trimmed);
  if (m8?.[1]) return m8[1].toUpperCase();
  return null;
}

function escapeDoubleQuoted(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function escapeKotlinString(str: string): string {
  return escapeDoubleQuoted(str).replace(/\$/g, '\\$');
}

function resolveSprings(spec: Partial<ResolvedUeSpec>): Record<string, UeSpringCurve> {
  return {
    ...DEFAULT_SPRINGS,
    ...(spec.motion?.springs ?? {}),
  };
}

export function renderStandardMd(spec: ResolvedUeSpec): string {
  const order = spec.authorityOrder ?? DEFAULT_AUTHORITY_ORDER;
  const wait = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
  const toast = spec.interaction.toastDurations ?? DEFAULT_TOAST_DURATIONS;
  const springs = resolveSprings(spec);
  const states = spec.semanticStates ?? DEFAULT_SEMANTIC_STATES;
  const popups = spec.popupLadder ?? DEFAULT_POPUP_LADDER;
  const terminology = spec.terminology ?? DEFAULT_TERMINOLOGY;
  const components = spec.components ?? [];

  const lines: string[] = [
    `<!-- ${GENERATED_HEADER} -->`,
    '',
    `# ${spec.brandName} — Design Standard`,
    '',
    'Single normative reference for humans and coding agents. Source of truth: `specs/ue/ue-spec.json`.',
    'After editing `specs/ue/ue-spec.json`, run `node scripts/render-ue-spec.mjs` (CI verifies with `--check`).',
    '',
    '## Resolution Order',
    '',
    ...order.map((a, i) => `${i + 1}. **${a.layer}** — ${a.rule}`),
    '',
    '## Colors',
    '',
    '| Role | Light | Dark |',
    '|---|---|---|',
    ...Object.keys({ ...spec.colors.light, ...spec.colors.dark }).map(
      (k) => `| \`${k}\` | \`${spec.colors.light[k] ?? '-'}\` | \`${spec.colors.dark[k] ?? '-'}\` |`,
    ),
    '',
    '## Typography',
    '',
    `- **Sans**: \`${spec.typography.fontSans}\``,
    `- **Mono**: \`${spec.typography.fontMono}\``,
    '',
    '| Role | Size | Line Height | Weight | Tracking |',
    '|---|---|---|---|---|',
    ...spec.typography.scale.map(
      (s) => `| \`${s.name}\` | ${s.sizePx}px | ${s.lineHeightPx}px | ${s.weight} | ${s.trackingEm}em |`,
    ),
    '',
    '## Spacing & Radii',
    '',
    `- **Base unit**: ${spec.spacing.baseUnitPx}px | **Allowed steps**: ${spec.spacing.scalePx.join(', ')}`,
    `- **Anchors**: pageMargin=${spec.spacing.pageMarginPx}px, sectionGap=${spec.spacing.sectionGapPx}px, cardPadding=${spec.spacing.cardPaddingPx}px`,
    `- **Radii**: sm=${spec.radii.sm}px, md=${spec.radii.md}px, lg=${spec.radii.lg}px, xl=${spec.radii.xl}px, pill=${spec.radii.pill}px`,
    `- **Min touch target**: ${spec.interaction.minTouchTargetPx}px`,
    '',
    '## Wait & Feedback Ladder',
    '',
    '| Threshold | Value | Rule |',
    '|---|---|---|',
    `| Press feedback | ${wait.pressMs} ms | Immediate press state; nothing else shifts |`,
    `| Show loading | ${wait.showMs} ms | Below this show nothing; above show skeleton (list) or ring (single action) |`,
    `| Minimum hold | ${wait.holdMs} ms | Once a spinner shows, keep it at least this long to prevent flicker |`,
    `| Explain in words | ${wait.sayMs} ms | State what is happening in plain copy |`,
    `| Offer way out | ${wait.wayOutMs} ms | Offer Cancel or Retry without discarding user input |`,
    `| Toast (plain / action) | ${toast.plainMs} ms / ${toast.withActionMs} ms | Auto-dismiss non-blocking confirmation |`,
    '',
    '## Motion & Springs',
    '',
    `- **Durations**: fast=${spec.motion.durationsMs.fast}ms, normal=${spec.motion.durationsMs.normal}ms, slow=${spec.motion.durationsMs.slow}ms`,
    `- **Reduced Motion**: ${spec.motion.reducedMotion}`,
    '',
    '| Spring | Purpose | Response (s) | Damping | Android Token |',
    '|---|---|---|---|---|',
    ...Object.entries(springs).map(
      ([k, s]) => `| \`${k}\` | ${s.purpose} | ${s.responseSec} | ${s.damping} | ${s.androidToken ?? '-'} |`,
    ),
    '',
    '## Semantic States',
    '',
    '| Key | Label | Tone | Dot | Copy (EN) | Copy (ZH) |',
    '|---|---|---|---|---|---|',
    ...states.map(
      (s) =>
        `| \`${s.key}\` | ${s.label} | ${s.tone ?? 'none'} | ${s.dot ? 'yes' : 'no'} | ${s.copy?.en ?? '-'} | ${s.copy?.zh ?? '-'} |`,
    ),
    '',
    '## Popup Escalation Ladder',
    '',
    'Pick the mildest surface that solves the task. A sheet never opens another sheet.',
    '',
    '| Kind | Use When | Dismiss | iOS | Android | Web |',
    '|---|---|---|---|---|---|',
    ...popups.map(
      (p) =>
        `| \`${p.kind}\` | ${p.useWhen} | ${p.dismiss} | ${p.ios ?? '-'} | ${p.android ?? '-'} | ${p.web ?? '-'} |`,
    ),
    '',
  ];

  if (components.length > 0) {
    lines.push('## Canonical Components (One Part Per Purpose)', '');
    lines.push('| Key | Name | Purpose | iOS | Android | Web |');
    lines.push('|---|---|---|---|---|---|');
    for (const c of components) {
      lines.push(
        `| \`${c.key}\` | ${c.name} | ${c.purpose} | ${c.ios ?? '-'} | ${c.android ?? '-'} | ${c.web ?? '-'} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Terminology & Copy Rules', '');
  for (const r of terminology.rules ?? []) {
    lines.push(`- **${r.scope}**: ${r.guidance}`);
  }
  if (terminology.terms && terminology.terms.length > 0) {
    lines.push('', '| Preferred (EN) | Preferred (ZH) | Meaning | Avoid |');
    lines.push('|---|---|---|---|');
    for (const t of terminology.terms) {
      const avoid = [...(t.forbidden?.en ?? []), ...(t.forbidden?.zh ?? [])].join(', ') || '-';
      lines.push(`| ${t.preferred.en} | ${t.preferred.zh ?? '-'} | ${t.meaning} | ${avoid} |`);
    }
  }
  lines.push('');

  return lines.join('\n');
}

export function renderSwiftSpec(spec: ResolvedUeSpec): string {
  const wait = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
  const toast = spec.interaction.toastDurations ?? DEFAULT_TOAST_DURATIONS;
  const springs = resolveSprings(spec);
  const states = spec.semanticStates ?? DEFAULT_SEMANTIC_STATES;
  const terms = spec.terminology?.terms ?? [];

  const o: string[] = [
    `// ${GENERATED_HEADER}`,
    '',
    'import CoreGraphics',
    'import Foundation',
    '',
    'public enum DesignSpec {',
    '    public enum Spacing {',
    `        public static let baseUnit: CGFloat = ${spec.spacing.baseUnitPx}`,
    `        public static let pageMargin: CGFloat = ${spec.spacing.pageMarginPx}`,
    `        public static let sectionGap: CGFloat = ${spec.spacing.sectionGapPx}`,
    `        public static let cardPadding: CGFloat = ${spec.spacing.cardPaddingPx}`,
    `        public static let steps: [CGFloat] = [${spec.spacing.scalePx.join(', ')}]`,
    '    }',
    '',
    '    public enum Radii {',
    `        public static let sm: CGFloat = ${spec.radii.sm}`,
    `        public static let md: CGFloat = ${spec.radii.md}`,
    `        public static let lg: CGFloat = ${spec.radii.lg}`,
    `        public static let xl: CGFloat = ${spec.radii.xl}`,
    `        public static let pill: CGFloat = ${spec.radii.pill}`,
    '    }',
    '',
    '    public enum Interaction {',
    `        public static let minTouchTarget: CGFloat = ${spec.interaction.minTouchTargetPx}`,
    '    }',
    '',
    '    /// 0xRRGGBB hex palette values for Light and Dark surfaces.',
    '    public enum Palette {',
  ];

  const colorKeys = Array.from(new Set([...Object.keys(spec.colors.light), ...Object.keys(spec.colors.dark)]));
  for (const k of colorKeys) {
    const camel = toCamel(k);
    const lHex = spec.colors.light[k] ? normalizeHex6(spec.colors.light[k]!) : null;
    const dHex = spec.colors.dark[k] ? normalizeHex6(spec.colors.dark[k]!) : null;
    if (lHex) o.push(`        public static let ${camel}Light: UInt32 = 0x${lHex}`);
    if (dHex) o.push(`        public static let ${camel}Dark: UInt32 = 0x${dHex}`);
  }

  o.push(
    '    }',
    '',
    '    /// Wait thresholds in seconds.',
    '    public enum Wait {',
    `        public static let press: Double = ${wait.pressMs / 1000}`,
    `        public static let show: Double = ${wait.showMs / 1000}`,
    `        public static let hold: Double = ${wait.holdMs / 1000}`,
    `        public static let say: Double = ${wait.sayMs / 1000}`,
    `        public static let wayOut: Double = ${wait.wayOutMs / 1000}`,
    '    }',
    '',
    '    /// Toast display durations in milliseconds.',
    '    public enum Toast {',
    `        public static let plainMs: UInt64 = ${toast.plainMs}`,
    `        public static let withActionMs: UInt64 = ${toast.withActionMs}`,
    '    }',
    '',
    '    public enum Motion {',
    `        public static let fastSeconds: Double = ${spec.motion.durationsMs.fast / 1000}`,
    `        public static let normalSeconds: Double = ${spec.motion.durationsMs.normal / 1000}`,
    `        public static let slowSeconds: Double = ${spec.motion.durationsMs.slow / 1000}`,
    '        public enum Spring {',
  );

  for (const [k, s] of Object.entries(springs)) {
    const camel = toCamel(k);
    o.push(`            /// ${s.purpose}`);
    o.push(`            public static let ${camel}Response: Double = ${s.responseSec}`);
    o.push(`            public static let ${camel}Damping: Double = ${s.damping}`);
  }

  o.push('        }', '    }', '}');
  o.push('', 'public enum DesignSemanticState: String, CaseIterable, Sendable {');
  for (const st of states) {
    o.push(`    case ${toCamel(st.key)} = "${escapeDoubleQuoted(st.key)}"`);
  }
  o.push('', '    public var showsDot: Bool {', '        switch self {');
  for (const st of states) {
    o.push(`        case .${toCamel(st.key)}: return ${st.dot ? 'true' : 'false'}`);
  }
  o.push('        }', '    }', '', '    public var tone: String? {', '        switch self {');
  for (const st of states) {
    o.push(`        case .${toCamel(st.key)}: return ${st.tone ? `"${escapeDoubleQuoted(st.tone)}"` : 'nil'}`);
  }
  o.push('        }', '    }', '}');

  if (terms.length > 0) {
    o.push('', 'public enum DesignTerms {');
    for (const t of terms) {
      const camel = toCamel(t.preferred.en);
      o.push(`    public static let ${camel}En: String = "${escapeDoubleQuoted(t.preferred.en)}"`);
      if (t.preferred.zh) {
        o.push(`    public static let ${camel}Zh: String = "${escapeDoubleQuoted(t.preferred.zh)}"`);
      }
    }
    o.push('}');
  }

  o.push('');
  return o.join('\n');
}

export function renderSwiftTests(spec: ResolvedUeSpec): string {
  const wait = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
  const states = spec.semanticStates ?? DEFAULT_SEMANTIC_STATES;
  const o: string[] = [
    `// ${GENERATED_HEADER}`,
    '',
    'import XCTest',
    '',
    'final class DesignSpecTests: XCTestCase {',
    '    func testSpacingAndTouchFloor() {',
    `        XCTAssertEqual(DesignSpec.Spacing.baseUnit, ${spec.spacing.baseUnitPx})`,
    `        XCTAssertEqual(DesignSpec.Spacing.pageMargin, ${spec.spacing.pageMarginPx})`,
    `        XCTAssertEqual(DesignSpec.Spacing.sectionGap, ${spec.spacing.sectionGapPx})`,
    `        XCTAssertEqual(DesignSpec.Interaction.minTouchTarget, ${spec.interaction.minTouchTargetPx})`,
    '    }',
    '',
    '    func testWaitLadderOrder() {',
    `        XCTAssertEqual(DesignSpec.Wait.press, ${wait.pressMs / 1000}, accuracy: 0.0001)`,
    `        XCTAssertEqual(DesignSpec.Wait.show, ${wait.showMs / 1000}, accuracy: 0.0001)`,
    `        XCTAssertEqual(DesignSpec.Wait.hold, ${wait.holdMs / 1000}, accuracy: 0.0001)`,
    `        XCTAssertEqual(DesignSpec.Wait.say, ${wait.sayMs / 1000}, accuracy: 0.0001)`,
    `        XCTAssertEqual(DesignSpec.Wait.wayOut, ${wait.wayOutMs / 1000}, accuracy: 0.0001)`,
    '        XCTAssertLessThan(DesignSpec.Wait.press, DesignSpec.Wait.show)',
    '        XCTAssertLessThan(DesignSpec.Wait.show, DesignSpec.Wait.say)',
    '        XCTAssertLessThan(DesignSpec.Wait.say, DesignSpec.Wait.wayOut)',
    '    }',
    '',
    '    func testSemanticStatesParity() {',
    `        XCTAssertEqual(DesignSemanticState.allCases.count, ${states.length})`,
    ...states.map(
      (s) => `        XCTAssertEqual(DesignSemanticState.${toCamel(s.key)}.showsDot, ${s.dot ? 'true' : 'false'})`,
    ),
    '    }',
    '}',
    '',
  ];
  return o.join('\n');
}

export function renderKotlinSpec(spec: ResolvedUeSpec): string {
  const wait = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
  const toast = spec.interaction.toastDurations ?? DEFAULT_TOAST_DURATIONS;
  const springs = resolveSprings(spec);
  const states = spec.semanticStates ?? DEFAULT_SEMANTIC_STATES;
  const terms = spec.terminology?.terms ?? [];

  const o: string[] = [
    `// ${GENERATED_HEADER}`,
    '',
    'package design.spec',
    '',
    'object DesignSpec {',
    '    object Spacing {',
    `        const val BASE_UNIT: Int = ${spec.spacing.baseUnitPx}`,
    `        const val PAGE_MARGIN: Int = ${spec.spacing.pageMarginPx}`,
    `        const val SECTION_GAP: Int = ${spec.spacing.sectionGapPx}`,
    `        const val CARD_PADDING: Int = ${spec.spacing.cardPaddingPx}`,
    `        val STEPS: List<Int> = listOf(${spec.spacing.scalePx.join(', ')})`,
    '    }',
    '',
    '    object Radii {',
    `        const val SM: Int = ${spec.radii.sm}`,
    `        const val MD: Int = ${spec.radii.md}`,
    `        const val LG: Int = ${spec.radii.lg}`,
    `        const val XL: Int = ${spec.radii.xl}`,
    `        const val PILL: Int = ${spec.radii.pill}`,
    '    }',
    '',
    '    object Interaction {',
    `        const val MIN_TOUCH_TARGET: Int = ${spec.interaction.minTouchTargetPx}`,
    '    }',
    '',
    '    object Palette {',
  ];

  const colorKeys = Array.from(new Set([...Object.keys(spec.colors.light), ...Object.keys(spec.colors.dark)]));
  for (const k of colorKeys) {
    const camel = toCamel(k);
    const lHex = spec.colors.light[k] ? normalizeHex6(spec.colors.light[k]!) : null;
    const dHex = spec.colors.dark[k] ? normalizeHex6(spec.colors.dark[k]!) : null;
    if (lHex) o.push(`        const val ${camel}Light: Long = 0xFF${lHex}L`);
    if (dHex) o.push(`        const val ${camel}Dark: Long = 0xFF${dHex}L`);
  }

  o.push(
    '    }',
    '',
    '    object Wait {',
    `        const val PRESS_MS: Long = ${wait.pressMs}L`,
    `        const val SHOW_MS: Long = ${wait.showMs}L`,
    `        const val HOLD_MS: Long = ${wait.holdMs}L`,
    `        const val SAY_MS: Long = ${wait.sayMs}L`,
    `        const val WAY_OUT_MS: Long = ${wait.wayOutMs}L`,
    '    }',
    '',
    '    object Toast {',
    `        const val PLAIN_MS: Long = ${toast.plainMs}L`,
    `        const val WITH_ACTION_MS: Long = ${toast.withActionMs}L`,
    '    }',
    '',
    '    object Motion {',
    `        const val FAST_MS: Int = ${spec.motion.durationsMs.fast}`,
    `        const val NORMAL_MS: Int = ${spec.motion.durationsMs.normal}`,
    `        const val SLOW_MS: Int = ${spec.motion.durationsMs.slow}`,
    '        object Spring {',
  );

  for (const [k, s] of Object.entries(springs)) {
    const camel = toCamel(k);
    o.push(`            /** ${s.purpose} */`);
    o.push(`            const val ${camel}ResponseSec: Double = ${s.responseSec}`);
    o.push(`            const val ${camel}Damping: Double = ${s.damping}`);
  }

  o.push('        }', '    }', '}');
  o.push('', 'enum class DesignSemanticState(val key: String, val showsDot: Boolean, val tone: String?) {');
  states.forEach((st, idx) => {
    const name = toPascal(st.key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
    const comma = idx === states.length - 1 ? ';' : ',';
    o.push(
      `    ${name}("${escapeKotlinString(st.key)}", ${st.dot ? 'true' : 'false'}, ${st.tone ? `"${escapeKotlinString(st.tone)}"` : 'null'})${comma}`,
    );
  });
  o.push('}');

  if (terms.length > 0) {
    o.push('', 'object DesignTerms {');
    for (const t of terms) {
      const camel = toCamel(t.preferred.en);
      o.push(`    const val ${camel}En: String = "${escapeKotlinString(t.preferred.en)}"`);
      if (t.preferred.zh) {
        o.push(`    const val ${camel}Zh: String = "${escapeKotlinString(t.preferred.zh)}"`);
      }
    }
    o.push('}');
  }

  o.push('');
  return o.join('\n');
}

export function renderKotlinTests(spec: ResolvedUeSpec): string {
  const wait = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
  const states = spec.semanticStates ?? DEFAULT_SEMANTIC_STATES;
  const o: string[] = [
    `// ${GENERATED_HEADER}`,
    '',
    'package design.spec',
    '',
    'import kotlin.test.Test',
    'import kotlin.test.assertEquals',
    'import kotlin.test.assertTrue',
    '',
    'class DesignSpecTest {',
    '    @Test',
    '    fun spacingAndTouchFloor() {',
    `        assertEquals(${spec.spacing.baseUnitPx}, DesignSpec.Spacing.BASE_UNIT)`,
    `        assertEquals(${spec.spacing.pageMarginPx}, DesignSpec.Spacing.PAGE_MARGIN)`,
    `        assertEquals(${spec.spacing.sectionGapPx}, DesignSpec.Spacing.SECTION_GAP)`,
    `        assertEquals(${spec.interaction.minTouchTargetPx}, DesignSpec.Interaction.MIN_TOUCH_TARGET)`,
    '    }',
    '',
    '    @Test',
    '    fun waitLadderOrder() {',
    `        assertEquals(${wait.pressMs}L, DesignSpec.Wait.PRESS_MS)`,
    `        assertEquals(${wait.showMs}L, DesignSpec.Wait.SHOW_MS)`,
    `        assertEquals(${wait.holdMs}L, DesignSpec.Wait.HOLD_MS)`,
    `        assertEquals(${wait.sayMs}L, DesignSpec.Wait.SAY_MS)`,
    `        assertEquals(${wait.wayOutMs}L, DesignSpec.Wait.WAY_OUT_MS)`,
    '        assertTrue(DesignSpec.Wait.PRESS_MS < DesignSpec.Wait.SHOW_MS)',
    '        assertTrue(DesignSpec.Wait.SHOW_MS < DesignSpec.Wait.SAY_MS)',
    '        assertTrue(DesignSpec.Wait.SAY_MS < DesignSpec.Wait.WAY_OUT_MS)',
    '    }',
    '',
    '    @Test',
    '    fun semanticStatesParity() {',
    `        assertEquals(${states.length}, DesignSemanticState.entries.size)`,
    ...states.map((s) => {
      const name = toPascal(s.key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
      return `        assertEquals(${s.dot ? 'true' : 'false'}, DesignSemanticState.${name}.showsDot)`;
    }),
    '    }',
    '}',
    '',
  ];
  return o.join('\n');
}

export function renderTypeScriptSpec(spec: ResolvedUeSpec): string {
  const wait = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
  const toast = spec.interaction.toastDurations ?? DEFAULT_TOAST_DURATIONS;
  const springs = resolveSprings(spec);
  const states = spec.semanticStates ?? DEFAULT_SEMANTIC_STATES;
  const popups = spec.popupLadder ?? DEFAULT_POPUP_LADDER;

  return [
    `// ${GENERATED_HEADER}`,
    '',
    'export const DESIGN_SPEC = ' +
      JSON.stringify(
        {
          brandName: spec.brandName,
          platform: spec.platform,
          spacing: spec.spacing,
          radii: spec.radii,
          colors: spec.colors,
          interaction: {
            minTouchTargetPx: spec.interaction.minTouchTargetPx,
            waitThresholds: wait,
            toastDurations: toast,
          },
          motion: {
            durationsMs: spec.motion.durationsMs,
            easings: spec.motion.easings,
            springs,
            reducedMotion: spec.motion.reducedMotion,
          },
          semanticStates: states,
          popupLadder: popups,
        },
        null,
        2,
      ) +
      ' as const;',
    '',
    'export type DesignSemanticStateKey = (typeof DESIGN_SPEC.semanticStates)[number]["key"];',
    '',
    'export function getSemanticState(key: DesignSemanticStateKey) {',
    '  return DESIGN_SPEC.semanticStates.find((s) => s.key === key);',
    '}',
    '',
  ].join('\n');
}

export function renderTypeScriptParityTest(spec: ResolvedUeSpec): string {
  const wait = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
  const states = spec.semanticStates ?? DEFAULT_SEMANTIC_STATES;
  return [
    `// ${GENERATED_HEADER}`,
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "import { dirname, join } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    '',
    'const here = dirname(fileURLToPath(import.meta.url));',
    "const specJson = JSON.parse(readFileSync(join(here, '..', 'specs', 'ue', 'ue-spec.json'), 'utf8'));",
    "const tsSource = readFileSync(join(here, 'design-spec.ts'), 'utf8');",
    '',
    "test('ue-spec.json wait ladder, spacing, and semantic states match compiled design-spec.ts', () => {",
    `  assert.equal(specJson.spacing.baseUnitPx, ${spec.spacing.baseUnitPx});`,
    `  assert.equal(specJson.spacing.pageMarginPx, ${spec.spacing.pageMarginPx});`,
    `  assert.equal(specJson.interaction.minTouchTargetPx, ${spec.interaction.minTouchTargetPx});`,
    `  assert.equal(specJson.interaction.waitThresholds.pressMs, ${wait.pressMs});`,
    `  assert.equal(specJson.interaction.waitThresholds.showMs, ${wait.showMs});`,
    `  assert.equal(specJson.interaction.waitThresholds.wayOutMs, ${wait.wayOutMs});`,
    `  assert.equal(specJson.semanticStates.length, ${states.length});`,
    `  assert.ok(tsSource.includes(${JSON.stringify(`"brandName": ${JSON.stringify(spec.brandName)}`)}));`,
    '});',
    '',
  ].join('\n');
}

/**
 * Generates a self-contained zero-dependency `scripts/render-ue-spec.mjs` CLI script that
 * regenerates STANDARD.md, DesignSpec.swift, DesignSpecTests.swift, DesignSpec.kt,
 * DesignSpecTest.kt, design-spec.ts, and design-spec.test.mjs from `specs/ue/ue-spec.json`,
 * and supports `--check` for CI drift enforcement.
 */
export function buildStandaloneRenderUeSpecScript(): string {
  return `#!/usr/bin/env node
/**
 * Regenerate platform design specs, parity tests, and STANDARD.md from specs/ue/ue-spec.json.
 *
 * Usage:
 *   node scripts/render-ue-spec.mjs          write all derived files
 *   node scripts/render-ue-spec.mjs --check  CI gate: fail if any derived file differs from ue-spec.json
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_PATH = join(ROOT, 'specs', 'ue', 'ue-spec.json');
const GENERATED_HEADER = ${JSON.stringify(GENERATED_HEADER)};

const DEFAULT_AUTHORITY_ORDER = ${JSON.stringify(DEFAULT_AUTHORITY_ORDER, null, 2)};
const DEFAULT_WAIT_THRESHOLDS = ${JSON.stringify(DEFAULT_WAIT_THRESHOLDS, null, 2)};
const DEFAULT_TOAST_DURATIONS = ${JSON.stringify(DEFAULT_TOAST_DURATIONS, null, 2)};
const DEFAULT_SPRINGS = ${JSON.stringify(DEFAULT_SPRINGS, null, 2)};
const DEFAULT_SEMANTIC_STATES = ${JSON.stringify(DEFAULT_SEMANTIC_STATES, null, 2)};
const DEFAULT_POPUP_LADDER = ${JSON.stringify(DEFAULT_POPUP_LADDER, null, 2)};
const DEFAULT_TERMINOLOGY = ${JSON.stringify(DEFAULT_TERMINOLOGY, null, 2)};

function toCamel(key) {
  const cleaned = key.replace(/[^a-zA-Z0-9]+(.)/g, (_m, ch) => ch.toUpperCase()).replace(/^[^a-zA-Z]+/, '');
  if (!cleaned) return 'value';
  return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
}

function toPascal(key) {
  const c = toCamel(key);
  return c.charAt(0).toUpperCase() + c.slice(1);
}

function normalizeHex6(raw) {
  const trimmed = String(raw || '').trim();
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (m3 && m3[1]) {
    const [r, g, b] = m3[1].split('');
    return (r + r + g + g + b + b).toUpperCase();
  }
  const m6 = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (m6 && m6[1]) return m6[1].toUpperCase();
  const m8 = /^#([0-9a-fA-F]{6})[0-9a-fA-F]{2}$/.exec(trimmed);
  if (m8 && m8[1]) return m8[1].toUpperCase();
  return null;
}

function escapeDoubleQuoted(str) {
  return String(str).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"').replace(/\\n/g, '\\\\n');
}

function escapeKotlinString(str) {
  return escapeDoubleQuoted(str).replace(/\\$/g, '\\\\$');
}

function resolveSprings(spec) {
  return { ...DEFAULT_SPRINGS, ...((spec.motion && spec.motion.springs) || {}) };
}

function renderStandardMd(spec) {
  const order = spec.authorityOrder || DEFAULT_AUTHORITY_ORDER;
  const wait = (spec.interaction && spec.interaction.waitThresholds) || DEFAULT_WAIT_THRESHOLDS;
  const toast = (spec.interaction && spec.interaction.toastDurations) || DEFAULT_TOAST_DURATIONS;
  const springs = resolveSprings(spec);
  const states = spec.semanticStates || DEFAULT_SEMANTIC_STATES;
  const popups = spec.popupLadder || DEFAULT_POPUP_LADDER;
  const terminology = spec.terminology || DEFAULT_TERMINOLOGY;
  const components = spec.components || [];

  const lines = [
    '<!-- ' + GENERATED_HEADER + ' -->',
    '',
    '# ' + spec.brandName + ' — Design Standard',
    '',
    'Single normative reference for humans and coding agents. Source of truth: \`specs/ue/ue-spec.json\`.',
    'After editing \`specs/ue/ue-spec.json\`, run \`node scripts/render-ue-spec.mjs\` (CI verifies with \`--check\`).',
    '',
    '## Resolution Order',
    '',
    ...order.map((a, i) => (i + 1) + '. **' + a.layer + '** — ' + a.rule),
    '',
    '## Colors',
    '',
    '| Role | Light | Dark |',
    '|---|---|---|',
    ...Object.keys({ ...spec.colors.light, ...spec.colors.dark }).map(
      (k) => '| \`' + k + '\` | \`' + (spec.colors.light[k] ?? '-') + '\` | \`' + (spec.colors.dark[k] ?? '-') + '\` |',
    ),
    '',
    '## Typography',
    '',
    '- **Sans**: \`' + spec.typography.fontSans + '\`',
    '- **Mono**: \`' + spec.typography.fontMono + '\`',
    '',
    '| Role | Size | Line Height | Weight | Tracking |',
    '|---|---|---|---|---|',
    ...spec.typography.scale.map(
      (s) => '| \`' + s.name + '\` | ' + s.sizePx + 'px | ' + s.lineHeightPx + 'px | ' + s.weight + ' | ' + s.trackingEm + 'em |',
    ),
    '',
    '## Spacing & Radii',
    '',
    '- **Base unit**: ' + spec.spacing.baseUnitPx + 'px | **Allowed steps**: ' + spec.spacing.scalePx.join(', '),
    '- **Anchors**: pageMargin=' + spec.spacing.pageMarginPx + 'px, sectionGap=' + spec.spacing.sectionGapPx + 'px, cardPadding=' + spec.spacing.cardPaddingPx + 'px',
    '- **Radii**: sm=' + spec.radii.sm + 'px, md=' + spec.radii.md + 'px, lg=' + spec.radii.lg + 'px, xl=' + spec.radii.xl + 'px, pill=' + spec.radii.pill + 'px',
    '- **Min touch target**: ' + spec.interaction.minTouchTargetPx + 'px',
    '',
    '## Wait & Feedback Ladder',
    '',
    '| Threshold | Value | Rule |',
    '|---|---|---|',
    '| Press feedback | ' + wait.pressMs + ' ms | Immediate press state; nothing else shifts |',
    '| Show loading | ' + wait.showMs + ' ms | Below this show nothing; above show skeleton (list) or ring (single action) |',
    '| Minimum hold | ' + wait.holdMs + ' ms | Once a spinner shows, keep it at least this long to prevent flicker |',
    '| Explain in words | ' + wait.sayMs + ' ms | State what is happening in plain copy |',
    '| Offer way out | ' + wait.wayOutMs + ' ms | Offer Cancel or Retry without discarding user input |',
    '| Toast (plain / action) | ' + toast.plainMs + ' ms / ' + toast.withActionMs + ' ms | Auto-dismiss non-blocking confirmation |',
    '',
    '## Motion & Springs',
    '',
    '- **Durations**: fast=' + spec.motion.durationsMs.fast + 'ms, normal=' + spec.motion.durationsMs.normal + 'ms, slow=' + spec.motion.durationsMs.slow + 'ms',
    '- **Reduced Motion**: ' + spec.motion.reducedMotion,
    '',
    '| Spring | Purpose | Response (s) | Damping | Android Token |',
    '|---|---|---|---|---|',
    ...Object.entries(springs).map(
      ([k, s]) => '| \`' + k + '\` | ' + s.purpose + ' | ' + s.responseSec + ' | ' + s.damping + ' | ' + (s.androidToken ?? '-') + ' |',
    ),
    '',
    '## Semantic States',
    '',
    '| Key | Label | Tone | Dot | Copy (EN) | Copy (ZH) |',
    '|---|---|---|---|---|---|',
    ...states.map(
      (s) =>
        '| \`' + s.key + '\` | ' + s.label + ' | ' + (s.tone ?? 'none') + ' | ' + (s.dot ? 'yes' : 'no') + ' | ' + ((s.copy && s.copy.en) ?? '-') + ' | ' + ((s.copy && s.copy.zh) ?? '-') + ' |',
    ),
    '',
    '## Popup Escalation Ladder',
    '',
    'Pick the mildest surface that solves the task. A sheet never opens another sheet.',
    '',
    '| Kind | Use When | Dismiss | iOS | Android | Web |',
    '|---|---|---|---|---|---|',
    ...popups.map(
      (p) =>
        '| \`' + p.kind + '\` | ' + p.useWhen + ' | ' + p.dismiss + ' | ' + (p.ios ?? '-') + ' | ' + (p.android ?? '-') + ' | ' + (p.web ?? '-') + ' |',
    ),
    '',
  ];

  if (components.length > 0) {
    lines.push('## Canonical Components (One Part Per Purpose)', '');
    lines.push('| Key | Name | Purpose | iOS | Android | Web |');
    lines.push('|---|---|---|---|---|---|');
    for (const c of components) {
      lines.push('| \`' + c.key + '\` | ' + c.name + ' | ' + c.purpose + ' | ' + (c.ios ?? '-') + ' | ' + (c.android ?? '-') + ' | ' + (c.web ?? '-') + ' |');
    }
    lines.push('');
  }

  lines.push('## Terminology & Copy Rules', '');
  for (const r of terminology.rules || []) {
    lines.push('- **' + r.scope + '**: ' + r.guidance);
  }
  if (terminology.terms && terminology.terms.length > 0) {
    lines.push('', '| Preferred (EN) | Preferred (ZH) | Meaning | Avoid |');
    lines.push('|---|---|---|---|');
    for (const t of terminology.terms) {
      const avoid = [...((t.forbidden && t.forbidden.en) || []), ...((t.forbidden && t.forbidden.zh) || [])].join(', ') || '-';
      lines.push('| ' + t.preferred.en + ' | ' + (t.preferred.zh ?? '-') + ' | ' + t.meaning + ' | ' + avoid + ' |');
    }
  }
  lines.push('');
  return lines.join('\\n');
}

function renderSwiftSpec(spec) {
  const wait = (spec.interaction && spec.interaction.waitThresholds) || DEFAULT_WAIT_THRESHOLDS;
  const toast = (spec.interaction && spec.interaction.toastDurations) || DEFAULT_TOAST_DURATIONS;
  const springs = resolveSprings(spec);
  const states = spec.semanticStates || DEFAULT_SEMANTIC_STATES;
  const terms = (spec.terminology && spec.terminology.terms) || [];

  const o = [
    '// ' + GENERATED_HEADER,
    '',
    'import CoreGraphics',
    'import Foundation',
    '',
    'public enum DesignSpec {',
    '    public enum Spacing {',
    '        public static let baseUnit: CGFloat = ' + spec.spacing.baseUnitPx,
    '        public static let pageMargin: CGFloat = ' + spec.spacing.pageMarginPx,
    '        public static let sectionGap: CGFloat = ' + spec.spacing.sectionGapPx,
    '        public static let cardPadding: CGFloat = ' + spec.spacing.cardPaddingPx,
    '        public static let steps: [CGFloat] = [' + spec.spacing.scalePx.join(', ') + ']',
    '    }',
    '',
    '    public enum Radii {',
    '        public static let sm: CGFloat = ' + spec.radii.sm,
    '        public static let md: CGFloat = ' + spec.radii.md,
    '        public static let lg: CGFloat = ' + spec.radii.lg,
    '        public static let xl: CGFloat = ' + spec.radii.xl,
    '        public static let pill: CGFloat = ' + spec.radii.pill,
    '    }',
    '',
    '    public enum Interaction {',
    '        public static let minTouchTarget: CGFloat = ' + spec.interaction.minTouchTargetPx,
    '    }',
    '',
    '    /// 0xRRGGBB hex palette values for Light and Dark surfaces.',
    '    public enum Palette {',
  ];
  const colorKeys = Array.from(new Set([...Object.keys(spec.colors.light), ...Object.keys(spec.colors.dark)]));
  for (const k of colorKeys) {
    const camel = toCamel(k);
    const lHex = spec.colors.light[k] ? normalizeHex6(spec.colors.light[k]) : null;
    const dHex = spec.colors.dark[k] ? normalizeHex6(spec.colors.dark[k]) : null;
    if (lHex) o.push('        public static let ' + camel + 'Light: UInt32 = 0x' + lHex);
    if (dHex) o.push('        public static let ' + camel + 'Dark: UInt32 = 0x' + dHex);
  }
  o.push(
    '    }',
    '',
    '    /// Wait thresholds in seconds.',
    '    public enum Wait {',
    '        public static let press: Double = ' + wait.pressMs / 1000,
    '        public static let show: Double = ' + wait.showMs / 1000,
    '        public static let hold: Double = ' + wait.holdMs / 1000,
    '        public static let say: Double = ' + wait.sayMs / 1000,
    '        public static let wayOut: Double = ' + wait.wayOutMs / 1000,
    '    }',
    '',
    '    /// Toast display durations in milliseconds.',
    '    public enum Toast {',
    '        public static let plainMs: UInt64 = ' + toast.plainMs,
    '        public static let withActionMs: UInt64 = ' + toast.withActionMs,
    '    }',
    '',
    '    public enum Motion {',
    '        public static let fastSeconds: Double = ' + spec.motion.durationsMs.fast / 1000,
    '        public static let normalSeconds: Double = ' + spec.motion.durationsMs.normal / 1000,
    '        public static let slowSeconds: Double = ' + spec.motion.durationsMs.slow / 1000,
    '        public enum Spring {',
  );
  for (const [k, s] of Object.entries(springs)) {
    const camel = toCamel(k);
    o.push('            /// ' + s.purpose);
    o.push('            public static let ' + camel + 'Response: Double = ' + s.responseSec);
    o.push('            public static let ' + camel + 'Damping: Double = ' + s.damping);
  }
  o.push('        }', '    }', '}');
  o.push('', 'public enum DesignSemanticState: String, CaseIterable, Sendable {');
  for (const st of states) o.push('    case ' + toCamel(st.key) + ' = "' + escapeDoubleQuoted(st.key) + '"');
  o.push('', '    public var showsDot: Bool {', '        switch self {');
  for (const st of states) o.push('        case .' + toCamel(st.key) + ': return ' + (st.dot ? 'true' : 'false'));
  o.push('        }', '    }', '', '    public var tone: String? {', '        switch self {');
  for (const st of states) o.push('        case .' + toCamel(st.key) + ': return ' + (st.tone ? '"' + escapeDoubleQuoted(st.tone) + '"' : 'nil'));
  o.push('        }', '    }', '}');
  if (terms.length > 0) {
    o.push('', 'public enum DesignTerms {');
    for (const t of terms) {
      const camel = toCamel(t.preferred.en);
      o.push('    public static let ' + camel + 'En: String = "' + escapeDoubleQuoted(t.preferred.en) + '"');
      if (t.preferred.zh) o.push('    public static let ' + camel + 'Zh: String = "' + escapeDoubleQuoted(t.preferred.zh) + '"');
    }
    o.push('}');
  }
  o.push('');
  return o.join('\\n');
}

function renderSwiftTests(spec) {
  const wait = (spec.interaction && spec.interaction.waitThresholds) || DEFAULT_WAIT_THRESHOLDS;
  const states = spec.semanticStates || DEFAULT_SEMANTIC_STATES;
  return [
    '// ' + GENERATED_HEADER,
    '',
    'import XCTest',
    '',
    'final class DesignSpecTests: XCTestCase {',
    '    func testSpacingAndTouchFloor() {',
    '        XCTAssertEqual(DesignSpec.Spacing.baseUnit, ' + spec.spacing.baseUnitPx + ')',
    '        XCTAssertEqual(DesignSpec.Spacing.pageMargin, ' + spec.spacing.pageMarginPx + ')',
    '        XCTAssertEqual(DesignSpec.Spacing.sectionGap, ' + spec.spacing.sectionGapPx + ')',
    '        XCTAssertEqual(DesignSpec.Interaction.minTouchTarget, ' + spec.interaction.minTouchTargetPx + ')',
    '    }',
    '',
    '    func testWaitLadderOrder() {',
    '        XCTAssertEqual(DesignSpec.Wait.press, ' + wait.pressMs / 1000 + ', accuracy: 0.0001)',
    '        XCTAssertEqual(DesignSpec.Wait.show, ' + wait.showMs / 1000 + ', accuracy: 0.0001)',
    '        XCTAssertEqual(DesignSpec.Wait.hold, ' + wait.holdMs / 1000 + ', accuracy: 0.0001)',
    '        XCTAssertEqual(DesignSpec.Wait.say, ' + wait.sayMs / 1000 + ', accuracy: 0.0001)',
    '        XCTAssertEqual(DesignSpec.Wait.wayOut, ' + wait.wayOutMs / 1000 + ', accuracy: 0.0001)',
    '        XCTAssertLessThan(DesignSpec.Wait.press, DesignSpec.Wait.show)',
    '        XCTAssertLessThan(DesignSpec.Wait.show, DesignSpec.Wait.say)',
    '        XCTAssertLessThan(DesignSpec.Wait.say, DesignSpec.Wait.wayOut)',
    '    }',
    '',
    '    func testSemanticStatesParity() {',
    '        XCTAssertEqual(DesignSemanticState.allCases.count, ' + states.length + ')',
    ...states.map((s) => '        XCTAssertEqual(DesignSemanticState.' + toCamel(s.key) + '.showsDot, ' + (s.dot ? 'true' : 'false') + ')'),
    '    }',
    '}',
    '',
  ].join('\\n');
}

function renderKotlinSpec(spec) {
  const wait = (spec.interaction && spec.interaction.waitThresholds) || DEFAULT_WAIT_THRESHOLDS;
  const toast = (spec.interaction && spec.interaction.toastDurations) || DEFAULT_TOAST_DURATIONS;
  const springs = resolveSprings(spec);
  const states = spec.semanticStates || DEFAULT_SEMANTIC_STATES;
  const terms = (spec.terminology && spec.terminology.terms) || [];

  const o = [
    '// ' + GENERATED_HEADER,
    '',
    'package design.spec',
    '',
    'object DesignSpec {',
    '    object Spacing {',
    '        const val BASE_UNIT: Int = ' + spec.spacing.baseUnitPx,
    '        const val PAGE_MARGIN: Int = ' + spec.spacing.pageMarginPx,
    '        const val SECTION_GAP: Int = ' + spec.spacing.sectionGapPx,
    '        const val CARD_PADDING: Int = ' + spec.spacing.cardPaddingPx,
    '        val STEPS: List<Int> = listOf(' + spec.spacing.scalePx.join(', ') + ')',
    '    }',
    '',
    '    object Radii {',
    '        const val SM: Int = ' + spec.radii.sm,
    '        const val MD: Int = ' + spec.radii.md,
    '        const val LG: Int = ' + spec.radii.lg,
    '        const val XL: Int = ' + spec.radii.xl,
    '        const val PILL: Int = ' + spec.radii.pill,
    '    }',
    '',
    '    object Interaction {',
    '        const val MIN_TOUCH_TARGET: Int = ' + spec.interaction.minTouchTargetPx,
    '    }',
    '',
    '    object Palette {',
  ];
  const colorKeys = Array.from(new Set([...Object.keys(spec.colors.light), ...Object.keys(spec.colors.dark)]));
  for (const k of colorKeys) {
    const camel = toCamel(k);
    const lHex = spec.colors.light[k] ? normalizeHex6(spec.colors.light[k]) : null;
    const dHex = spec.colors.dark[k] ? normalizeHex6(spec.colors.dark[k]) : null;
    if (lHex) o.push('        const val ' + camel + 'Light: Long = 0xFF' + lHex + 'L');
    if (dHex) o.push('        const val ' + camel + 'Dark: Long = 0xFF' + dHex + 'L');
  }
  o.push(
    '    }',
    '',
    '    object Wait {',
    '        const val PRESS_MS: Long = ' + wait.pressMs + 'L',
    '        const val SHOW_MS: Long = ' + wait.showMs + 'L',
    '        const val HOLD_MS: Long = ' + wait.holdMs + 'L',
    '        const val SAY_MS: Long = ' + wait.sayMs + 'L',
    '        const val WAY_OUT_MS: Long = ' + wait.wayOutMs + 'L',
    '    }',
    '',
    '    object Toast {',
    '        const val PLAIN_MS: Long = ' + toast.plainMs + 'L',
    '        const val WITH_ACTION_MS: Long = ' + toast.withActionMs + 'L',
    '    }',
    '',
    '    object Motion {',
    '        const val FAST_MS: Int = ' + spec.motion.durationsMs.fast,
    '        const val NORMAL_MS: Int = ' + spec.motion.durationsMs.normal,
    '        const val SLOW_MS: Int = ' + spec.motion.durationsMs.slow,
    '        object Spring {',
  );
  for (const [k, s] of Object.entries(springs)) {
    const camel = toCamel(k);
    o.push('            /** ' + s.purpose + ' */');
    o.push('            const val ' + camel + 'ResponseSec: Double = ' + s.responseSec);
    o.push('            const val ' + camel + 'Damping: Double = ' + s.damping);
  }
  o.push('        }', '    }', '}');
  o.push('', 'enum class DesignSemanticState(val key: String, val showsDot: Boolean, val tone: String?) {');
  states.forEach((st, idx) => {
    const name = toPascal(st.key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
    const comma = idx === states.length - 1 ? ';' : ',';
    o.push('    ' + name + '("' + escapeKotlinString(st.key) + '", ' + (st.dot ? 'true' : 'false') + ', ' + (st.tone ? '"' + escapeKotlinString(st.tone) + '"' : 'null') + ')' + comma);
  });
  o.push('}');
  if (terms.length > 0) {
    o.push('', 'object DesignTerms {');
    for (const t of terms) {
      const camel = toCamel(t.preferred.en);
      o.push('    const val ' + camel + 'En: String = "' + escapeKotlinString(t.preferred.en) + '"');
      if (t.preferred.zh) o.push('    const val ' + camel + 'Zh: String = "' + escapeKotlinString(t.preferred.zh) + '"');
    }
    o.push('}');
  }
  o.push('');
  return o.join('\\n');
}

function renderKotlinTests(spec) {
  const wait = (spec.interaction && spec.interaction.waitThresholds) || DEFAULT_WAIT_THRESHOLDS;
  const states = spec.semanticStates || DEFAULT_SEMANTIC_STATES;
  return [
    '// ' + GENERATED_HEADER,
    '',
    'package design.spec',
    '',
    'import kotlin.test.Test',
    'import kotlin.test.assertEquals',
    'import kotlin.test.assertTrue',
    '',
    'class DesignSpecTest {',
    '    @Test',
    '    fun spacingAndTouchFloor() {',
    '        assertEquals(' + spec.spacing.baseUnitPx + ', DesignSpec.Spacing.BASE_UNIT)',
    '        assertEquals(' + spec.spacing.pageMarginPx + ', DesignSpec.Spacing.PAGE_MARGIN)',
    '        assertEquals(' + spec.spacing.sectionGapPx + ', DesignSpec.Spacing.SECTION_GAP)',
    '        assertEquals(' + spec.interaction.minTouchTargetPx + ', DesignSpec.Interaction.MIN_TOUCH_TARGET)',
    '    }',
    '',
    '    @Test',
    '    fun waitLadderOrder() {',
    '        assertEquals(' + wait.pressMs + 'L, DesignSpec.Wait.PRESS_MS)',
    '        assertEquals(' + wait.showMs + 'L, DesignSpec.Wait.SHOW_MS)',
    '        assertEquals(' + wait.holdMs + 'L, DesignSpec.Wait.HOLD_MS)',
    '        assertEquals(' + wait.sayMs + 'L, DesignSpec.Wait.SAY_MS)',
    '        assertEquals(' + wait.wayOutMs + 'L, DesignSpec.Wait.WAY_OUT_MS)',
    '        assertTrue(DesignSpec.Wait.PRESS_MS < DesignSpec.Wait.SHOW_MS)',
    '        assertTrue(DesignSpec.Wait.SHOW_MS < DesignSpec.Wait.SAY_MS)',
    '        assertTrue(DesignSpec.Wait.SAY_MS < DesignSpec.Wait.WAY_OUT_MS)',
    '    }',
    '',
    '    @Test',
    '    fun semanticStatesParity() {',
    '        assertEquals(' + states.length + ', DesignSemanticState.entries.size)',
    ...states.map((s) => {
      const name = toPascal(s.key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
      return '        assertEquals(' + (s.dot ? 'true' : 'false') + ', DesignSemanticState.' + name + '.showsDot)';
    }),
    '    }',
    '}',
    '',
  ].join('\\n');
}

function renderTypeScriptSpec(spec) {
  const wait = (spec.interaction && spec.interaction.waitThresholds) || DEFAULT_WAIT_THRESHOLDS;
  const toast = (spec.interaction && spec.interaction.toastDurations) || DEFAULT_TOAST_DURATIONS;
  const springs = resolveSprings(spec);
  const states = spec.semanticStates || DEFAULT_SEMANTIC_STATES;
  const popups = spec.popupLadder || DEFAULT_POPUP_LADDER;
  return [
    '// ' + GENERATED_HEADER,
    '',
    'export const DESIGN_SPEC = ' +
      JSON.stringify(
        {
          brandName: spec.brandName,
          platform: spec.platform,
          spacing: spec.spacing,
          radii: spec.radii,
          colors: spec.colors,
          interaction: {
            minTouchTargetPx: spec.interaction.minTouchTargetPx,
            waitThresholds: wait,
            toastDurations: toast,
          },
          motion: {
            durationsMs: spec.motion.durationsMs,
            easings: spec.motion.easings,
            springs,
            reducedMotion: spec.motion.reducedMotion,
          },
          semanticStates: states,
          popupLadder: popups,
        },
        null,
        2,
      ) +
      ' as const;',
    '',
    'export type DesignSemanticStateKey = (typeof DESIGN_SPEC.semanticStates)[number]["key"];',
    '',
    'export function getSemanticState(key: DesignSemanticStateKey) {',
    '  return DESIGN_SPEC.semanticStates.find((s) => s.key === key);',
    '}',
    '',
  ].join('\\n');
}

function renderTypeScriptParityTest(spec) {
  const wait = (spec.interaction && spec.interaction.waitThresholds) || DEFAULT_WAIT_THRESHOLDS;
  const states = spec.semanticStates || DEFAULT_SEMANTIC_STATES;
  return [
    '// ' + GENERATED_HEADER,
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "import { dirname, join } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    '',
    'const here = dirname(fileURLToPath(import.meta.url));',
    "const specJson = JSON.parse(readFileSync(join(here, '..', 'specs', 'ue', 'ue-spec.json'), 'utf8'));",
    "const tsSource = readFileSync(join(here, 'design-spec.ts'), 'utf8');",
    '',
    "test('ue-spec.json wait ladder, spacing, and semantic states match compiled design-spec.ts', () => {",
    '  assert.equal(specJson.spacing.baseUnitPx, ' + spec.spacing.baseUnitPx + ');',
    '  assert.equal(specJson.spacing.pageMarginPx, ' + spec.spacing.pageMarginPx + ');',
    '  assert.equal(specJson.interaction.minTouchTargetPx, ' + spec.interaction.minTouchTargetPx + ');',
    '  assert.equal(specJson.interaction.waitThresholds.pressMs, ' + wait.pressMs + ');',
    '  assert.equal(specJson.interaction.waitThresholds.showMs, ' + wait.showMs + ');',
    '  assert.equal(specJson.interaction.waitThresholds.wayOutMs, ' + wait.wayOutMs + ');',
    '  assert.equal(specJson.semanticStates.length, ' + states.length + ');',
    '  assert.ok(tsSource.includes(' + JSON.stringify('"brandName": ' + JSON.stringify(spec.brandName)) + '));',
    '});',
    '',
  ].join('\\n');
}

const checkOnly = process.argv.includes('--check');
const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8'));
const outputs = [
  ['STANDARD.md', renderStandardMd(spec)],
  ['tokens/DesignSpec.swift', renderSwiftSpec(spec)],
  ['tokens/DesignSpecTests.swift', renderSwiftTests(spec)],
  ['tokens/DesignSpec.kt', renderKotlinSpec(spec)],
  ['tokens/DesignSpecTest.kt', renderKotlinTests(spec)],
  ['tokens/design-spec.ts', renderTypeScriptSpec(spec)],
  ['tokens/design-spec.test.mjs', renderTypeScriptParityTest(spec)],
];

const stale = [];
for (const [rel, content] of outputs) {
  const full = join(ROOT, rel);
  const current = existsSync(full) ? readFileSync(full, 'utf8') : null;
  if (current !== content) {
    if (checkOnly) {
      stale.push(rel);
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, 'utf8');
    }
  }
}

if (checkOnly) {
  if (stale.length > 0) {
    console.error('Drift detected between specs/ue/ue-spec.json and derived files:\\n  - ' + stale.join('\\n  - '));
    console.error('Run: node scripts/render-ue-spec.mjs');
    process.exit(1);
  }
  console.log('OK: all ' + outputs.length + ' derived files match specs/ue/ue-spec.json');
} else {
  console.log('Rendered ' + outputs.length + ' files from specs/ue/ue-spec.json');
}
`;
}

export function compileUeSpecArtifacts(spec: ResolvedUeSpec): CompiledUeSpecArtifacts {
  return {
    standardMd: renderStandardMd(spec),
    swift: renderSwiftSpec(spec),
    swiftTest: renderSwiftTests(spec),
    kotlin: renderKotlinSpec(spec),
    kotlinTest: renderKotlinTests(spec),
    ts: renderTypeScriptSpec(spec),
    tsTest: renderTypeScriptParityTest(spec),
    renderScript: buildStandaloneRenderUeSpecScript(),
  };
}
