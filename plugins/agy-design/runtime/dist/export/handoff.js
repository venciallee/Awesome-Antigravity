import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findChromiumBinary, RawCdpClient } from './cdp.js';
import { flattenAgyStartersToSemanticHtml } from './claude-design.js';
import { escapeXml, parseCssColor } from './pptx-ooxml.js';
import {
  DEFAULT_AUTHORITY_ORDER,
  DEFAULT_POPUP_LADDER,
  DEFAULT_SEMANTIC_STATES,
  DEFAULT_SPRINGS,
  DEFAULT_TERMINOLOGY,
  DEFAULT_TOAST_DURATIONS,
  DEFAULT_WAIT_THRESHOLDS,
} from '../spec-template/index.js';
                                                                
import { compileUeSpecArtifacts } from '../spec-template/spec-compiler.js';
import { buildInitialRatchetBaseline, buildVerifyUiStandardScript } from './ratchet-linter.js';
import {
  buildBoardsCatalogMd,
  buildOfflineGalleryIndexHtml,
  buildRetiredMd,
  buildTombstoneHtml,
  writeDesignDeltaLayer,
  writePrPromptPack,
} from './delivery-pack.js';
                                                           

                                   
               
               
               
 

                               
             
               
                
                   
                  
             
             
                  
                   
                       
                          
               
               
                   
                                      
 

/**
 * Formats a `data-screen-label` attribute value without double-prefixing boards
 * whose title already starts with a two-digit numeric prefix (e.g. `01 iOS Home`).
 */
export function formatScreenLabel(index1Based        , title        )         {
  const clean = title.trim();
  if (/^\d{2,}\s+/.test(clean)) return clean;
  return `${index1Based} ${clean}`;
}

/**
 * Sorts boards deterministically by canvas layout order `(y, x)` first, then
 * natural title order, then `id` — avoiding arbitrary raw alphabetical ID order
 * (e.g. `and-01` sorting ahead of `01 iOS`).
 */
export function sortBoardsForHandoff 
                                                           
 (boards              )      {
  return [...boards].sort((a, b) => {
    const hasCoordsA = typeof a.x === 'number' && Number.isFinite(a.x) && typeof a.y === 'number' && Number.isFinite(a.y);
    const hasCoordsB = typeof b.x === 'number' && Number.isFinite(b.x) && typeof b.y === 'number' && Number.isFinite(b.y);
    if (hasCoordsA && hasCoordsB) {
      if (a.y  !== b.y ) return a.y  - b.y ;
      if (a.x  !== b.x ) return a.x  - b.x ;
    } else if (hasCoordsA !== hasCoordsB) {
      return hasCoordsA ? -1 : 1;
    }
    const titleCmp = a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
    if (titleCmp !== 0) return titleCmp;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Strips all executable `<script>` blocks from view HTML and returns their
 * inline JS bodies separately so views remain 100% pure declarative markup.
 * Preserves non-executable data scripts (e.g., `application/octet-stream`).
 */
export function extractInlineScriptsFromHtml(html        )   
               
                             
  {
  const extractedScripts           = [];
  const cleaned = html.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    (full, attrs        , body        ) => {
      const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const mime = (typeMatch?.[1] ?? '').trim().toLowerCase();
      if (mime && mime !== 'text/javascript' && mime !== 'application/javascript' && mime !== 'module') {
        return full;
      }
      if (/\bsrc\s*=\s*["'][^"']+["']/i.test(attrs)) {
        return '';
      }
      const trimmed = body.trim();
      if (trimmed.length > 0) {
        extractedScripts.push(trimmed);
      }
      return '';
    },
  );
  return { html: cleaned, extractedScripts };
}

/**
 * Splits a board HTML document into pure declarative Light-DOM view HTML (zero `<script>`,
 * zero `<style>`, zero Google Fonts links) + extracted CSS + extracted inline scripts.
 */
export function splitBoardViewHtmlAndCss(
  html        ,
  externalCss         ,
)   
                       
                  
                             
                    
  {
  const { html: scriptFree, extractedScripts } = extractInlineScriptsFromHtml(html);

  // Strip external stylesheet links (e.g., Google Fonts / CDNs) to guarantee offline views
  const offlineHtml = scriptFree.replace(
    /<link\b[^>]*href\s*=\s*["'](?:https?:)?\/\/[^"']+["'][^>]*>/gi,
    '',
  );

  const cssBlocks           = [];
  const seenCss = new Set        ();
  const pushCss = (raw                    )       => {
    const trimmed = (raw ?? '').trim();
    if (!trimmed || seenCss.has(trimmed)) return;
    seenCss.add(trimmed);
    cssBlocks.push(trimmed);
  };

  pushCss(externalCss);

  const withoutStyles = offlineHtml.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css        ) => {
    pushCss(css);
    return '';
  });

  const bodyMatch = /<body\b([^>]*)>([\s\S]*?)<\/body>/i.exec(withoutStyles);
  const bodyAttrs = (bodyMatch?.[1] ?? '')
    .replace(/\bdata-(?:board-id|screen-label)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .trim();
  const rawBody = bodyMatch?.[2] ?? withoutStyles.replace(/<!DOCTYPE[^>]*>|<\/?(?:html|head|meta|title|link)\b[^>]*>/gi, '');

  return {
    viewBodyHtml: rawBody.trim(),
    viewCss: cssBlocks.join('\n\n'),
    extractedScripts,
    bodyAttrs,
  };
}

/**
 * Wraps separated board interaction logic in a clean ES module controller bound via
 * `[data-board-id]` / `[data-ue-id]` / `[data-action]` (never mixed into view HTML).
 */
export function wrapBoardLogicController(boardId        , logicCode        )         {
  const safeId = boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  const indented = logicCode
    .trim()
    .split('\n')
    .map((line) => (line.length > 0 ? `  ${line}` : ''))
    .join('\n');
  return [
    `/**`,
    ` * AGY Design Board Controller: ${safeId}`,
    ` * Separated logic layer for views/${safeId}.html (bind interactions via data-action / data-ue-id).`,
    ` */`,
    `export function mountBoardController(root = document) {`,
    `  const boardRoot = root.querySelector('[data-board-id="${safeId}"]') || root;`,
    `  const onAction = (action, handler) => {`,
    `    boardRoot.addEventListener('click', (event) => {`,
    `      const target = event.target && event.target.closest ? event.target.closest('[data-action="' + action + '"]') : null;`,
    `      if (target && boardRoot.contains(target)) handler(event, target);`,
    `    });`,
    `  };`,
    indented,
    `  return { boardId: ${JSON.stringify(safeId)}, boardRoot, onAction };`,
    `}`,
    ``,
  ].join('\n');
}

function loadComponentsFromDesignDir(designDir        )                     {
  const compDir = join(designDir, 'components');
  if (!existsSync(compDir)) return [];
  const names = new Set        ();
  for (const file of readdirSync(compDir).sort()) {
    if (file.endsWith('.html')) names.add(file.slice(0, -5));
    else if (file.endsWith('.css')) names.add(file.slice(0, -4));
  }
  const components                     = [];
  for (const name of Array.from(names).sort()) {
    const htmlPath = join(compDir, `${name}.html`);
    const cssPath = join(compDir, `${name}.css`);
    if (!existsSync(htmlPath)) continue;
    components.push({
      name,
      html: readFileSync(htmlPath, 'utf8'),
      css: existsSync(cssPath) ? readFileSync(cssPath, 'utf8') : undefined,
    });
  }
  return components;
}

                                  
             
                    
                       
                 
                   
                      
                     
                                                                                 
 

                                    
               
              
                
                
                                                         
                                          
                       
 

                              
             
                  
                       
                       
               
                                               
            
            
                
                 
                                                  
                       
                      
                        
                         
                       
                                                                     
                                                   
                        
                   
                     
                     
                        
                
                    
                      
                      
                        
                     
                           
 

                                  
                       
                       
                     
                                
                                                                                                 
                        
 

                               
                       
                       
                         
                       
                             
 

                              
                   
                    
          
                     
                                  
                                        
    
 

function shortHash(text        )         {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

export function readSyncMap(workspaceRoot        )              {
  const path = join(workspaceRoot, '.design', 'sync-map.json');
  if (!existsSync(path)) {
    return { schemaVersion: 1, updatedAt: new Date().toISOString(), figma: { nodes: {} } };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))                        ;
    return {
      schemaVersion: 1,
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      figma: {
        fileKey: parsed.figma?.fileKey,
        variableCollectionId: parsed.figma?.variableCollectionId,
        nodes: parsed.figma?.nodes ?? {},
      },
    };
  } catch {
    return { schemaVersion: 1, updatedAt: new Date().toISOString(), figma: { nodes: {} } };
  }
}

export function writeSyncMap(workspaceRoot        , syncMap             )         {
  const path = join(workspaceRoot, '.design', 'sync-map.json');
  mkdirSync(dirname(path), { recursive: true });
  const sortedNodes                               = {};
  for (const k of Object.keys(syncMap.figma.nodes).sort()) {
    sortedNodes[k] = syncMap.figma.nodes[k] ;
  }
  const normalized              = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    figma: {
      ...(syncMap.figma.fileKey ? { fileKey: syncMap.figma.fileKey } : {}),
      ...(syncMap.figma.variableCollectionId ? { variableCollectionId: syncMap.figma.variableCollectionId } : {}),
      nodes: sortedNodes,
    },
  };
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
  return path;
}

/**
 * Parses CSS custom properties (--name: value) from tokens.css into a lookup map.
 */
export function parseCssVariables(tokensCss        )                      {
  const vars = new Map                ();
  const re = /(--[a-zA-Z0-9-_]+)\s*:\s*([^;{}]+);/g;
  let m                        ;
  while ((m = re.exec(tokensCss)) !== null) {
    const k = m[1]?.trim();
    const v = m[2]?.trim();
    if (k && v) vars.set(k, v);
  }
  return vars;
}

/**
 * Resolves CSS var(--token, fallback) expressions deterministically using the token map.
 */
export function resolveCssVarsInString(input        , vars                     )         {
  return input.replace(/var\(\s*(--[a-zA-Z0-9-_]+)\s*(?:,\s*([^)]+))?\)/g, (_m, name        , fallback         ) => {
    return vars.get(name.trim()) ?? fallback?.trim() ?? '#141413';
  });
}

function flattenDtcgTokens(
  obj                         ,
  prefix           = [],
)                                                        {
  const out                                                        = [];
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('$') || !v || typeof v !== 'object') continue;
    const rec = v                           ;
    if ('$value' in rec) {
      out.push({
        path: [...prefix, k].join('-'),
        type: String(rec['$type'] ?? 'string'),
        value: rec['$value'],
      });
    } else {
      out.push(...flattenDtcgTokens(rec, [...prefix, k]));
    }
  }
  return out;
}

function compileMultiPlatformTokens(tokensJson                         , existingTokensCss        )   
                   
              
                       
                
                 
                                          
  {
  const flat = flattenDtcgTokens(tokensJson);
  const cssVars = parseCssVariables(existingTokensCss);

  if (flat.length === 0 && cssVars.size > 0) {
    for (const [k, v] of cssVars.entries()) {
      const cleanName = k.replace(/^--/, '');
      const isColor = v.startsWith('#') || v.startsWith('rgb');
      const isDim = /^-?[\d.]+(?:px|rem|em|pt)$/.test(v);
      flat.push({
        path: cleanName,
        type: isColor ? 'color' : isDim ? 'dimension' : 'string',
        value: v,
      });
    }
  }

  const cssLines = flat.map((t) => `  --${t.path}: ${String(t.value)};`);
  const css = existingTokensCss.trim()
    ? existingTokensCss
    : `:root {\n${cssLines.join('\n')}\n}\n`;

  const tailwindColors                         = {};
  const tailwindSpacing                         = {};
  const swiftLines           = ['import SwiftUI', '', 'public enum DesignTokens {'];
  const ktLines           = [
    'package design.tokens',
    '',
    'import androidx.compose.ui.graphics.Color',
    'import androidx.compose.ui.unit.dp',
    '',
    'object DesignTokens {',
  ];
  const variables                               = [];

  for (const t of flat) {
    const valStr = String(t.value);
    const camel = t.path.replace(/-([a-zA-Z0-9])/g, (_m, ch        ) => ch.toUpperCase());
    if (t.type === 'color' || valStr.startsWith('#')) {
      tailwindColors[t.path] = valStr;
      const parsed = parseCssColor(valStr);
      if (parsed) {
        const r = Number.parseInt(parsed.hex.slice(0, 2), 16) / 255;
        const g = Number.parseInt(parsed.hex.slice(2, 4), 16) / 255;
        const b = Number.parseInt(parsed.hex.slice(4, 6), 16) / 255;
        swiftLines.push(
          `  public static let ${camel} = Color(red: ${r.toFixed(4)}, green: ${g.toFixed(4)}, blue: ${b.toFixed(4)}, opacity: ${parsed.alpha.toFixed(3)})`,
        );
        const alphaHex = Math.round(parsed.alpha * 255).toString(16).padStart(2, '0').toUpperCase();
        ktLines.push(`  val ${camel} = Color(0x${alphaHex}${parsed.hex})`);
        variables.push({ name: t.path, type: 'COLOR', value: `#${parsed.hex}` });
      }
    } else if (t.type === 'dimension' || /^-?[\d.]+px$/.test(valStr)) {
      tailwindSpacing[t.path] = valStr;
      const num = Number.parseFloat(valStr);
      if (!Number.isNaN(num)) {
        swiftLines.push(`  public static let ${camel}: CGFloat = ${num}`);
        ktLines.push(`  val ${camel} = ${num}.dp`);
        variables.push({ name: t.path, type: 'FLOAT', value: num });
      }
    } else {
      variables.push({ name: t.path, type: 'STRING', value: valStr });
    }
  }
  swiftLines.push('}', '');
  ktLines.push('}', '');

  return {
    dtcgJson: JSON.stringify(tokensJson, null, 2),
    css,
    tailwindJson: JSON.stringify({ theme: { extend: { colors: tailwindColors, spacing: tailwindSpacing } } }, null, 2),
    swift: swiftLines.join('\n'),
    kotlin: ktLines.join('\n'),
    variables,
  };
}

function extractStaticGeometryFromHtml(board              )                      {
  const entries                      = [];
  const re = /<([a-zA-Z0-9-]+)\b([^>]*data-ue-id=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/\1>/gi;
  let m                        ;
  let yCursor = 32;
  while ((m = re.exec(board.html)) !== null) {
    const tag = (m[1] ?? 'div').toLowerCase();
    const attrs = m[2] ?? '';
    const ueId = m[3] ?? '';
    const inner = (m[4] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const role = /role=["']([^"']+)["']/i.exec(attrs)?.[1];
    const styleStr = /style=["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
    const tokensUsed           = [];
    const varRe = /var\(\s*(--[a-zA-Z0-9-_]+)/g;
    let vm                        ;
    while ((vm = varRe.exec(styleStr)) !== null) {
      if (vm[1]) tokensUsed.push(vm[1]);
    }
    const h = tag.startsWith('h') ? 44 : 36;
    entries.push({
      ueId,
      tag,
      role,
      text: inner.slice(0, 120) || undefined,
      rect: [24, yCursor, Math.max(120, board.widthPx - 48), h],
      styles: styleStr ? { inlineStyle: styleStr } : {},
      tokensUsed,
    });
    yCursor += h + 16;
  }
  return entries;
}

const CDP_GEOMETRY_SCRIPT = `(() => {
  const root = document.body.getBoundingClientRect();
  const out = [];
  for (const el of Array.from(document.querySelectorAll('[data-ue-id]'))) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const ueId = el.getAttribute('data-ue-id');
    const inlineStyle = el.getAttribute('style') || '';
    const tokensUsed = [];
    const re = /var\\(\\s*(--[a-zA-Z0-9-_]+)/g;
    let m;
    while ((m = re.exec(inlineStyle)) !== null) tokensUsed.push(m[1]);
    out.push({
      ueId,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      text: (el.textContent || '').trim().slice(0, 120) || undefined,
      rect: [Math.round(r.left - root.left), Math.round(r.top - root.top), Math.round(r.width), Math.round(r.height)],
      styles: {
        display: cs.display,
        flexDirection: cs.flexDirection,
        gap: cs.gap,
        padding: cs.padding,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        borderRadius: cs.borderRadius,
      },
      tokensUsed,
    });
  }
  return out;
})()`;

function synthesizeFallbackUeSpec(
  projectName        ,
  boards                         ,
  tokensCss        ,
)                 {
  const vars = parseCssVariables(tokensCss);
  const lightColors                         = {};
  for (const [k, v] of vars.entries()) {
    if (k.startsWith('--color-') && (v.startsWith('#') || v.startsWith('rgb'))) {
      lightColors[k.slice('--color-'.length)] = v;
    }
  }
  if (Object.keys(lightColors).length === 0) {
    lightColors.bgCanvas = '#FAF9F5';
    lightColors.bgSurface = '#FFFFFF';
    lightColors.textPrimary = '#141413';
    lightColors.accent = '#2563EB';
  }
  const firstPlatform = boards[0]?.platform;
  const specPlatform                             =
    firstPlatform === 'ios' || firstPlatform === 'android' || firstPlatform === 'miniprogram' || firstPlatform === 'web'
      ? firstPlatform
      : 'custom';
  return {
    schemaVersion: 1,
    id: 'synthesized',
    templateId: 'synthesized',
    name: projectName,
    brandName: projectName,
    platform: specPlatform,
    activePacks: [],
    generatedAt: new Date().toISOString(),
    defaults: {
      brandAccent: lightColors.accent ?? '#2563EB',
      density: 'comfortable',
      cornerStyle: 'rounded',
      motionFeel: 'fluid',
    },
    colors: { light: lightColors, dark: { ...lightColors } },
    typography: {
      fontSans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif',
      fontMono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      scale: [
        { name: 'title', sizePx: 28, lineHeightPx: 34, weight: 700, trackingEm: -0.02 },
        { name: 'headline', sizePx: 17, lineHeightPx: 22, weight: 600, trackingEm: -0.01 },
        { name: 'body', sizePx: 15, lineHeightPx: 22, weight: 400, trackingEm: 0 },
        { name: 'caption', sizePx: 12, lineHeightPx: 16, weight: 500, trackingEm: 0.01 },
      ],
    },
    spacing: {
      baseUnitPx: 4,
      scalePx: [0, 4, 8, 12, 16, 20, 24, 32],
      pageMarginPx: 16,
      sectionGapPx: 24,
      cardPaddingPx: 16,
    },
    radii: { sm: 6, md: 12, lg: 16, xl: 24, pill: 9999 },
    motion: {
      durationsMs: { fast: 150, normal: 240, slow: 360 },
      easings: {
        standard: 'cubic-bezier(0.2, 0, 0, 1)',
        snappy: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
        bouncy: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
        exit: 'cubic-bezier(0.4, 0, 1, 1)',
      },
      springs: { ...DEFAULT_SPRINGS },
      reducedMotion: '200ms fade or instant transition',
    },
    interaction: {
      minTouchTargetPx: specPlatform === 'android' ? 48 : 44,
      states: ['default', 'hover', 'focus-visible', 'active', 'disabled', 'loading'],
      waitThresholds: { ...DEFAULT_WAIT_THRESHOLDS },
      toastDurations: { ...DEFAULT_TOAST_DURATIONS },
    },
    authorityOrder: DEFAULT_AUTHORITY_ORDER,
    semanticStates: DEFAULT_SEMANTIC_STATES,
    popupLadder: DEFAULT_POPUP_LADDER,
    terminology: DEFAULT_TERMINOLOGY,
  };
}

function hydrateUeSpec(raw                         , fallback                )                 {
  const colors = (raw['colors']                                        ) ?? fallback.colors;
  const typography = (raw['typography']                                            ) ?? fallback.typography;
  const spacing = (raw['spacing']                                         ) ?? fallback.spacing;
  const radii = (raw['radii']                                       ) ?? fallback.radii;
  const rawMotion = (raw['motion']                                                 ) ?? {};
  const rawInteraction = (raw['interaction']                                                      ) ?? {};
  return {
    ...fallback,
    ...(raw                           ),
    brandName: String(raw['brandName'] ?? raw['name'] ?? fallback.brandName),
    colors: {
      light: colors.light ?? fallback.colors.light,
      dark: colors.dark ?? fallback.colors.dark,
      ...(colors.elevated ? { elevated: colors.elevated } : {}),
    },
    typography: {
      fontSans: typography.fontSans ?? fallback.typography.fontSans,
      fontMono: typography.fontMono ?? fallback.typography.fontMono,
      scale: Array.isArray(typography.scale) && typography.scale.length > 0 ? typography.scale : fallback.typography.scale,
    },
    spacing: { ...fallback.spacing, ...spacing },
    radii: { ...fallback.radii, ...radii },
    motion: {
      durationsMs: { ...fallback.motion.durationsMs, ...(rawMotion.durationsMs ?? {}) },
      easings: { ...fallback.motion.easings, ...(rawMotion.easings ?? {}) },
      springs: { ...DEFAULT_SPRINGS, ...(rawMotion.springs ?? {}) },
      reducedMotion: rawMotion.reducedMotion ?? fallback.motion.reducedMotion,
    },
    interaction: {
      minTouchTargetPx: rawInteraction.minTouchTargetPx ?? fallback.interaction.minTouchTargetPx,
      states: Array.isArray(rawInteraction.states) && rawInteraction.states.length > 0 ? rawInteraction.states : fallback.interaction.states,
      waitThresholds: { ...DEFAULT_WAIT_THRESHOLDS, ...(rawInteraction.waitThresholds ?? {}) },
      toastDurations: { ...DEFAULT_TOAST_DURATIONS, ...(rawInteraction.toastDurations ?? {}) },
    },
    authorityOrder:
      Array.isArray(raw['authorityOrder']) && raw['authorityOrder'].length > 0
        ? (raw['authorityOrder']                                    )
        : DEFAULT_AUTHORITY_ORDER,
    semanticStates:
      Array.isArray(raw['semanticStates']) && raw['semanticStates'].length > 0
        ? (raw['semanticStates']                                    )
        : DEFAULT_SEMANTIC_STATES,
    popupLadder:
      Array.isArray(raw['popupLadder']) && raw['popupLadder'].length > 0
        ? (raw['popupLadder']                                 )
        : DEFAULT_POPUP_LADDER,
    terminology: (raw['terminology']                                 ) ?? DEFAULT_TERMINOLOGY,
  };
}

/**
 * Generates the progressive-disclosure Coding Agent Handoff Bundle at .design/handoff/.
 */
export async function exportHandoffBundle(opts   
                      
                                  
                                              
                                    
                                      
                    
                                           
                    
 )                                                                                              {
  const warnings           = [];
  const outDir = opts.outputDir;
  mkdirSync(join(outDir, 'tokens'), { recursive: true });
  mkdirSync(join(outDir, 'components'), { recursive: true });
  mkdirSync(join(outDir, 'views'), { recursive: true });
  mkdirSync(join(outDir, 'logic'), { recursive: true });
  mkdirSync(join(outDir, 'geometry'), { recursive: true });
  mkdirSync(join(outDir, 'screenshots'), { recursive: true });
  mkdirSync(join(outDir, 'boards'), { recursive: true });
  mkdirSync(join(outDir, 'assets', '3d'), { recursive: true });
  mkdirSync(join(outDir, 'specs', 'ue'), { recursive: true });
  mkdirSync(join(outDir, 'scripts'), { recursive: true });
  mkdirSync(join(outDir, 'verification'), { recursive: true });

  // Layer 1: Design Tokens (tokens/tokens.{css,json,dtcg.json,tailwind.json,swift,kt} + root mirrors)
  const compiledTokens = compileMultiPlatformTokens(opts.tokensJson, opts.tokensCss);
  writeFileSync(join(outDir, 'tokens', 'tokens.dtcg.json'), compiledTokens.dtcgJson, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'tokens.json'), compiledTokens.dtcgJson, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'tokens.css'), compiledTokens.css, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'tokens.tailwind.json'), compiledTokens.tailwindJson, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'tokens.swift'), compiledTokens.swift, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'tokens.kt'), compiledTokens.kotlin, 'utf8');
  writeFileSync(join(outDir, 'tokens.css'), compiledTokens.css, 'utf8');
  writeFileSync(join(outDir, 'tokens.json'), compiledTokens.dtcgJson, 'utf8');

  // Layer 4 (shared): Navigation Flow Graph in logic/flows.json (+ root flows.json mirror)
  const flowsJsonText = JSON.stringify(opts.flows, null, 2);
  writeFileSync(join(outDir, 'logic', 'flows.json'), flowsJsonText, 'utf8');
  writeFileSync(join(outDir, 'flows.json'), flowsJsonText, 'utf8');

  // Copy workspace-level DESIGN.md and ue-spec.json into the universal handoff bundle when present
  const parentDesignDir = dirname(outDir);
  const srcDesignMd = join(parentDesignDir, 'DESIGN.md');
  const designMdText = existsSync(srcDesignMd)
    ? readFileSync(srcDesignMd, 'utf8')
    : `# ${opts.projectName} — Design System\n\nTokens: \`tokens/tokens.css\`, \`tokens/tokens.json\`.\nComponents: \`components/*.{html,css}\`.\nViews: pure declarative semantic Light-DOM HTML under \`views/*.html\`.\nLogic: separated controllers under \`logic/*.controller.js\` and \`logic/flows.json\`.\n`;
  writeFileSync(join(outDir, 'DESIGN.md'), designMdText, 'utf8');

  const srcUeSpec = join(parentDesignDir, 'ue-spec.json');
  const hasUeSpec = existsSync(srcUeSpec);
  const fallbackUeSpec = synthesizeFallbackUeSpec(opts.projectName, opts.boards, compiledTokens.css);
  const resolvedUeSpec                 = hasUeSpec
    ? hydrateUeSpec(readJsonSafe(srcUeSpec), fallbackUeSpec)
    : fallbackUeSpec;
  const serializedUeSpec = `${JSON.stringify(resolvedUeSpec, null, 2)}\n`;
  writeFileSync(join(outDir, 'specs', 'ue', 'ue-spec.json'), serializedUeSpec, 'utf8');
  writeFileSync(join(outDir, 'ue-spec.json'), serializedUeSpec, 'utf8');

  // Single-source UE spec compilation: STANDARD.md, Swift/Kotlin/TS specs + parity tests, and --check script
  const compiledSpec = compileUeSpecArtifacts(resolvedUeSpec);
  writeFileSync(join(outDir, 'STANDARD.md'), compiledSpec.standardMd, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'DesignSpec.swift'), compiledSpec.swift, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'DesignSpecTests.swift'), compiledSpec.swiftTest, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'DesignSpec.kt'), compiledSpec.kotlin, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'DesignSpecTest.kt'), compiledSpec.kotlinTest, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'design-spec.ts'), compiledSpec.ts, 'utf8');
  writeFileSync(join(outDir, 'tokens', 'design-spec.test.mjs'), compiledSpec.tsTest, 'utf8');
  writeFileSync(join(outDir, 'scripts', 'render-ue-spec.mjs'), compiledSpec.renderScript, 'utf8');

  // Ratchet compliance verifier + initial baseline for target repository CI
  writeFileSync(join(outDir, 'verification', 'verify-ui-standard.mjs'), buildVerifyUiStandardScript(), 'utf8');
  writeFileSync(join(outDir, 'verification', 'ui-standard-baseline.json'), buildInitialRatchetBaseline(), 'utf8');

  // Layer 2: Pure Reusable Semantic UI Components (`components/<name>.html` + `components/<name>.css`)
  const rawComponents = opts.components ?? loadComponentsFromDesignDir(parentDesignDir);
  const exportedComponents                                                     = [];
  for (const comp of rawComponents) {
    const safeName = comp.name.replace(/[^a-zA-Z0-9_-]/g, '-');
    const flattenedComp = flattenAgyStartersToSemanticHtml(comp.html, { label: comp.name });
    const splitComp = splitBoardViewHtmlAndCss(flattenedComp, comp.css);
    const compHtmlRel = `components/${safeName}.html`;
    const compCssRel = `components/${safeName}.css`;
    writeFileSync(join(outDir, compHtmlRel), `${splitComp.viewBodyHtml}\n`, 'utf8');
    writeFileSync(
      join(outDir, compCssRel),
      splitComp.viewCss ? `${splitComp.viewCss}\n` : `/* Component styles: ${safeName} */\n`,
      'utf8',
    );
    exportedComponents.push({ name: safeName, html: compHtmlRel, css: compCssRel });
  }

  const chromePath = findChromiumBinary();
  let cdp                      = null;
  let screenshotsTaken = 0;

  if (chromePath) {
    cdp = new RawCdpClient({ chromePath, deviceScaleFactor: 2 });
    try {
      await cdp.launch();
    } catch (err) {
      warnings.push(`Chromium launch failed during handoff (${String(err)}); omitting screenshots.`);
      cdp = null;
    }
  } else {
    warnings.push('Chromium not found: handoff bundle generated without PNG screenshots (static geometry maps used).');
  }

  const orderedBoards = sortBoardsForHandoff(opts.boards);
  const retiredBoards = opts.retiredBoards ?? [];
  const manifestBoards                                 = [];
  const exportedControllers           = [];
  const screenshotsByBoardId = new Map                ();
  try {
    for (let idx = 0; idx < orderedBoards.length; idx++) {
      const board = orderedBoards[idx] ;
      const screenLabel = formatScreenLabel(idx + 1, board.title);
      const semanticHtml = flattenAgyStartersToSemanticHtml(board.html, {
        label: board.title,
        screenIndex: idx + 1,
        platform: board.platform,
      });
      const split = splitBoardViewHtmlAndCss(semanticHtml, board.css);

      // Layer 3: Pure declarative semantic view (`views/<id>.html` + `views/<id>.css`, zero <script>)
      const viewHtmlRel = `views/${board.id}.html`;
      const viewCssRel = `views/${board.id}.css`;
      const compCssLinks = exportedComponents
        .map((c) => `  <link rel="stylesheet" href="../${c.css}"/>`)
        .join('\n');
      const bodyAttrStr = split.bodyAttrs ? ` ${split.bodyAttrs}` : '';
      const pureViewDoc = [
        `<!DOCTYPE html>`,
        `<html lang="en">`,
        `<head>`,
        `  <meta charset="utf-8"/>`,
        `  <meta name="viewport" content="width=device-width, initial-scale=1"/>`,
        `  <title>${escapeXml(board.title)}</title>`,
        `  <link rel="stylesheet" href="../tokens/tokens.css"/>`,
        ...(compCssLinks ? [compCssLinks] : []),
        `  <link rel="stylesheet" href="./${board.id}.css"/>`,
        `</head>`,
        `<body data-board-id="${escapeXml(board.id)}" data-screen-label="${escapeXml(screenLabel)}"${bodyAttrStr}>`,
        split.viewBodyHtml,
        `</body>`,
        `</html>`,
        ``,
      ].join('\n');
      writeFileSync(join(outDir, viewHtmlRel), pureViewDoc, 'utf8');
      writeFileSync(
        join(outDir, viewCssRel),
        split.viewCss ? `${split.viewCss}\n` : `/* View styles: ${board.id} */\n`,
        'utf8',
      );

      // Backward-compatible `boards/<id>.html` alias (pure script-free semantic Light-DOM w/ inline CSS for CDP & legacy consumers)
      const boardMirrorHtml = [
        `<!DOCTYPE html>`,
        `<html lang="en">`,
        `<head>`,
        `  <meta charset="utf-8"/>`,
        `  <title>${escapeXml(board.title)}</title>`,
        ...(compiledTokens.css ? [`  <style>${compiledTokens.css}</style>`] : []),
        ...(split.viewCss ? [`  <style>${split.viewCss}</style>`] : []),
        `</head>`,
        `<body data-board-id="${escapeXml(board.id)}" data-screen-label="${escapeXml(screenLabel)}"${bodyAttrStr}>`,
        split.viewBodyHtml,
        `</body>`,
        `</html>`,
        ``,
      ].join('\n');
      writeFileSync(join(outDir, 'boards', `${board.id}.html`), boardMirrorHtml, 'utf8');
      if (board.sceneJson) {
        writeFileSync(
          join(outDir, 'boards', `${board.id}.scene.json`),
          JSON.stringify(board.sceneJson, null, 2),
          'utf8',
        );
      }

      // Layer 4: Separated board logic controller (`logic/<id>.controller.js`)
      const logicParts = [
        ...(board.logicJs?.trim() ? [board.logicJs.trim()] : []),
        ...split.extractedScripts,
      ];
      let controllerRel                    ;
      if (logicParts.length > 0) {
        controllerRel = `logic/${board.id}.controller.js`;
        writeFileSync(
          join(outDir, controllerRel),
          wrapBoardLogicController(board.id, logicParts.join('\n\n')),
          'utf8',
        );
        exportedControllers.push(controllerRel);
      }

      let geometry                      = [];
      let screenshotRel                    ;

      if (cdp) {
        await cdp.setViewport(board.widthPx, board.heightPx, 2, board.platform === 'ios' || board.platform === 'android');
        await cdp.setContent(boardMirrorHtml);
        geometry = (await cdp.evaluate                     (CDP_GEOMETRY_SCRIPT)) ?? [];
        const png = await cdp.screenshot({ format: 'png' });
        screenshotRel = `screenshots/${board.id}.png`;
        writeFileSync(join(outDir, screenshotRel), png);
        screenshotsByBoardId.set(board.id, screenshotRel);
        screenshotsTaken++;
      } else {
        geometry = extractStaticGeometryFromHtml({ ...board, html: boardMirrorHtml });
      }

      const geoRel = `geometry/${board.id}.map.json`;
      writeFileSync(join(outDir, geoRel), JSON.stringify(geometry, null, 2), 'utf8');

      manifestBoards.push({
        id: board.id,
        uid: board.uid,
        title: board.title,
        platform: board.platform,
        status: board.status ?? 'draft',
        viewport: {
          width: board.widthPx,
          height: board.heightPx,
          safeAreaTop: board.safeAreaTop ?? 0,
          safeAreaBottom: board.safeAreaBottom ?? 0,
        },
        source: board.sceneJson ? `boards/${board.id}.scene.json` : `boards/${board.id}.html`,
        viewHtml: viewHtmlRel,
        viewCss: viewCssRel,
        ...(controllerRel ? { controller: controllerRel } : {}),
        screenshot: screenshotRel,
        geometryMap: geoRel,
        keyElements: geometry.slice(0, 20).map((g) => ({
          ueId: g.ueId,
          role: g.role ?? g.tag,
          label: g.text,
          rect: g.rect,
          tokens: g.tokensUsed,
        })),
      });
    }
  } finally {
    if (cdp) await cdp.close();
  }

  // Emit Tombstone redirect cards for retired/superseded boards so legacy links never silently break
  for (const retired of retiredBoards) {
    if (orderedBoards.some((b) => b.id === retired.id)) continue;
    const tombHtml = buildTombstoneHtml(retired);
    writeFileSync(join(outDir, 'views', `${retired.id}.html`), tombHtml, 'utf8');
    writeFileSync(join(outDir, 'boards', `${retired.id}.html`), tombHtml, 'utf8');
  }
  writeFileSync(join(outDir, 'RETIRED.md'), buildRetiredMd(retiredBoards), 'utf8');
  writeFileSync(join(outDir, 'BOARDS.md'), buildBoardsCatalogMd(orderedBoards, retiredBoards), 'utf8');
  writeFileSync(
    join(outDir, 'index.html'),
    buildOfflineGalleryIndexHtml({
      projectName: opts.projectName,
      boards: orderedBoards,
      retiredBoards,
      screenshotsByBoardId,
    }),
    'utf8',
  );

  // Emit PR-sized Agent execution prompts DAG (`prompts/00-read-first.md`, `01-design-package.md`, `02+`)
  const prPrompts = writePrPromptPack({
    outDir,
    projectName: opts.projectName,
    boards: orderedBoards,
    components: exportedComponents,
    flows: opts.flows,
    retiredBoards,
    exportedControllers,
  });

  const manifest = {
    schemaVersion: '1.2',
    project: {
      name: opts.projectName,
      exportedAt: new Date().toISOString(),
    },
    specSource: {
      json: 'specs/ue/ue-spec.json',
      standardMd: 'STANDARD.md',
      renderScript: 'scripts/render-ue-spec.mjs',
      ratchetVerifier: 'verification/verify-ui-standard.mjs',
      ratchetBaseline: 'verification/ui-standard-baseline.json',
    },
    tokenFiles: {
      json: 'tokens/tokens.json',
      dtcg: 'tokens/tokens.dtcg.json',
      css: 'tokens/tokens.css',
      tailwind: 'tokens/tokens.tailwind.json',
      swift: 'tokens/tokens.swift',
      kotlin: 'tokens/tokens.kt',
      swiftSpec: 'tokens/DesignSpec.swift',
      swiftSpecTests: 'tokens/DesignSpecTests.swift',
      kotlinSpec: 'tokens/DesignSpec.kt',
      kotlinSpecTests: 'tokens/DesignSpecTest.kt',
      tsSpec: 'tokens/design-spec.ts',
      tsSpecTests: 'tokens/design-spec.test.mjs',
    },
    modules: {
      tokens: ['tokens/tokens.css', 'tokens/tokens.json'],
      components: exportedComponents,
      views: orderedBoards.map((b) => ({ id: b.id, html: `views/${b.id}.html`, css: `views/${b.id}.css` })),
      logic: {
        flows: 'logic/flows.json',
        controllers: exportedControllers,
      },
    },
    deliveryPack: {
      galleryHtml: 'index.html',
      boardsCatalog: 'BOARDS.md',
      retiredCatalog: 'RETIRED.md',
      promptsReadFirst: 'prompts/00-read-first.md',
      prompts: prPrompts,
      designDeltaManifest: '.design-delta/manifest.json',
    },
    boards: manifestBoards,
    retiredBoards,
    flows: opts.flows,
    agentReadingOrder: [
      '1. Read prompts/00-read-first.md, STANDARD.md, and HANDOFF.md first.',
      '2. Land PR 01 (specs/ue/ue-spec.json + scripts/render-ue-spec.mjs --check + verification/verify-ui-standard.mjs) before UI edits.',
      '3. Inspect reusable UI building blocks under components/*.html and components/*.css.',
      '4. Read logic/flows.json and logic/*.controller.js to understand routes and state controllers.',
      '5. Execute prompts/02+ one PR at a time from views/<id>.html + views/<id>.css + geometry/<id>.map.json and run verify-ui-standard.mjs --update.',
    ],
  };
  const manifestJsonText = JSON.stringify(manifest, null, 2);
  writeFileSync(join(outDir, 'MANIFEST.json'), manifestJsonText, 'utf8');
  // On case-sensitive filesystems (Linux), also mirror lowercase manifest.json for universal tooling
  if (!existsSync(join(outDir, 'manifest.json'))) {
    writeFileSync(join(outDir, 'manifest.json'), manifestJsonText, 'utf8');
  }

  const handoffLines           = [
    `# ${opts.projectName} — Modular Design Handoff`,
    '',
    'This bundle enforces a **4-layer modular UI-vs-Logic architecture** plus a **single-source UE spec (`specs/ue/ue-spec.json`)**, **ratchet compliance gate (`verification/verify-ui-standard.mjs`)**, and **PR-sized Agent execution prompts (`prompts/`)**.',
    '',
    '## Module Architecture Map',
    '| Layer | Directory | Responsibility | Edit Independence |',
    '|---|---|---|---|',
    '| **0. Spec & Gates** | `specs/ue/`, `scripts/`, `verification/` | Single-source `ue-spec.json` -> `STANDARD.md` + Swift/Kotlin/TS specs & parity tests + `--check` drift gate + ratchet linter | Change one value in `ue-spec.json`; every target & CI check follows |',
    '| **1. Tokens** | `tokens/` | CSS variables (`tokens.css`), W3C DTCG (`tokens.json`, `tokens.dtcg.json`), Tailwind/Swift/Kotlin/TS targets | Re-theme globally without touching views or logic |',
    `| **2. Components** | \`components/\` | Pure semantic reusable UI parts (${exportedComponents.length} component${exportedComponents.length === 1 ? '' : 's'}: \`*.html\` + \`*.css\`) | Update shared UI once across every screen |`,
    `| **3. Views** | \`views/\` | Pure declarative Light-DOM screen views (${opts.boards.length} view${opts.boards.length === 1 ? '' : 's'}: \`<id>.html\` + \`<id>.css\`, 0 inline \`<script>\`) | Edit layout/copy safely without breaking state logic |`,
    `| **4. Logic** | \`logic/\` | Isolated JS controllers (${exportedControllers.length} controller${exportedControllers.length === 1 ? '' : 's'}: \`<id>.controller.js\` bound via \`data-action\`/\`data-ue-id\`) + \`flows.json\` | Modify behavior/routing independently of markup |`,
    '',
    '## Engineering Delivery Controls',
    '- `STANDARD.md` & `specs/ue/ue-spec.json`: Normative design standard (authority order, wait ladder, popup escalation, semantic states, terminology) — edit JSON and run `node scripts/render-ue-spec.mjs` (`--check` in CI).',
    '- `verification/verify-ui-standard.mjs` & `ui-standard-baseline.json`: Ratchet linter ("baseline only goes down") across Swift, Kotlin, and Web CSS/TSX.',
    `- \`prompts/00-read-first.md\` + ${prPrompts.length} ordered PR briefs (\`01-design-package.md\` .. \`${prPrompts[prPrompts.length - 1]?.file.replace(/^prompts\//, '') ?? '02-tokens-and-components.md'}\`).`,
    `- \`index.html\`, \`BOARDS.md\`, \`RETIRED.md\`: Offline visual gallery, active catalog, and ${retiredBoards.length} retired board tombstone(s).`,
    '- `.design-delta/manifest.json`, `COMMIT_MSG`, `PR_BODY.md`: Per-file SHA-256 manifest separating repo-bound files from human/agent-only guides.',
    '',
    '## Included Files',
    '- `tokens/tokens.css` & `tokens/tokens.json` (plus `tokens/tokens.{dtcg.json,tailwind.json,swift,kt}`, `DesignSpec.{swift,kt}`, `design-spec.ts`, and parity tests)',
    ...(exportedComponents.length > 0
      ? [`- \`components/*.html\` & \`components/*.css\`: ${exportedComponents.map((c) => `\`${c.name}\``).join(', ')}`]
      : ['- `components/`: Reusable pure UI components directory']),
    '- `views/*.html` & `views/*.css`: Pure declarative Light-DOM views (`boards/*.html` preserved as self-contained mirrors)',
    '- `logic/*.controller.js` & `logic/flows.json`: Separated interaction controllers and structured `FlowEdge` navigation graph',
    '- `DESIGN.md` & `STANDARD.md`: Design system tokens, semantic contract, and generated engineering standard',
    '- `specs/ue/ue-spec.json` (and root `ue-spec.json` mirror): Single-source UE/UI specification data',
    '- `SPEC.md`, `MANIFEST.json`, `geometry/*.map.json` & `screenshots/*.png`: Screen inventory, computed layout geometry, and visual references',
    '',
  ];
  writeFileSync(join(outDir, 'HANDOFF.md'), handoffLines.join('\n'), 'utf8');

  const specLines           = [
    `# ${opts.projectName} — Implementation Handoff Spec`,
    '',
    '## 1. Reading Order for Coding Agents',
    '1. Read `prompts/00-read-first.md` and `STANDARD.md` (derived from `specs/ue/ue-spec.json`).',
    '2. Land PR 01 (`prompts/01-design-package.md`) and enable `node scripts/render-ue-spec.mjs --check` + `node verification/verify-ui-standard.mjs --root .` in CI.',
    '3. Review shared components in `components/*.html` and `components/*.css`.',
    '4. Scaffold routes and controllers from `logic/flows.json` and `logic/*.controller.js`.',
    '5. Implement views incrementally using `prompts/03+`, `views/<id>.html`, `views/<id>.css`, and `geometry/<id>.map.json`.',
    '',
    '## 2. Screen Inventory',
    '| Board ID | Title | Platform | Viewport | View | Logic Controller | Geometry Map |',
    '|---|---|---|---|---|---|---|',
    ...orderedBoards.map((b) => {
      const hasCtrl = exportedControllers.includes(`logic/${b.id}.controller.js`);
      return `| \`${b.id}\` | ${b.title} | ${b.platform} | ${b.widthPx}x${b.heightPx} | \`views/${b.id}.html\` | ${hasCtrl ? `\`logic/${b.id}.controller.js\`` : '-'} | \`geometry/${b.id}.map.json\` |`;
    }),
    '',
    '## 3. Navigation Flows',
    ...(opts.flows.length === 0
      ? ['No interactive flow edges defined.']
      : [
          '| Edge ID | From Board | Trigger (`data-ue-id`) | Target / Branches | Transition |',
          '|---|---|---|---|---|',
          ...opts.flows.map((f) => {
            const target = f.branches?.length
              ? f.branches.map((br) => `${br.condition ?? 'default'} -> \`${br.toBoard}\``).join('; ')
              : `\`${f.toBoard ?? ''}\``;
            return `| \`${f.id}\` | \`${f.fromBoard}\` | \`${f.triggerUeId ?? '-'}\` | ${target} | ${f.transition ?? 'push'} |`;
          }),
        ]),
    '',
  ];
  writeFileSync(join(outDir, 'SPEC.md'), specLines.join('\n'), 'utf8');

  // Compute .design-delta/manifest.json AFTER all other files are written so SHA-256 hashes cover every repo-bound file
  const deltaRes = writeDesignDeltaLayer({
    outDir,
    projectName: opts.projectName,
    boardCount: orderedBoards.length,
    retiredCount: retiredBoards.length,
    componentCount: exportedComponents.length,
    tokenCount: compiledTokens.variables.length,
    promptCount: prPrompts.length,
  });

  return {
    outputPath: outDir,
    warnings,
    stats: {
      boards: opts.boards.length,
      retiredBoards: retiredBoards.length,
      views: opts.boards.length,
      components: exportedComponents.length,
      controllers: exportedControllers.length,
      flows: opts.flows.length,
      screenshots: screenshotsTaken,
      tokens: compiledTokens.variables.length,
      prompts: prPrompts.length,
      repoDeltaFiles: deltaRes.repoFileCount,
    },
  };
}

/**
 * Tier 1 Figma Interop: Layered SVG (<g id="ue-...">) with all CSS vars resolved into literal colors.
 */
export function buildFigmaLayeredSvg(
  boards                         ,
  tokensCss        ,
  outputPath        ,
)                                                                                     {
  const vars = parseCssVariables(tokensCss);
  const gap = 80;
  let totalWidth = 0;
  let maxHeight = 0;
  for (const b of boards) {
    totalWidth += b.widthPx + gap;
    maxHeight = Math.max(maxHeight, b.heightPx);
  }
  totalWidth = Math.max(1, totalWidth - gap);
  maxHeight = Math.max(1, maxHeight);

  const groups           = [];
  let cursorX = 0;
  let layerCount = 0;

  for (const b of boards) {
    const resolvedHtml = resolveCssVarsInString(b.html, vars);
    const bgMatch = /background(?:-color)?\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i.exec(resolvedHtml);
    const bgColor = bgMatch?.[1] ?? '#FAF9F5';

    const childEls           = [
      `<rect x="0" y="0" width="${b.widthPx}" height="${b.heightPx}" rx="12" fill="${escapeXml(bgColor)}" stroke="#D6D3CB" stroke-width="1"/>`,
    ];

    let itemY = 48;
    const svgRe = /<svg\b[^>]*>([\s\S]*?)<\/svg>/gi;
    let sm                        ;
    while ((sm = svgRe.exec(resolvedHtml)) !== null) {
      const inner = sm[1] ?? '';
      const ueId = /data-ue-id=["']([^"']+)["']/.exec(sm[0])?.[1] ?? `ue-svg-${++layerCount}`;
      childEls.push(`<g id="${escapeXml(ueId)}" transform="translate(24, ${itemY})">${inner}</g>`);
      itemY += 120;
    }

    const blockRe = /<(h1|h2|h3|p|button|a|div)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let bm                        ;
    while ((bm = blockRe.exec(resolvedHtml)) !== null) {
      const tag = (bm[1] ?? 'div').toLowerCase();
      const attrs = bm[2] ?? '';
      const rawInner = bm[3] ?? '';
      if (tag === 'div' && /<(?:div|h1|h2|h3|p|button|svg)/i.test(rawInner)) continue;
      const text = rawInner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const ueId = /data-ue-id=["']([^"']+)["']/.exec(attrs)?.[1] ?? `ue-${tag}-${++layerCount}`;
      const fontSize = tag === 'h1' ? 30 : tag === 'h2' ? 22 : tag === 'h3' ? 18 : 15;
      const styleAttr = /style=["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const fillCol = /(?<![a-z-])color\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i.exec(styleAttr)?.[1] ?? '#141413';
      const boxBg = /background(?:-color)?\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i.exec(styleAttr)?.[1];

      if (tag === 'button' || boxBg) {
        const btnFill = boxBg ?? '#D97757';
        const btnTextCol = tag === 'button' && !styleAttr.includes('color:') ? '#FAF9F5' : fillCol;
        childEls.push(
          `<g id="${escapeXml(ueId)}">` +
            `<rect x="24" y="${itemY}" width="${Math.max(140, b.widthPx - 48)}" height="44" rx="10" fill="${escapeXml(btnFill)}"/>` +
            `<text x="40" y="${itemY + 27}" font-family="system-ui, sans-serif" font-size="${fontSize}" font-weight="600" fill="${escapeXml(btnTextCol)}">${escapeXml(text)}</text>` +
            `</g>`,
        );
        itemY += 58;
      } else {
        childEls.push(
          `<g id="${escapeXml(ueId)}">` +
            `<text x="24" y="${itemY + fontSize}" font-family="system-ui, sans-serif" font-size="${fontSize}" font-weight="${tag.startsWith('h') ? '700' : '400'}" fill="${escapeXml(fillCol)}">${escapeXml(text)}</text>` +
            `</g>`,
        );
        itemY += Math.round(fontSize * 1.65);
      }
      if (itemY > b.heightPx - 24) break;
    }

    groups.push(
      `<g id="ue-board-${escapeXml(b.id)}" transform="translate(${cursorX}, 0)">` +
        `${childEls.join('\n  ')}` +
        `</g>`,
    );
    cursorX += b.widthPx + gap;
  }

  const svgDoc =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${maxHeight}" viewBox="0 0 ${totalWidth} ${maxHeight}">\n` +
    `${groups.join('\n')}\n</svg>\n`;

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, svgDoc, 'utf8');

  return {
    outputPath,
    warnings: [],
    stats: { boards: boards.length, layers: layerCount, width: totalWidth, height: maxHeight },
  };
}

/**
 * Tier 2 Figma Interop: Generates figma-ir.json with stable syncKey (${boardUid||boardId}::${ueId})
 * and pre-populated figmaNodeId mappings from .design/sync-map.json for idempotent reconciliation.
 */
export async function buildFigmaIrJson(opts   
                         
                                  
                                      
                    
                     
 )                                                                                              {
  const vars = parseCssVariables(opts.tokensCss);
  const compiledTokens = compileMultiPlatformTokens(opts.tokensJson, opts.tokensCss);
  const warnings           = [];
  const figmaBoards                = [];
  const syncMap = opts.workspaceRoot ? readSyncMap(opts.workspaceRoot) : null;
  const nowIso = new Date().toISOString();

  let cursorX = 0;
  for (const board of opts.boards) {
    const boardAnchor = board.uid || board.id;
    const boardSyncKey = `${boardAnchor}::__board__`;
    const resolvedHtml = resolveCssVarsInString(board.html, vars);
    const children                = [];
    let yCursor = 32;

    const svgRe = /<svg\b[^>]*>[\s\S]*?<\/svg>/gi;
    let sm                        ;
    let idx = 0;
    while ((sm = svgRe.exec(resolvedHtml)) !== null) {
      const markup = sm[0];
      const ueId = /data-ue-id=["']([^"']+)["']/.exec(markup)?.[1] ?? `${board.id}-svg-${++idx}`;
      const syncKey = `${boardAnchor}::${ueId}`;
      const hash = shortHash(markup);
      const existing = syncMap?.figma.nodes[syncKey];
      children.push({
        id: ueId,
        syncKey,
        figmaNodeId: existing?.figmaNodeId,
        contentHash: hash,
        name: ueId,
        type: 'SVG',
        x: 24,
        y: yCursor,
        width: 120,
        height: 120,
        svgMarkup: markup.includes('xmlns=')
          ? markup
          : markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'),
      });
      if (syncMap) {
        syncMap.figma.nodes[syncKey] = {
          figmaNodeId: existing?.figmaNodeId,
          figmaPageId: existing?.figmaPageId,
          lastSyncedHash: hash,
          lastSyncedAt: nowIso,
        };
      }
      yCursor += 136;
    }

    const blockRe = /<(h1|h2|h3|p|button|section|div)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let bm                        ;
    while ((bm = blockRe.exec(resolvedHtml)) !== null) {
      const tag = (bm[1] ?? 'div').toLowerCase();
      const attrs = bm[2] ?? '';
      const inner = bm[3] ?? '';
      if ((tag === 'div' || tag === 'section') && /<(?:div|section|h1|h2|h3|p|button|svg)/i.test(inner)) {
        continue;
      }
      const text = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;

      const ueId = /data-ue-id=["']([^"']+)["']/.exec(attrs)?.[1] ?? `${board.id}-${tag}-${++idx}`;
      const syncKey = `${boardAnchor}::${ueId}`;
      const styleAttr = /style=["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const bgParsed = parseCssColor(/background(?:-color)?\s*:\s*([^;]+)/i.exec(styleAttr)?.[1]);
      const colParsed = parseCssColor(/(?<![a-z-])color\s*:\s*([^;]+)/i.exec(styleAttr)?.[1]);
      const fontSize = tag === 'h1' ? 30 : tag === 'h2' ? 22 : tag === 'h3' ? 18 : 15;
      const fontWeight = tag.startsWith('h') || tag === 'button' ? 600 : 400;
      const nodeHash = shortHash(`${tag}:${text}:${styleAttr}`);
      const existing = syncMap?.figma.nodes[syncKey];

      if (tag === 'button' || bgParsed) {
        const labelSyncKey = `${boardAnchor}::${ueId}-label`;
        const labelExisting = syncMap?.figma.nodes[labelSyncKey];
        children.push({
          id: ueId,
          syncKey,
          figmaNodeId: existing?.figmaNodeId,
          contentHash: nodeHash,
          name: ueId,
          type: 'FRAME',
          x: 24,
          y: yCursor,
          width: Math.max(140, board.widthPx - 48),
          height: 48,
          layoutMode: 'HORIZONTAL',
          itemSpacing: 8,
          paddingTop: 12,
          paddingBottom: 12,
          paddingLeft: 16,
          paddingRight: 16,
          primaryAxisAlignItems: 'CENTER',
          counterAxisAlignItems: 'CENTER',
          cornerRadius: 10,
          fillHex: bgParsed?.hex ?? 'D97757',
          fillAlpha: bgParsed?.alpha ?? 1,
          children: [
            {
              id: `${ueId}-label`,
              syncKey: labelSyncKey,
              figmaNodeId: labelExisting?.figmaNodeId,
              contentHash: shortHash(text),
              name: `${ueId}-label`,
              type: 'TEXT',
              x: 0,
              y: 0,
              width: Math.max(100, board.widthPx - 80),
              height: 24,
              text,
              fontSize,
              fontWeight,
              fontFamily: 'Inter',
              textColorHex: colParsed?.hex ?? (tag === 'button' ? 'FAF9F5' : '141413'),
            },
          ],
        });
        yCursor += 62;
      } else {
        children.push({
          id: ueId,
          syncKey,
          figmaNodeId: existing?.figmaNodeId,
          contentHash: nodeHash,
          name: ueId,
          type: 'TEXT',
          x: 24,
          y: yCursor,
          width: Math.max(120, board.widthPx - 48),
          height: Math.round(fontSize * 1.5),
          text,
          fontSize,
          fontWeight,
          fontFamily: 'Inter',
          textColorHex: colParsed?.hex ?? '141413',
        });
        yCursor += Math.round(fontSize * 1.8);
      }

      if (syncMap) {
        syncMap.figma.nodes[syncKey] = {
          figmaNodeId: existing?.figmaNodeId,
          figmaPageId: existing?.figmaPageId,
          lastSyncedHash: nodeHash,
          lastSyncedAt: nowIso,
        };
      }
    }

    const boardHash = shortHash(resolvedHtml);
    const existingBoard = syncMap?.figma.nodes[boardSyncKey];
    figmaBoards.push({
      id: board.id,
      syncKey: boardSyncKey,
      figmaNodeId: existingBoard?.figmaNodeId,
      contentHash: boardHash,
      name: board.title,
      type: 'FRAME',
      x: cursorX,
      y: 0,
      width: board.widthPx,
      height: board.heightPx,
      layoutMode: 'VERTICAL',
      itemSpacing: 16,
      paddingTop: board.safeAreaTop ?? 24,
      paddingBottom: board.safeAreaBottom ?? 24,
      paddingLeft: 24,
      paddingRight: 24,
      fillHex: 'FAF9F5',
      fillAlpha: 1,
      children,
    });
    if (syncMap) {
      syncMap.figma.nodes[boardSyncKey] = {
        figmaNodeId: existingBoard?.figmaNodeId,
        figmaPageId: existingBoard?.figmaPageId,
        lastSyncedHash: boardHash,
        lastSyncedAt: nowIso,
        preservePosition: true,
      };
    }
    cursorX += board.widthPx + 80;
  }

  if (opts.workspaceRoot && syncMap) {
    writeSyncMap(opts.workspaceRoot, syncMap);
  }

  const doc                  = {
    schemaVersion: '1.0',
    source: 'agy-design',
    exportedAt: nowIso,
    variableCollectionId: syncMap?.figma.variableCollectionId,
    variables: compiledTokens.variables,
    boards: figmaBoards,
  };

  mkdirSync(dirname(opts.outputPath), { recursive: true });
  writeFileSync(opts.outputPath, JSON.stringify(doc, null, 2), 'utf8');

  return {
    outputPath: opts.outputPath,
    warnings,
    stats: { boards: figmaBoards.length, variables: compiledTokens.variables.length },
  };
}

export function readJsonSafe(filePath        )                          {
  if (!existsSync(filePath)) return {};
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))                           ;
  } catch {
    return {};
  }
}
