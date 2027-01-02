import { updateSystem } from '../storage/design-system.js';
import { writeManifestBack } from '../storage/topology.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
             
                
                                
                  
               
               
                     
import {
  atomicWriteFile,
  atomicWriteJson,
  ensureDesignWorkspace,
  escapeHtmlText,
  getDesignDir,
  readManifest,
  shortHash,
  upsertBoard,
} from '../storage/workspace.js';

                                                                   
                                                             
                                                             

                                 
               
                 
                       
                 
                     
 

                                  
                
               
 

                                   
                  
                 
                 
                
                   
 

                                   
                  
                       
 

                                
                  
                      
                  
                        
 

                                  
              
                
                       
                
                                            
                                                 
 

                                  
               
                  
                  
               
                   
               
 

                                    
                                         
                  
                                               
                                            
 

                                    
                                                     
                              
                     
                                
                                
    
 

                                  
              
               
                  
                   
               
                   
               
                
                 
                     
                 
    
 

                                 
             
               
                                                                 
                      
                        
             
                        
                           
                                   
                                 
    
           
                                  
                                 
                                      
    
               
                     
                     
                            
    
            
                       
                      
                         
                         
                          
    
          
               
               
               
               
                 
                               
    
           
                  
                   
                     
                   
      
              
                       
                     
                     
                   
      
                                            
                          
    
                
                             
                     
                                      
                                      
    
                                     
                                     
                                  
                                  
                                 
                                                                
                                    
 

export const DEFAULT_AUTHORITY_ORDER                    = [
  {
    layer: 'Platform',
    rule: 'Use native platform conventions as-is (navigation bars, menus, sheets, alerts, gestures, dynamic type, haptics). Platform wins on interaction mechanics and accessibility.',
  },
  {
    layer: 'Standard',
    rule: 'This ue-spec.json defines semantic roles, colors, states, wait thresholds, copy, and canonical components. It wins on meaning and consistency across surfaces.',
  },
  {
    layer: 'Page',
    rule: 'Pages compose standard components and tokens; a page introduces no ad-hoc sizes, raw hex colors, or duplicate components of its own.',
  },
];

export const DEFAULT_WAIT_THRESHOLDS                   = {
  pressMs: 100,
  showMs: 300,
  holdMs: 500,
  sayMs: 2000,
  wayOutMs: 10000,
};

export const DEFAULT_TOAST_DURATIONS                   = {
  plainMs: 2000,
  withActionMs: 3000,
};

export const DEFAULT_SPRINGS                                = {
  press: { purpose: 'Button press and release', responseSec: 0.2, damping: 1.0, androidToken: 'fastSpatial' },
  open: { purpose: 'Expand or open in place', responseSec: 0.32, damping: 0.9, androidToken: 'defaultSpatial' },
  close: { purpose: 'Collapse or dismiss', responseSec: 0.24, damping: 1.0, androidToken: 'fastSpatial' },
};

export const DEFAULT_SEMANTIC_STATES                    = [
  {
    key: 'needsAttention',
    label: 'Needs attention',
    tone: 'warning',
    dot: true,
    copy: { en: 'Action required', zh: '需要处理' },
    voiceOver: { en: 'Needs attention', zh: '需要处理' },
  },
  {
    key: 'running',
    label: 'Running',
    tone: null,
    dot: false,
    copy: null,
    voiceOver: { en: 'In progress', zh: '进行中' },
  },
  {
    key: 'failed',
    label: 'Failed',
    tone: 'danger',
    dot: true,
    copy: { en: 'Failed', zh: '失败' },
    voiceOver: { en: 'Failed', zh: '失败' },
  },
  {
    key: 'unread',
    label: 'Unread',
    tone: 'success',
    dot: true,
    copy: { en: 'Updated', zh: '有更新' },
    voiceOver: { en: 'Unread update', zh: '未读更新' },
  },
  {
    key: 'idle',
    label: 'Idle',
    tone: null,
    dot: false,
    copy: null,
    voiceOver: null,
  },
  {
    key: 'offline',
    label: 'Offline',
    tone: null,
    dot: false,
    copy: { en: 'Offline', zh: '已离线' },
    voiceOver: { en: 'Offline', zh: '已离线' },
  },
];

export const DEFAULT_POPUP_LADDER                    = [
  { kind: 'banner', useWhen: 'Persistent status while a condition holds', dismiss: 'Auto-clears when resolved', ios: 'Inline banner', android: 'Inline banner', web: 'Inline banner' },
  { kind: 'toast', useWhen: 'Result of a completed off-screen action (with Undo if reversible)', dismiss: '2s plain / 3s with action', ios: 'Toast pill', android: 'Snackbar', web: 'Toast' },
  { kind: 'suggestions', useWhen: 'Inline completions while typing', dismiss: 'Stops typing or taps outside', ios: 'Suggestion strip', android: 'Anchored panel', web: 'Combobox listbox' },
  { kind: 'menu', useWhen: 'Compact set of contextual actions on an item', dismiss: 'Tap action or outside', ios: 'Menu', android: 'DropdownMenu', web: 'Menu popover' },
  { kind: 'panel', useWhen: 'Docked prompt requiring an inline decision while keeping context visible', dismiss: 'Resolved by user', ios: 'Docked panel', android: 'Docked panel', web: 'Docked drawer' },
  { kind: 'sheet', useWhen: 'Pick, inspect, or fill a focused task without losing the page behind', dismiss: 'Swipe down or close button', ios: '.sheet', android: 'ModalBottomSheet', web: 'Dialog / Side peek' },
  { kind: 'alert', useWhen: 'Irreversible or high-impact confirmation (2 actions max; verb names the act)', dismiss: 'Explicit button tap', ios: '.alert', android: 'AlertDialog', web: 'AlertDialog' },
  { kind: 'fullscreen', useWhen: 'Inspect dense media, diagram, or long-form content closely', dismiss: 'Close button or swipe down', ios: '.fullScreenCover', android: 'Full-screen Dialog', web: 'Fullscreen modal' },
];

export const DEFAULT_TERMINOLOGY                    = {
  rules: [
    { scope: 'Buttons', guidance: '1-2 verbs naming the concrete action (Retry, Delete); never vague OK/Yes.' },
    { scope: 'Errors', guidance: "State what couldn't happen, why, and a Retry action; never expose raw HTTP codes." },
    { scope: 'Loading', guidance: 'Wait 300ms before showing skeleton/spinner; avoid the literal word "Loading..." on screen.' },
  ],
  bannedCopyRegex: {
    en: {
      '\\bFailed to\\b|\\bUnable to\\b|\\bCould not\\b': "Couldn't ...",
      '\\.\\.\\.': '…',
      '^[Tt]ry [Aa]gain$': 'Retry',
      '\\bLoading\\b': 'Use a skeleton or ring spinner instead of literal "Loading"',
    },
    zh: {
      '再试一次|重新尝试': '重试',
      '\\.\\.\\.|。。。': '…',
      '加载中|正在加载': '使用骨架屏或圆环替代字面“加载中”',
    },
  },
};

export function mergeSemanticDefaults(
  base                ,
  custom                        ,
)   
                                    
                                   
                                   
                                         
                                    
                                 
                                 
                                
  {
  const waitThresholds                   = {
    ...DEFAULT_WAIT_THRESHOLDS,
    ...(base.interaction.waitThresholds ?? {}),
    ...(custom?.interaction?.waitThresholds ?? {}),
  };
  const toastDurations                   = {
    ...DEFAULT_TOAST_DURATIONS,
    ...(base.interaction.toastDurations ?? {}),
    ...(custom?.interaction?.toastDurations ?? {}),
  };
  const springs                                = {
    ...DEFAULT_SPRINGS,
    ...(base.motion.springs ?? {}),
    ...(custom?.motion?.springs ?? {}),
  };
  const authorityOrder =
    Array.isArray(custom?.authorityOrder) && custom.authorityOrder.length > 0
      ? custom.authorityOrder
      : Array.isArray(base.authorityOrder) && base.authorityOrder.length > 0
        ? base.authorityOrder
        : DEFAULT_AUTHORITY_ORDER;
  const semanticStates =
    Array.isArray(custom?.semanticStates) && custom.semanticStates.length > 0
      ? custom.semanticStates
      : Array.isArray(base.semanticStates) && base.semanticStates.length > 0
        ? base.semanticStates
        : DEFAULT_SEMANTIC_STATES;
  const popupLadder =
    Array.isArray(custom?.popupLadder) && custom.popupLadder.length > 0
      ? custom.popupLadder
      : Array.isArray(base.popupLadder) && base.popupLadder.length > 0
        ? base.popupLadder
        : DEFAULT_POPUP_LADDER;
  const terminology                    = {
    rules:
      custom?.terminology?.rules ??
      base.terminology?.rules ??
      DEFAULT_TERMINOLOGY.rules,
    terms:
      custom?.terminology?.terms ??
      base.terminology?.terms ??
      [],
    bannedCopyRegex: {
      en: {
        ...(DEFAULT_TERMINOLOGY.bannedCopyRegex?.en ?? {}),
        ...(base.terminology?.bannedCopyRegex?.en ?? {}),
        ...(custom?.terminology?.bannedCopyRegex?.en ?? {}),
      },
      zh: {
        ...(DEFAULT_TERMINOLOGY.bannedCopyRegex?.zh ?? {}),
        ...(base.terminology?.bannedCopyRegex?.zh ?? {}),
        ...(custom?.terminology?.bannedCopyRegex?.zh ?? {}),
      },
    },
  };
  const components =
    Array.isArray(custom?.components) && custom.components.length > 0
      ? custom.components
      : Array.isArray(base.components) && base.components.length > 0
        ? base.components
        : [];
  return {
    authorityOrder,
    waitThresholds,
    toastDurations,
    springs,
    semanticStates,
    popupLadder,
    terminology,
    components,
  };
}

export const DEFAULT_TABLE_GUARDRAILS                            = {
  headerMatchesCellAlignment: true,
  rightAlignNumericColumns: true,
  requireTabularNums: true,
  forbidVerticalCageWithZebra: true,
  requireOpaqueStickySurfaces: true,
  requireSeparateBorderCollapse: true,
  maxDesktopVisibleColumns: 8,
  maxMobileStickyColPct: 45,
  minTouchTargetPx: 44,
  forbidHoverOnlyCriticalActionsOnTouch: true,
  densityRowHeightsPx: {
    compact: [30, 38],
    default: [42, 50],
    comfortable: [54, 68],
  },
  requireEmptyOrFilterResetAction: true,
  editorialOpenTableRules: {
    forbidHeaderBg: true,
    forbidVerticalBorders: true,
    forbidLastRowBottomBorder: true,
    requireVerticalAlignTop: true,
    flushLeftWithProse: true,
    minColumnGutterPx: 16,
  },
};

export function mergeTableGuardrails(
  base                  ,
  override                  ,
)                            {
  const def = DEFAULT_TABLE_GUARDRAILS;
  return {
    headerMatchesCellAlignment:
      override?.headerMatchesCellAlignment ?? base?.headerMatchesCellAlignment ?? def.headerMatchesCellAlignment,
    rightAlignNumericColumns:
      override?.rightAlignNumericColumns ?? base?.rightAlignNumericColumns ?? def.rightAlignNumericColumns,
    requireTabularNums:
      override?.requireTabularNums ?? base?.requireTabularNums ?? def.requireTabularNums,
    forbidVerticalCageWithZebra:
      override?.forbidVerticalCageWithZebra ?? base?.forbidVerticalCageWithZebra ?? def.forbidVerticalCageWithZebra,
    requireOpaqueStickySurfaces:
      override?.requireOpaqueStickySurfaces ?? base?.requireOpaqueStickySurfaces ?? def.requireOpaqueStickySurfaces,
    requireSeparateBorderCollapse:
      override?.requireSeparateBorderCollapse ??
      base?.requireSeparateBorderCollapse ??
      def.requireSeparateBorderCollapse,
    maxDesktopVisibleColumns:
      override?.maxDesktopVisibleColumns ?? base?.maxDesktopVisibleColumns ?? def.maxDesktopVisibleColumns,
    maxMobileStickyColPct:
      override?.maxMobileStickyColPct ?? base?.maxMobileStickyColPct ?? def.maxMobileStickyColPct,
    minTouchTargetPx: override?.minTouchTargetPx ?? base?.minTouchTargetPx ?? def.minTouchTargetPx,
    forbidHoverOnlyCriticalActionsOnTouch:
      override?.forbidHoverOnlyCriticalActionsOnTouch ??
      base?.forbidHoverOnlyCriticalActionsOnTouch ??
      def.forbidHoverOnlyCriticalActionsOnTouch,
    densityRowHeightsPx: {
      ...def.densityRowHeightsPx,
      ...(base?.densityRowHeightsPx ?? {}),
      ...(override?.densityRowHeightsPx ?? {}),
    },
    requireEmptyOrFilterResetAction:
      override?.requireEmptyOrFilterResetAction ??
      base?.requireEmptyOrFilterResetAction ??
      def.requireEmptyOrFilterResetAction,
    editorialOpenTableRules: {
      ...def.editorialOpenTableRules,
      ...(base?.editorialOpenTableRules ?? {}),
      ...(override?.editorialOpenTableRules ?? {}),
    },
  };
}

export const DEFAULT_LAYOUT_AND_TYPOGRAPHY_GUARDRAILS                                          = {
  maxDistinctFontSizes: 6,
  maxFontFamilies: 3,
  maxFocalHeroesPerViewport: 1,
  maxPrimarySolidCtasPerViewport: 1,
  maxBadgesPerCard: 2,
  maxBadgesPerListRow: 1,
  maxNestedBorderedCards: 1,
  maxDataPointsPerListRow: 4,
  minSectionToItemGapRatio: 1.5,
  forbidGridAutoFlowDense: true,
  minNegativeSpacePct: {
    editorial: 38,
    mobile: 30,
    saasBento: 24,
    proTelemetry: 18,
  },
  cjkMixedRules: {
    latinFirstFontStack: true,
    minBodyLineHeight: 1.65,
    maxSmallTextWeightPx14: 600,
    maxProseMeasureEm: 38,
  },
  tableNumericRules: {
    align: 'right',
    tabularNums: true,
    rowHeightPx: {
      compact: 36,
      default: 44,
      rich: 56,
    },
  },
  dynamicTypeScaleResilience: 1.35,
};

export function mergeLayoutAndTypographyGuardrails(
  base                                ,
  override                                ,
)                                          {
  const def = DEFAULT_LAYOUT_AND_TYPOGRAPHY_GUARDRAILS;
  return {
    maxDistinctFontSizes: override?.maxDistinctFontSizes ?? base?.maxDistinctFontSizes ?? def.maxDistinctFontSizes,
    maxFontFamilies: override?.maxFontFamilies ?? base?.maxFontFamilies ?? def.maxFontFamilies,
    maxFocalHeroesPerViewport:
      override?.maxFocalHeroesPerViewport ?? base?.maxFocalHeroesPerViewport ?? def.maxFocalHeroesPerViewport,
    maxPrimarySolidCtasPerViewport:
      override?.maxPrimarySolidCtasPerViewport ??
      base?.maxPrimarySolidCtasPerViewport ??
      def.maxPrimarySolidCtasPerViewport,
    maxBadgesPerCard: override?.maxBadgesPerCard ?? base?.maxBadgesPerCard ?? def.maxBadgesPerCard,
    maxBadgesPerListRow: override?.maxBadgesPerListRow ?? base?.maxBadgesPerListRow ?? def.maxBadgesPerListRow,
    maxNestedBorderedCards:
      override?.maxNestedBorderedCards ?? base?.maxNestedBorderedCards ?? def.maxNestedBorderedCards,
    maxDataPointsPerListRow:
      override?.maxDataPointsPerListRow ?? base?.maxDataPointsPerListRow ?? def.maxDataPointsPerListRow,
    minSectionToItemGapRatio:
      override?.minSectionToItemGapRatio ?? base?.minSectionToItemGapRatio ?? def.minSectionToItemGapRatio,
    forbidGridAutoFlowDense:
      override?.forbidGridAutoFlowDense ?? base?.forbidGridAutoFlowDense ?? def.forbidGridAutoFlowDense,
    minNegativeSpacePct: {
      ...def.minNegativeSpacePct,
      ...(base?.minNegativeSpacePct ?? {}),
      ...(override?.minNegativeSpacePct ?? {}),
    },
    cjkMixedRules: {
      ...def.cjkMixedRules,
      ...(base?.cjkMixedRules ?? {}),
      ...(override?.cjkMixedRules ?? {}),
    },
    tableNumericRules: {
      ...def.tableNumericRules,
      ...(base?.tableNumericRules ?? {}),
      ...(override?.tableNumericRules ?? {}),
      rowHeightPx: {
        ...def.tableNumericRules.rowHeightPx,
        ...(base?.tableNumericRules?.rowHeightPx ?? {}),
        ...(override?.tableNumericRules?.rowHeightPx ?? {}),
      },
    },
    dynamicTypeScaleResilience:
      override?.dynamicTypeScaleResilience ??
      base?.dynamicTypeScaleResilience ??
      def.dynamicTypeScaleResilience,
  };
}

function ensureLatinFirstCjkStack(rawStack        , kind                           )         {
  const cjkRe = /PingFang|Hiragino|Noto\s+(?:Sans|Serif)\s+CJK|Microsoft\s+YaHei|Songti|Source\s+Han/i;
  if (cjkRe.test(rawStack)) return rawStack;

  const cjkFallback =
    kind === 'serif'
      ? '"Songti SC", "STSong", "Noto Serif CJK SC"'
      : kind === 'mono'
        ? '"PingFang SC", "Noto Sans CJK SC"'
        : '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei"';

  const parts = rawStack
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const genericIdx = parts.findIndex((p) => /^(?:system-ui|sans-serif|serif|monospace)$/i.test(p));
  if (genericIdx === -1) {
    return `${parts.join(', ')}, ${cjkFallback}`;
  }
  const head = parts.slice(0, genericIdx);
  const tail = parts.slice(genericIdx);
  return [...head, cjkFallback, ...tail].join(', ');
}

                                        
             
               
                                       
                        
                                       
               
 

                                                        
                   
                     
                    
                      
 

                                        
                
                                        
                      
                         
            
                                   
                                  
                                      
    
                
                      
                      
                             
    
                                               
                                           
            
                                                                   
                                                           
                                            
                           
    
                 
                              
                      
                                               
                                               
    
                                     
                                     
                                  
                                  
                                 
                                                                
                                    
 

                                    
                      
                     
                       
                          
                                  
                                
                                     
                            
 

                                   
                   
                     
                        
                       
                       
                        
                     
 

function getTemplatesDir(pluginRoot        )         {
  return join(resolve(pluginRoot), 'templates', 'ue-spec');
}

function parsePx(value         , fallback        )         {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number.parseFloat(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function normalizeHexColor(raw        )         {
  const trimmed = raw.trim();
  const m3 = trimmed.match(/^#([0-9a-fA-F]{3})$/);
  if (m3?.[1]) {
    const [r, g, b] = m3[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const m6 = trimmed.match(/^#([0-9a-fA-F]{6})$/);
  if (m6?.[1]) {
    return `#${m6[1].toUpperCase()}`;
  }
  throw new Error(`Invalid brandAccent hex color "${raw}". Expected #RGB or #RRGGBB.`);
}

function relativeLuminance(hex        )         {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c        ) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function pickOnAccentColor(accentHex        )         {
  return relativeLuminance(accentHex) > 0.36 ? '#141413' : '#FFFFFF';
}

function slugifyTokenKey(raw        )         {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

function snapToGrid(value        , baseUnitPx        )         {
  if (value <= 0) return 0;
  const unit = Math.max(1, baseUnitPx);
  return Math.max(unit, Math.round(value / unit) * unit);
}

function builtInCustomBlankScaffold()                 {
  return {
    id: 'custom-blank',
    name: 'Custom Project UE Spec',
    platform: 'custom',
    styleBrief: 'User & LLM co-authored visual language tailored specifically to this project.',
    activePacks: [],
    defaults: {
      brandAccent: '#2563EB',
      density: 'comfortable',
      cornerStyle: 'rounded',
      motionFeel: 'crisp',
    },
    colors: {
      light: {
        bgCanvas: '#FAFAFA',
        bgSurface: '#FFFFFF',
        bgSubtle: '#F4F4F5',
        textPrimary: '#18181B',
        textSecondary: '#52525B',
        textMuted: '#71717A',
        borderSubtle: '#E4E4E7',
        borderStrong: '#D4D4D8',
        accent: '#2563EB',
        onAccent: '#FFFFFF',
        success: '#15803D',
        warning: '#B45309',
        danger: '#B91C1C',
      },
      dark: {
        bgCanvas: '#09090B',
        bgSurface: '#18181B',
        bgSubtle: '#27272A',
        textPrimary: '#FAFAFA',
        textSecondary: '#A1A1AA',
        textMuted: '#71717A',
        borderSubtle: '#27272A',
        borderStrong: '#3F3F46',
        accent: '#60A5FA',
        onAccent: '#09090B',
        success: '#4ADE80',
        warning: '#FBBF24',
        danger: '#F87171',
      },
    },
    typography: {
      fontSans:
        '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif',
      fontMono: 'ui-monospace, "SF Mono", Menlo, Consolas, "PingFang SC", monospace',
      scale: [
        { name: 'display', sizePx: 40, lineHeightPx: 48, weight: 700, trackingEm: -0.025 },
        { name: 'h1', sizePx: 28, lineHeightPx: 36, weight: 700, trackingEm: -0.02 },
        { name: 'h2', sizePx: 22, lineHeightPx: 28, weight: 600, trackingEm: -0.015 },
        { name: 'h3', sizePx: 18, lineHeightPx: 24, weight: 600, trackingEm: -0.01 },
        { name: 'body', sizePx: 16, lineHeightPx: 24, weight: 400, trackingEm: 0 },
        { name: 'small', sizePx: 14, lineHeightPx: 20, weight: 400, trackingEm: 0.004 },
        { name: 'caption', sizePx: 12, lineHeightPx: 16, weight: 500, trackingEm: 0.01 },
      ],
    },
    spacing: {
      baseUnitPx: 4,
      scalePx: [0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64],
      pageMarginPx: 24,
      sectionGapPx: 24,
      cardPaddingPx: 16,
    },
    radii: {
      sm: 6,
      md: 10,
      lg: 16,
      xl: 24,
      pill: 9999,
      concentricFormula: 'r_inner = max(4px, r_outer - padding)',
    },
    motion: {
      durationsMs: { fast: 120, normal: 200, slow: 320 },
      easings: {
        standard: 'cubic-bezier(0.2, 0, 0, 1)',
        snappy: 'cubic-bezier(0.16, 1, 0.3, 1)',
        bouncy: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
        exit: 'cubic-bezier(0.4, 0, 1, 1)',
      },
      reducedMotion: 'instant',
    },
    interaction: {
      minTouchTargetPx: 44,
      states: ['default', 'hover', 'focus-visible', 'active', 'disabled', 'loading', 'empty-error'],
    },
    layoutAndTypographyGuardrails: mergeLayoutAndTypographyGuardrails(),
    tableGuardrails: mergeTableGuardrails(),
  };
}

function loadRawTemplate(pluginRoot        , templateId        )                 {
  const dir = getTemplatesDir(pluginRoot);
  if (!existsSync(dir)) {
    if (templateId === 'custom-blank') return builtInCustomBlankScaffold();
    throw new Error(`UE spec templates directory not found: ${dir}`);
  }

  const directPath = join(dir, `${templateId}.template.json`);
  let rawPath                = existsSync(directPath) ? directPath : null;

  if (!rawPath) {
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.template.json')) continue;
      const candidate = join(dir, file);
      const parsed = JSON.parse(readFileSync(candidate, 'utf8'))                           ;
      if (parsed.id === templateId) {
        rawPath = candidate;
        break;
      }
    }
  }

  if (!rawPath) {
    if (templateId === 'custom-blank') return builtInCustomBlankScaffold();
    const available = listUeSpecTemplates(pluginRoot).map((t) => t.id);
    throw new Error(
      `Unknown UE spec template "${templateId}". Available templates: ${available.join(', ') || 'none'}`,
    );
  }

  const raw = JSON.parse(readFileSync(rawPath, 'utf8'))                  ;
  return {
    ...raw,
    radii: {
      sm: parsePx(raw.radii?.sm, 6),
      md: parsePx(raw.radii?.md, 12),
      lg: parsePx(raw.radii?.lg, 18),
      xl: parsePx(raw.radii?.xl, 24),
      pill: parsePx(raw.radii?.pill, 9999),
      ...(raw.radii?.concentricFormula ? { concentricFormula: raw.radii.concentricFormula } : {}),
    },
  };
}

export function listUeSpecTemplates(pluginRoot        )                          {
  const dir = getTemplatesDir(pluginRoot);
  if (!existsSync(dir)) return [];

  const summaries                          = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.template.json')) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8'))                  ;
      if (!parsed || typeof parsed.id !== 'string') continue;
      summaries.push({
        id: parsed.id,
        name: parsed.name ?? parsed.id,
        platform: parsed.platform ?? 'web',
        activePacks: Array.isArray(parsed.activePacks) ? parsed.activePacks : [],
        defaults: parsed.defaults,
        file: `templates/ue-spec/${file}`,
      });
    } catch {
      // Ignore malformed template file during listing
    }
  }
  return summaries;
}

function applyDensityTransform(
  spacing                           ,
  density               ,
)                            {
  const mult = density === 'compact' ? 0.85 : density === 'spacious' ? 1.25 : 1.0;
  const base = Math.max(2, spacing.baseUnitPx || 4);

  const scaledList = spacing.scalePx.map((n) => (n === 0 ? 0 : snapToGrid(n * mult, base)));
  const uniqueScale = [...new Set(scaledList)].sort((a, b) => a - b);

  return {
    baseUnitPx: base,
    scalePx: uniqueScale,
    pageMarginPx: snapToGrid(spacing.pageMarginPx * mult, base),
    sectionGapPx: snapToGrid(spacing.sectionGapPx * mult, base),
    cardPaddingPx: snapToGrid(spacing.cardPaddingPx * mult, base),
  };
}

function applyCornerTransform(
  radii                         ,
  cornerStyle                   ,
)                          {
  if (cornerStyle === 'sharp') {
    return {
      sm: Math.min(radii.sm, 2),
      md: Math.min(radii.md, 4),
      lg: Math.min(radii.lg, 6),
      xl: Math.min(radii.xl, 8),
      pill: 9999,
      concentricFormula: radii.concentricFormula ?? 'max(2px, r_outer - padding)',
    };
  }
  if (cornerStyle === 'pill') {
    return {
      sm: Math.max(radii.sm, 10),
      md: Math.max(radii.md, 16),
      lg: Math.max(radii.lg, 24),
      xl: Math.max(radii.xl, 32),
      pill: 9999,
      concentricFormula: radii.concentricFormula ?? 'max(10px, r_outer - padding)',
    };
  }
  return { ...radii };
}

function applyMotionTransform(
  motion                          ,
  motionFeel                  ,
)                           {
  if (motionFeel === 'reduced') {
    return {
      durationsMs: { fast: 0, normal: 0, slow: 0 },
      easings: {
        standard: 'linear',
        snappy: 'linear',
        bouncy: 'linear',
        exit: 'linear',
      },
      reducedMotion: 'instant',
    };
  }
  if (motionFeel === 'crisp') {
    return {
      durationsMs: {
        fast: Math.max(80, Math.round(motion.durationsMs.fast * 0.85)),
        normal: Math.max(120, Math.round(motion.durationsMs.normal * 0.85)),
        slow: Math.max(200, Math.round(motion.durationsMs.slow * 0.85)),
      },
      easings: {
        standard: motion.easings.standard,
        snappy: motion.easings.snappy,
        bouncy: motion.easings.snappy,
        exit: motion.easings.exit,
      },
      reducedMotion: motion.reducedMotion || 'instant',
    };
  }
  // fluid
  return {
    durationsMs: {
      fast: Math.round(motion.durationsMs.fast * 1.1),
      normal: Math.round(motion.durationsMs.normal * 1.1),
      slow: Math.round(motion.durationsMs.slow * 1.1),
    },
    easings: { ...motion.easings },
    reducedMotion: motion.reducedMotion || 'instant',
  };
}

function buildDtcgTokensFromSpec(spec                )   
                                  
                     
  {
  let count = 0;
  const colorGroup                          = {};
  for (const [k, v] of Object.entries(spec.colors.light)) {
    colorGroup[k] = { $type: 'color', $value: v };
    count += 1;
  }
  const colorDarkGroup                          = {};
  for (const [k, v] of Object.entries(spec.colors.dark)) {
    colorDarkGroup[k] = { $type: 'color', $value: v };
    count += 1;
  }

  const typographyGroup                          = {
    fontSans: { $type: 'fontFamily', $value: spec.typography.fontSans },
    fontMono: { $type: 'fontFamily', $value: spec.typography.fontMono },
  };
  count += 2;
  for (const step of spec.typography.scale) {
    const key = slugifyTokenKey(step.name);
    typographyGroup[key] = {
      $type: 'typography',
      $value: {
        fontSize: `${step.sizePx}px`,
        lineHeight: `${step.lineHeightPx}px`,
        fontWeight: step.weight,
        letterSpacing: `${step.trackingEm}em`,
      },
    };
    count += 1;
  }

  const spacingGroup                          = {
    base: { $type: 'dimension', $value: `${spec.spacing.baseUnitPx}px` },
    pageMargin: { $type: 'dimension', $value: `${spec.spacing.pageMarginPx}px` },
    sectionGap: { $type: 'dimension', $value: `${spec.spacing.sectionGapPx}px` },
    cardPadding: { $type: 'dimension', $value: `${spec.spacing.cardPaddingPx}px` },
  };
  count += 4;
  spec.spacing.scalePx.forEach((px, idx) => {
    spacingGroup[String(idx)] = { $type: 'dimension', $value: `${px}px` };
    count += 1;
  });

  const radiusGroup                          = {
    sm: { $type: 'dimension', $value: `${spec.radii.sm}px` },
    md: { $type: 'dimension', $value: `${spec.radii.md}px` },
    lg: { $type: 'dimension', $value: `${spec.radii.lg}px` },
    xl: { $type: 'dimension', $value: `${spec.radii.xl}px` },
    pill: { $type: 'dimension', $value: `${spec.radii.pill}px` },
  };
  count += 5;

  const motionGroup                          = {
    duration: {
      fast: { $type: 'duration', $value: `${spec.motion.durationsMs.fast}ms` },
      normal: { $type: 'duration', $value: `${spec.motion.durationsMs.normal}ms` },
      slow: { $type: 'duration', $value: `${spec.motion.durationsMs.slow}ms` },
    },
    easing: {
      standard: { $type: 'cubicBezier', $value: spec.motion.easings.standard },
      snappy: { $type: 'cubicBezier', $value: spec.motion.easings.snappy },
      bouncy: { $type: 'cubicBezier', $value: spec.motion.easings.bouncy },
      exit: { $type: 'cubicBezier', $value: spec.motion.easings.exit },
    },
  };
  count += 7;

  return {
    tokens: {
      $schema: 'https://tr.designtokens.org/format/',
      $extensions: {
        'antigravity.ueSpec': {
          templateId: spec.templateId,
          platform: spec.platform,
          density: spec.defaults.density,
          cornerStyle: spec.defaults.cornerStyle,
          motionFeel: spec.defaults.motionFeel,
        },
      },
      color: colorGroup,
      colorDark: colorDarkGroup,
      typography: typographyGroup,
      spacing: spacingGroup,
      radius: radiusGroup,
      motion: motionGroup,
    },
    tokenCount: count,
  };
}

export function compileUeSpecToTokensCss(spec                )         {
  const guardrails = mergeLayoutAndTypographyGuardrails(spec.layoutAndTypographyGuardrails);
  const cjkMinLh = guardrails.cjkMixedRules.minBodyLineHeight ?? 1.72;
  const cjkMeasureEm = guardrails.cjkMixedRules.maxProseMeasureEm ?? 38;
  const cjkSmallWeight = Math.min(600, guardrails.cjkMixedRules.maxSmallTextWeightPx14 ?? 500);
  const fontSans = ensureLatinFirstCjkStack(spec.typography.fontSans, 'sans');
  const fontSerif =
    'Georgia, "New York", "Iowan Old Style", "Songti SC", "STSong", "Noto Serif CJK SC", serif';
  const fontMono = ensureLatinFirstCjkStack(spec.typography.fontMono, 'mono');

  const lightDecls           = [];
  for (const [k, v] of Object.entries(spec.colors.light)) {
    lightDecls.push(`    --color-${slugifyTokenKey(k)}: ${v};`);
  }
  lightDecls.push(`    --font-sans: ${fontSans};`);
  lightDecls.push(`    --font-serif: ${fontSerif};`);
  lightDecls.push(`    --font-mono: ${fontMono};`);

  for (const step of spec.typography.scale) {
    const slug = slugifyTokenKey(step.name);
    const remVal = Number((step.sizePx / 16).toFixed(4));
    const unitlessLh = Number((step.lineHeightPx / Math.max(1, step.sizePx)).toFixed(2));
    lightDecls.push(`    --text-${slug}: ${step.sizePx}px;`);
    lightDecls.push(`    --text-${slug}-rem: ${remVal}rem;`);
    lightDecls.push(`    --leading-${slug}: ${step.lineHeightPx}px;`);
    lightDecls.push(`    --lh-${slug}: ${unitlessLh};`);
    lightDecls.push(`    --weight-${slug}: ${step.weight};`);
    lightDecls.push(`    --tracking-${slug}: ${step.trackingEm}em;`);
  }

  lightDecls.push(`    --space-base: ${spec.spacing.baseUnitPx}px;`);
  lightDecls.push(`    --space-page: ${spec.spacing.pageMarginPx}px;`);
  lightDecls.push(`    --space-section: ${spec.spacing.sectionGapPx}px;`);
  lightDecls.push(`    --space-card: ${spec.spacing.cardPaddingPx}px;`);
  spec.spacing.scalePx.forEach((px, idx) => {
    lightDecls.push(`    --space-${idx}: ${px}px;`);
  });

  lightDecls.push(`    --radius-sm: ${spec.radii.sm}px;`);
  lightDecls.push(`    --radius-md: ${spec.radii.md}px;`);
  lightDecls.push(`    --radius-lg: ${spec.radii.lg}px;`);
  lightDecls.push(`    --radius-xl: ${spec.radii.xl}px;`);
  lightDecls.push(`    --radius-pill: ${spec.radii.pill}px;`);

  lightDecls.push(`    --dur-fast: ${spec.motion.durationsMs.fast}ms;`);
  lightDecls.push(`    --dur-normal: ${spec.motion.durationsMs.normal}ms;`);
  lightDecls.push(`    --dur-slow: ${spec.motion.durationsMs.slow}ms;`);
  lightDecls.push(`    --ease-standard: ${spec.motion.easings.standard};`);
  lightDecls.push(`    --ease-snappy: ${spec.motion.easings.snappy};`);
  lightDecls.push(`    --ease-bouncy: ${spec.motion.easings.bouncy};`);
  lightDecls.push(`    --ease-exit: ${spec.motion.easings.exit};`);
  lightDecls.push(`    --touch-min: ${spec.interaction.minTouchTargetPx}px;`);
  const wait = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
  const toast = spec.interaction.toastDurations ?? DEFAULT_TOAST_DURATIONS;
  lightDecls.push(`    --wait-press: ${wait.pressMs}ms;`);
  lightDecls.push(`    --wait-show: ${wait.showMs}ms;`);
  lightDecls.push(`    --wait-hold: ${wait.holdMs}ms;`);
  lightDecls.push(`    --wait-say: ${wait.sayMs}ms;`);
  lightDecls.push(`    --wait-way-out: ${wait.wayOutMs}ms;`);
  lightDecls.push(`    --toast-plain: ${toast.plainMs}ms;`);
  lightDecls.push(`    --toast-action: ${toast.withActionMs}ms;`);
  lightDecls.push(`    --dynamic-type-resilience: ${guardrails.dynamicTypeScaleResilience};`);

  const darkDecls           = [];
  for (const [k, v] of Object.entries(spec.colors.dark)) {
    darkDecls.push(`    --color-${slugifyTokenKey(k)}: ${v};`);
  }
  if (spec.colors.elevated) {
    for (const [k, v] of Object.entries(spec.colors.elevated)) {
      darkDecls.push(`    --color-elevated-${slugifyTokenKey(k)}: ${v};`);
    }
  }

  const tableGuardrails = mergeTableGuardrails(spec.tableGuardrails);
  const openGutterPx = tableGuardrails.editorialOpenTableRules.minColumnGutterPx ?? 16;

  return [
    '@layer tokens {',
    '  :host, :root {',
    ...lightDecls,
    '    -webkit-font-smoothing: antialiased;',
    '    text-rendering: optimizeLegibility;',
    '    line-break: strict;',
    '    word-break: normal;',
    '    overflow-wrap: anywhere;',
    '    hanging-punctuation: allow-end;',
    '    text-spacing-trim: trim-start;',
    '    text-autospace: normal;',
    '  }',
    '  :host([data-surface-mode="dark"]), [data-surface-mode="dark"] {',
    ...darkDecls,
    '  }',
    '  /* CJK / Mixed Typography Optical Calibration (Zero-CDN) */',
    '  :lang(zh), .cjk-prose {',
    `    line-height: ${Math.max(1.65, cjkMinLh)};`,
    '    letter-spacing: 0.015em;',
    '    font-feature-settings: "halt" 1;',
    '  }',
    '  :lang(zh) p, .cjk-prose p {',
    `    max-width: ${cjkMeasureEm}em;`,
    '    text-wrap: pretty;',
    '  }',
    '  :lang(zh) :is(h1, h2, h3), .cjk-heading {',
    '    line-height: 1.28;',
    '    letter-spacing: -0.01em;',
    '    font-weight: 600;',
    '    text-wrap: balance;',
    '  }',
    '  :lang(zh) :is(small, .meta, .badge) {',
    `    font-weight: ${cjkSmallWeight};`,
    '  }',
    '  /* Tabular numerals & descender-safe 2-line clamp (1.35x Dynamic Type safe) */',
    '  .num, [data-metric] {',
    '    font-variant-numeric: tabular-nums lining-nums;',
    '  }',
    '  .clamp-2 {',
    '    display: -webkit-box;',
    '    -webkit-box-orient: vertical;',
    '    -webkit-line-clamp: 2;',
    '    overflow: hidden;',
    '    line-height: 1.5;',
    '    padding-bottom: 0.08em;',
    '    overflow-wrap: anywhere;',
    '  }',
    '  /* 3-Archetype Table Base Utilities (Zero-CDN, CSP-safe) */',
    '  .ag-table-open, table[data-table-variant="editorial-open"] {',
    '    width: 100%;',
    '    border-collapse: separate;',
    '    border-spacing: 0;',
    '    background: transparent;',
    '  }',
    '  :is(.ag-table-open, table[data-table-variant="editorial-open"]) :is(th, td) {',
    '    text-align: left;',
    '    vertical-align: top;',
    `    padding: 12px ${openGutterPx}px 12px 0;`,
    '    border-inline: 0;',
    '    border-bottom: 1px solid var(--color-border-subtle, #E4E2DA);',
    '    background: transparent;',
    '  }',
    '  :is(.ag-table-open, table[data-table-variant="editorial-open"]) th {',
    '    font-weight: 600;',
    '    color: var(--color-text-primary, #141413);',
    '  }',
    '  :is(.ag-table-open, table[data-table-variant="editorial-open"]) :is(th, td):first-child {',
    '    padding-inline-start: 0;',
    '  }',
    '  :is(.ag-table-open, table[data-table-variant="editorial-open"]) :is(th, td):last-child {',
    '    padding-inline-end: 0;',
    '  }',
    '  :is(.ag-table-open, table[data-table-variant="editorial-open"]) tbody tr:last-child td {',
    '    border-bottom: 0;',
    '  }',
    '  .ag-table-saas, table[data-table-variant="saas-operational"] {',
    '    width: 100%;',
    '    border-collapse: separate;',
    '    border-spacing: 0;',
    '    table-layout: fixed;',
    '    background: var(--color-bg-surface, #FFFFFF);',
    '  }',
    '  :is(.ag-table-saas, table[data-table-variant="saas-operational"]) thead th {',
    '    position: sticky;',
    '    top: 0;',
    '    z-index: 20;',
    '    background: var(--color-bg-subtle, #F4F4F5);',
    '    color: var(--color-text-muted, #6B6A64);',
    '    font-weight: 600;',
    '    border-bottom: 1px solid var(--color-border-strong, #D1CFC5);',
    '  }',
    '  :is(.ag-table-saas, table[data-table-variant="saas-operational"]) tbody td {',
    '    background: var(--color-bg-surface, #FFFFFF);',
    '    border-bottom: 1px solid var(--color-border-subtle, #E4E2DA);',
    '  }',
    '  :is(.ag-table-saas, table[data-table-variant="saas-operational"]) .col-num {',
    '    text-align: right;',
    '    font-variant-numeric: tabular-nums lining-nums;',
    '  }',
    '  :is(.ag-table-saas, table[data-table-variant="saas-operational"]) .col-num + :not(.col-num) {',
    '    padding-left: 24px;',
    '  }',
    '  .status-dot {',
    '    display: inline-flex;',
    '    align-items: center;',
    '    gap: 7px;',
    '  }',
    '  .status-dot::before {',
    '    content: "";',
    '    width: 7px;',
    '    height: 7px;',
    '    border-radius: 9999px;',
    '    background: var(--dot-tone, var(--color-success, #15803D));',
    '  }',
    '  .val-null {',
    '    color: var(--color-text-muted, #6B6A64);',
    '    opacity: 0.55;',
    '  }',
    '  .val-zero {',
    '    color: var(--color-text-muted, #6B6A64);',
    '  }',
    '  @media (prefers-reduced-motion: reduce) {',
    '    :host, :root {',
    '      --dur-fast: 0ms;',
    '      --dur-normal: 0ms;',
    '      --dur-slow: 0ms;',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
}

function buildDesignMdFromSpec(spec                )         {
  const colorRows = Object.entries(spec.colors.light)
    .map(([k, lightVal]) => {
      const darkVal = spec.colors.dark[k] ?? '-';
      return `| \`--color-${slugifyTokenKey(k)}\` | \`${lightVal}\` | \`${darkVal}\` |`;
    })
    .join('\n');

  const typeRows = spec.typography.scale
    .map(
      (s) =>
        `| ${s.name} | \`--text-${slugifyTokenKey(s.name)}\` | ${s.sizePx}px / ${s.lineHeightPx}px | ${s.weight} | ${s.trackingEm}em |`,
    )
    .join('\n');

  const codeBindingRows = [
    ...Object.entries(spec.colors.light).slice(0, 6).map(([k, v]) => {
      const slug = slugifyTokenKey(k);
      return `| Color · ${k} | \`var(--color-${slug})\` | \`tokens.color.${k}\` | \`${v}\` |`;
    }),
    ...spec.typography.scale.slice(0, 4).map((s) => {
      const slug = slugifyTokenKey(s.name);
      return `| Type · ${s.name} | \`var(--text-${slug})\` / \`var(--leading-${slug})\` | \`tokens.typography.${slug}\` | \`${s.sizePx}px / ${s.lineHeightPx}px\` |`;
    }),
    `| Spacing · card | \`var(--space-card)\` | \`tokens.spacing.cardPadding\` | \`${spec.spacing.cardPaddingPx}px\` |`,
    `| Radius · md | \`var(--radius-md)\` | \`tokens.radius.md\` | \`${spec.radii.md}px\` |`,
    `| Motion · normal | \`var(--dur-normal)\` / \`var(--ease-standard)\` | \`tokens.motion.duration.normal\` | \`${spec.motion.durationsMs.normal}ms\` |`,
  ].join('\n');

  const styleBriefText =
    typeof spec.styleBrief === 'string'
      ? spec.styleBrief
      : spec.styleBrief && typeof spec.styleBrief === 'object'
        ? Object.entries(spec.styleBrief                           )
            .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
            .join(' · ')
        : '';

  return [
    `# ${spec.brandName} — UE Specification (${spec.name})`,
    '',
    ...(styleBriefText ? [`> **Style Direction**: ${styleBriefText}`, ''] : []),
    `- **Template**: \`${spec.templateId}\` (\`${spec.platform}\`)`,
    `- **Active Packs**: ${spec.activePacks.length > 0 ? spec.activePacks.map((p) => `\`${p}\``).join(', ') : 'none (pure custom spec)'}`,
    `- **Brand Accent**: \`${spec.defaults.brandAccent}\` | **Density**: \`${spec.defaults.density}\` | **Corners**: \`${spec.defaults.cornerStyle}\` | **Motion**: \`${spec.defaults.motionFeel}\``,
    `- **Min Touch Target**: \`${spec.interaction.minTouchTargetPx}px\` | **Grid Base**: \`${spec.spacing.baseUnitPx}px\``,
    '',
    '## 1. Color Roles (Bind via `var(--color-*)` — Zero Raw Hex)',
    '| Token | Light | Dark |',
    '|---|---|---|',
    colorRows,
    '',
    '## 2. Typography Scale (Bind via `var(--text-*)` / `var(--leading-*)`)',
    '| Role | Token | Size / Line-Height | Weight | Tracking |',
    '|---|---|---|---|---|',
    typeRows,
    '',
    '## 3. Spacing, Radii & Motion Tokens',
    `- **Spacing Scale (\`--space-0..N\`)**: ${spec.spacing.scalePx.map((n) => `${n}px`).join(', ')}`,
    `- **Layout Anchors**: page \`--space-page: ${spec.spacing.pageMarginPx}px\`, section \`--space-section: ${spec.spacing.sectionGapPx}px\`, card \`--space-card: ${spec.spacing.cardPaddingPx}px\``,
    `- **Radii**: \`sm: ${spec.radii.sm}px\`, \`md: ${spec.radii.md}px\`, \`lg: ${spec.radii.lg}px\`, \`xl: ${spec.radii.xl}px\`, \`pill: ${spec.radii.pill}px\` (${spec.radii.concentricFormula ?? 'concentric'})`,
    `- **Motion**: \`--dur-fast: ${spec.motion.durationsMs.fast}ms\`, \`--dur-normal: ${spec.motion.durationsMs.normal}ms\`, \`--dur-slow: ${spec.motion.durationsMs.slow}ms\`; easings \`--ease-standard\`, \`--ease-snappy\`, \`--ease-bouncy\`, \`--ease-exit\``,
    `- **Required Interaction States**: ${spec.interaction.states.join(', ')}`,
    '',
    '## 4. Design-to-Code Variable Binding Contract (Single Source of Truth)',
    '| Role | CSS / Board Variable | DTCG Token Path | Resolved Value |',
    '|---|---|---|---|',
    codeBindingRows,
    '',
    '## 5. Layout, Hierarchy & CJK/Latin Guardrails (`layoutAndTypographyGuardrails`)',
    (() => {
      const g = mergeLayoutAndTypographyGuardrails(spec.layoutAndTypographyGuardrails);
      return [
        `- **Hierarchy Ceilings**: \`<=${g.maxDistinctFontSizes}\` distinct font sizes, \`<=${g.maxFontFamilies}\` font families, \`${g.maxFocalHeroesPerViewport}\` focal hero/viewport, \`<=${g.maxPrimarySolidCtasPerViewport}\` primary solid CTA/viewport, \`<=${g.maxNestedBorderedCards}\` nested bordered card depth.`,
        `- **Density & Proximity**: \`<=${g.maxBadgesPerCard}\` badges/card, \`<=${g.maxBadgesPerListRow}\` badge/row, \`<=${g.maxDataPointsPerListRow}\` data points/row, section/item gap \`>=${g.minSectionToItemGapRatio}x\`, \`grid-auto-flow: dense\` ${g.forbidGridAutoFlowDense ? 'FORBIDDEN' : 'allowed'}.`,
        `- **Negative Space Floors**: editorial \`>=${g.minNegativeSpacePct.editorial}%\`, mobile \`>=${g.minNegativeSpacePct.mobile}%\`, SaaS Bento \`>=${g.minNegativeSpacePct.saasBento}%\`, Pro Telemetry \`>=${g.minNegativeSpacePct.proTelemetry}%\`.`,
        `- **CJK/Latin & Dynamic Type**: Latin-first font stack (\`${g.cjkMixedRules.latinFirstFontStack}\`), CJK body line-height \`>=${g.cjkMixedRules.minBodyLineHeight}\`, \`<=14px\` CJK weight \`<=${g.cjkMixedRules.maxSmallTextWeightPx14}\`, prose measure \`<=${g.cjkMixedRules.maxProseMeasureEm}em\`, numeric tables \`${g.tableNumericRules.align}\` + \`tabular-nums\`, \`${g.dynamicTypeScaleResilience}x\` Dynamic Type zero-clipping resilience.`,
      ].join('\n');
    })(),
    '',
    '### Table Spectrum & Guardrails (`tableGuardrails`)',
    (() => {
      const tg = mergeTableGuardrails(spec.tableGuardrails);
      const open = tg.editorialOpenTableRules;
      return [
        `- **Editorial Borderless Open Table (\`.ag-table-open\` / \`data-table-variant="editorial-open"\`)**: 2–3 col reading/chat tables — flush-left with prose (\`${open.flushLeftWithProse}\`), no header fill (\`${open.forbidHeaderBg}\`), no vertical borders (\`${open.forbidVerticalBorders}\`), no last-row bottom border (\`${open.forbidLastRowBottomBorder}\`), \`vertical-align: top\`, gutter \`>=${open.minColumnGutterPx}px\`.`,
        `- **SaaS Operational Table (\`.ag-table-saas\` / \`data-table-variant="saas-operational"\`)**: 4–${tg.maxDesktopVisibleColumns} col sticky hairline tables — \`border-collapse: separate\`, 100% opaque sticky surfaces, right-aligned \`.col-num\` + \`tabular-nums\` + \`24px\` opposing buffer, \`.status-dot\` (7px), \`.val-null\` (\`—\`) / \`.val-zero\`, touch targets \`>=${tg.minTouchTargetPx}px\`, mobile sticky col \`<=${tg.maxMobileStickyColPct}%\`.`,
        `- **Editable Grid (\`data-table-variant="editable-grid"\`)**: 8+ col spreadsheet mode — \`${tg.densityRowHeightsPx.compact?.[0] ?? 30}–${tg.densityRowHeightsPx.compact?.[1] ?? 38}px\` compact rows, subtle cell gridlines allowed.`,
      ].join('\n');
    })(),
    '',
    '## 6. Semantic Contract (Authority, Wait Ladder, Popup Escalation & Terminology)',
    ...(() => {
      const lines           = [];
      const order = spec.authorityOrder ?? DEFAULT_AUTHORITY_ORDER;
      lines.push('### Resolution Authority');
      order.forEach((a, i) => lines.push(`${i + 1}. **${a.layer}**: ${a.rule}`));
      const w = spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS;
      const td = spec.interaction.toastDurations ?? DEFAULT_TOAST_DURATIONS;
      lines.push(
        '',
        '### Wait & Feedback Ladder',
        `- **Press**: \`${w.pressMs}ms\` · **Show loading**: \`>=${w.showMs}ms\` (hold \`>=${w.holdMs}ms\` to avoid flicker) · **Explain in words**: \`>=${w.sayMs}ms\` · **Offer Cancel/Retry**: \`>=${w.wayOutMs}ms\``,
        `- **Toast duration**: \`${td.plainMs}ms\` plain / \`${td.withActionMs}ms\` with action (Undo/Retry)`,
      );
      const ladder = spec.popupLadder ?? DEFAULT_POPUP_LADDER;
      lines.push('', '### Popup Escalation Ladder (Pick the Mildest Kind That Fits)');
      lines.push('| Kind | Use When | Dismiss |');
      lines.push('|---|---|---|');
      for (const p of ladder) {
        lines.push(`| \`${p.kind}\` | ${p.useWhen} | ${p.dismiss} |`);
      }
      const states = spec.semanticStates ?? DEFAULT_SEMANTIC_STATES;
      lines.push('', '### Semantic States');
      lines.push('| Key | Label | Tone | Dot | Copy (EN / ZH) |');
      lines.push('|---|---|---|---|---|');
      for (const st of states) {
        const copyStr = st.copy ? `${st.copy.en}${st.copy.zh ? ` / ${st.copy.zh}` : ''}` : '—';
        lines.push(`| \`${st.key}\` | ${st.label} | ${st.tone ?? 'none'} | ${st.dot ? 'yes' : 'no'} | ${copyStr} |`);
      }
      const terms = spec.terminology?.terms ?? [];
      if (terms.length > 0) {
        lines.push('', '### Product Terminology');
        lines.push('| Preferred (EN / ZH) | Meaning | Avoid |');
        lines.push('|---|---|---|');
        for (const t of terms) {
          const pref = `${t.preferred.en}${t.preferred.zh ? ` / ${t.preferred.zh}` : ''}`;
          const avoid = [...(t.forbidden?.en ?? []), ...(t.forbidden?.zh ?? [])].join(', ') || '—';
          lines.push(`| ${pref} | ${t.meaning} | ${avoid} |`);
        }
      }
      return lines;
    })(),
    '',
  ].join('\n');
}

function buildTweaksControlsForSpec(spec                )                 {
  return [
    {
      key: 'brandAccent',
      label: 'Brand Accent',
      cssVar: '--color-accent',
      type: 'color',
      value: spec.defaults.brandAccent,
      defaultValue: spec.defaults.brandAccent,
    },
    {
      key: 'cardPadding',
      label: 'Card Padding',
      cssVar: '--space-card',
      type: 'range',
      value: spec.spacing.cardPaddingPx,
      defaultValue: spec.spacing.cardPaddingPx,
      min: Math.max(8, spec.spacing.baseUnitPx * 2),
      max: spec.spacing.baseUnitPx * 10,
      step: spec.spacing.baseUnitPx,
      unit: 'px',
    },
    {
      key: 'radiusMd',
      label: 'Corner Radius (MD)',
      cssVar: '--radius-md',
      type: 'range',
      value: spec.radii.md,
      defaultValue: spec.radii.md,
      min: 0,
      max: 28,
      step: 2,
      unit: 'px',
    },
    {
      key: 'radiusLg',
      label: 'Corner Radius (LG)',
      cssVar: '--radius-lg',
      type: 'range',
      value: spec.radii.lg,
      defaultValue: spec.radii.lg,
      min: 0,
      max: 36,
      step: 2,
      unit: 'px',
    },
    {
      key: 'motionNormal',
      label: 'Motion Duration',
      cssVar: '--dur-normal',
      type: 'range',
      value: spec.motion.durationsMs.normal,
      defaultValue: spec.motion.durationsMs.normal,
      min: 0,
      max: 500,
      step: 20,
      unit: 'ms',
    },
  ];
}

function tryHexLuminance(raw         )                {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  const m6 = /^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/.exec(trimmed);
  if (m3?.[1]) {
    const [r, g, b] = m3[1].split('');
    return relativeLuminance(`#${r}${r}${g}${g}${b}${b}`);
  }
  if (m6?.[1]) {
    return relativeLuminance(`#${m6[1]}`);
  }
  return null;
}

export function isDarkFirstSpec(spec                                               , custom                        )          {
  const hasCustomDark = Boolean(custom?.colors?.dark && Object.keys(custom.colors.dark).length > 0);
  const hasCustomLight = Boolean(custom?.colors?.light && Object.keys(custom.colors.light).length > 0);
  if (hasCustomDark && !hasCustomLight) return true;
  if (hasCustomLight && custom?.colors?.light) {
    const customLightBg =
      custom.colors.light.bgCanvas ??
      custom.colors.light.background ??
      custom.colors.light.bgSurface ??
      custom.colors.light.surface;
    const lum = tryHexLuminance(customLightBg);
    if (lum !== null && lum < 0.4) return true;
  }
  const brief = String(spec.styleBrief ?? '').toLowerCase();
  if (brief && (/\b(dark|obsidian|midnight|noir)\b|暗黑|深色|黑曜石/.test(brief)) && !(/\b(light-first|warm paper)\b|浅色优先|暖纸/.test(brief))) {
    return true;
  }
  return false;
}

function buildCompactInlineTokenVars(spec                , surfaceMode                  )         {
  const fontSans = ensureLatinFirstCjkStack(spec.typography.fontSans, 'sans');
  const fontSerif =
    'Georgia, "New York", "Iowan Old Style", "Songti SC", "STSong", "Noto Serif CJK SC", serif';
  const fontMono = ensureLatinFirstCjkStack(spec.typography.fontMono, 'mono');

  const lightColorDecls = Object.entries(spec.colors.light)
    .map(([k, v]) => `--color-${slugifyTokenKey(k)}: ${v};`)
    .join(' ');
  const darkColorDecls = Object.entries(spec.colors.dark)
    .map(([k, v]) => `--color-${slugifyTokenKey(k)}: ${v};`)
    .join(' ');
  const typeDecls = spec.typography.scale
    .map((step) => {
      const slug = slugifyTokenKey(step.name);
      return `--text-${slug}: ${step.sizePx}px; --leading-${slug}: ${step.lineHeightPx}px; --weight-${slug}: ${step.weight}; --tracking-${slug}: ${step.trackingEm}em;`;
    })
    .join(' ');
  const spaceDecls = [
    `--space-base: ${spec.spacing.baseUnitPx}px;`,
    `--space-page: ${spec.spacing.pageMarginPx}px;`,
    `--space-section: ${spec.spacing.sectionGapPx}px;`,
    `--space-card: ${spec.spacing.cardPaddingPx}px;`,
    ...spec.spacing.scalePx.map((px, idx) => `--space-${idx}: ${px}px;`),
  ].join(' ');
  const radiusMotionDecls = [
    `--radius-sm: ${spec.radii.sm}px;`,
    `--radius-md: ${spec.radii.md}px;`,
    `--radius-lg: ${spec.radii.lg}px;`,
    `--radius-xl: ${spec.radii.xl}px;`,
    `--radius-pill: ${spec.radii.pill}px;`,
    `--dur-fast: ${spec.motion.durationsMs.fast}ms;`,
    `--dur-normal: ${spec.motion.durationsMs.normal}ms;`,
    `--dur-slow: ${spec.motion.durationsMs.slow}ms;`,
    `--ease-standard: ${spec.motion.easings.standard};`,
    `--ease-snappy: ${spec.motion.easings.snappy};`,
    `--ease-bouncy: ${spec.motion.easings.bouncy};`,
    `--ease-exit: ${spec.motion.easings.exit};`,
    `--touch-min: ${spec.interaction.minTouchTargetPx}px;`,
  ].join(' ');

  const defaultColorDecls = surfaceMode === 'dark' ? `${lightColorDecls} ${darkColorDecls}`.trim() : lightColorDecls;
  return [
    `    :root, :host { ${defaultColorDecls} --font-sans: ${fontSans}; --font-serif: ${fontSerif}; --font-mono: ${fontMono}; ${typeDecls} ${spaceDecls} ${radiusMotionDecls} }`,
    `    :root[data-surface-mode="light"], :host([data-surface-mode="light"]), [data-surface-mode="light"] { ${lightColorDecls} }`,
    `    :root[data-surface-mode="dark"], :host([data-surface-mode="dark"]), [data-surface-mode="dark"] { ${darkColorDecls} }`,
  ].join('\n');
}

export function generateSpecSheetHtml(spec                , surfaceMode                   = 'light')         {
  const lightColors = spec.colors.light ?? {};
  const darkColors = spec.colors.dark ?? {};
  const activeColors = surfaceMode === 'dark' ? darkColors : lightColors;
  const fallbackColors = surfaceMode === 'dark' ? lightColors : darkColors;

  const orderedKeys           = [];
  for (const k of Object.keys(activeColors)) {
    if (!orderedKeys.includes(k)) orderedKeys.push(k);
  }
  for (const k of Object.keys(fallbackColors)) {
    if (!orderedKeys.includes(k)) orderedKeys.push(k);
  }

  const swatchCards = orderedKeys
    .map((k, i) => {
      const slug = slugifyTokenKey(k);
      const lightVal = lightColors[k];
      const darkVal = darkColors[k];
      const chipHex = (surfaceMode === 'dark' ? (darkVal ?? lightVal) : (lightVal ?? darkVal)) ?? '#888888';
      const valDisplay =
        surfaceMode === 'dark' && darkVal
          ? (lightVal && lightVal.toLowerCase() !== darkVal.toLowerCase()
              ? `D ${escapeHtmlText(darkVal)} · L ${escapeHtmlText(lightVal)}`
              : escapeHtmlText(darkVal))
          : (darkVal && lightVal && darkVal.toLowerCase() !== lightVal.toLowerCase()
              ? `L ${escapeHtmlText(lightVal)} · D ${escapeHtmlText(darkVal)}`
              : escapeHtmlText(chipHex));
      return `      <div class="swatch-card" data-ue-id="spec-swatch-${i}">
        <div class="swatch-chip" style="background: ${escapeHtmlText(chipHex)}; background: var(--color-${slug}, ${escapeHtmlText(chipHex)});" data-ue-id="spec-swatch-chip-${i}"></div>
        <div class="swatch-meta">
          <div class="swatch-name" data-ue-id="spec-swatch-name-${i}">--color-${escapeHtmlText(slug)}</div>
          <div class="swatch-val" data-ue-id="spec-swatch-val-${i}">${valDisplay}</div>
        </div>
      </div>`;
    })
    .join('\n');

  const hasCjkContext = /[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF]/.test(
    `${spec.brandName} ${spec.name} ${spec.styleBrief ?? ''}`,
  );
  const specimenCopy = hasCjkContext
    ? 'Aa 永 · 清晰克制的排版节奏 · The quick brown fox 0123456789'
    : 'The quick brown fox 0123456789';

  const typeRows = spec.typography.scale
    .map((step, i) => {
      const slug = slugifyTokenKey(step.name);
      return `      <div class="type-row" data-ue-id="spec-type-${i}">
        <div class="type-meta">
          <span class="mono-pill">--text-${escapeHtmlText(slug)}</span>
          <span class="type-nums">${step.sizePx}px / ${step.lineHeightPx}px · w${step.weight} · ${step.trackingEm}em</span>
        </div>
        <div class="type-sample" style="font-size: var(--text-${slug}); line-height: var(--leading-${slug}); font-weight: var(--weight-${slug}); letter-spacing: var(--tracking-${slug});" data-ue-id="spec-type-sample-${i}">
          ${hasCjkContext ? specimenCopy : `${escapeHtmlText(step.name)} — ${specimenCopy}`}
        </div>
      </div>`;
    })
    .join('\n');

  const spacingBars = spec.spacing.scalePx
    .filter((px) => px > 0 && px <= 96)
    .slice(0, 10)
    .map((px, i) => {
      const idx = spec.spacing.scalePx.indexOf(px);
      return `      <div class="space-row" data-ue-id="spec-space-${i}">
        <span class="mono-pill">--space-${idx}</span>
        <div class="space-bar-track"><div class="space-bar-fill" style="width: var(--space-${idx});"></div></div>
        <span class="type-nums">${px}px</span>
      </div>`;
    })
    .join('\n');

  const motionStrips = [
    { id: 'fast', label: 'Fast / Micro', durVar: '--dur-fast', easeVar: '--ease-snappy', ms: spec.motion.durationsMs.fast },
    { id: 'normal', label: 'Normal / Standard', durVar: '--dur-normal', easeVar: '--ease-standard', ms: spec.motion.durationsMs.normal },
    { id: 'slow', label: 'Slow / Expressive', durVar: '--dur-slow', easeVar: '--ease-bouncy', ms: spec.motion.durationsMs.slow },
  ]
    .map(
      (m) => `      <div class="motion-strip" tabindex="0" data-ue-id="spec-motion-${m.id}">
        <div class="motion-header">
          <span class="swatch-name">${escapeHtmlText(m.label)}</span>
          <span class="type-nums">${m.ms}ms · var(${m.easeVar})</span>
        </div>
        <div class="motion-track">
          <div class="motion-dot" style="transition: transform var(${m.durVar}) var(${m.easeVar});"></div>
        </div>
      </div>`,
    )
    .join('\n');

  const states = ['default', 'hover', 'focus-visible', 'active', 'disabled', 'loading'];
  const stateCells = states
    .map(
      (st) => `      <div class="state-cell" data-ue-id="spec-state-${st}">
        <span class="mono-pill">${st}</span>
        <button type="button" class="demo-btn state-${st}" ${st === 'disabled' ? 'disabled' : ''} data-ue-id="spec-btn-${st}">
          ${st === 'loading' ? 'Saving...' : 'Primary Action'}
        </button>
      </div>`,
    )
    .join('\n');

  const activeKeyMap = new Map                ();
  for (const k of orderedKeys) {
    const val = (surfaceMode === 'dark' ? (darkColors[k] ?? lightColors[k]) : (lightColors[k] ?? darkColors[k])) ?? '';
    activeKeyMap.set(slugifyTokenKey(k), val);
  }
  const pickRole = (candidates          , fallbackSlug        , fallbackHex        )                                  => {
    for (const c of candidates) {
      if (activeKeyMap.has(c)) {
        return { cssVar: `--color-${c}`, hex: activeKeyMap.get(c) || fallbackHex };
      }
    }
    return { cssVar: `--color-${fallbackSlug}`, hex: activeKeyMap.get(fallbackSlug) || fallbackHex };
  };
  const bgRole = pickRole(
    ['bg-canvas', 'background', 'bg-surface'],
    slugifyTokenKey(orderedKeys[0] ?? 'bgCanvas'),
    surfaceMode === 'dark' ? '#09090B' : '#FAFAFA',
  );
  const surfaceRole = pickRole(
    ['bg-surface', 'surface-elevated', 'surface'],
    bgRole.cssVar.replace('--color-', ''),
    surfaceMode === 'dark' ? '#18181B' : '#FFFFFF',
  );
  const textRole = pickRole(
    ['text-primary', 'ink', 'on-surface', 'text'],
    'text-primary',
    surfaceMode === 'dark' ? '#FAFAFA' : '#18181B',
  );
  const mutedRole = pickRole(
    ['text-secondary', 'text-muted', 'muted'],
    textRole.cssVar.replace('--color-', ''),
    surfaceMode === 'dark' ? '#A1A1AA' : '#52525B',
  );
  const borderRole = pickRole(
    ['border-subtle', 'border', 'outline'],
    mutedRole.cssVar.replace('--color-', ''),
    surfaceMode === 'dark' ? '#27272A' : '#E4E4E7',
  );
  const bgVar = bgRole.cssVar;
  const surfaceVar = surfaceRole.cssVar;
  const textVar = textRole.cssVar;
  const mutedVar = mutedRole.cssVar;
  const borderVar = borderRole.cssVar;
  const inlineTokenVarsCss = buildCompactInlineTokenVars(spec, surfaceMode);

  const cleanedSpecName = spec.name
    .replace(/\s*\(Style-Agnostic Scaffold\)\s*/gi, '')
    .replace(/\bStyle-Agnostic Scaffold\b/gi, '')
    .trim();
  const platformSuffix = spec.platform && spec.platform !== 'custom' ? ` (${spec.platform})` : '';
  const subtitleText =
    cleanedSpecName && cleanedSpecName.toLowerCase() !== spec.brandName.toLowerCase()
      ? `${cleanedSpecName}${platformSuffix} · Live token-bound contract`
      : `${spec.brandName}${platformSuffix} · Live token-bound contract`;

  return `<!doctype html>
<html lang="en" data-surface-mode="${surfaceMode}">
<head>
  <meta charset="utf-8" />
  <title>00 UE Spec Sheet — ${escapeHtmlText(spec.brandName)}</title>
  <style>
${inlineTokenVarsCss}
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      min-height: 100%;
      background: ${escapeHtmlText(bgRole.hex)};
      background: var(${bgVar}, ${escapeHtmlText(bgRole.hex)});
      color: ${escapeHtmlText(textRole.hex)};
      color: var(${textVar}, ${escapeHtmlText(textRole.hex)});
    }
    :host, .ag-board-root {
      display: block;
      width: 100%;
      min-height: 100%;
      background: ${escapeHtmlText(bgRole.hex)};
      background: var(${bgVar}, ${escapeHtmlText(bgRole.hex)});
      color: ${escapeHtmlText(textRole.hex)};
      color: var(${textVar}, ${escapeHtmlText(textRole.hex)});
      font-family: var(--font-sans);
      padding: var(--space-page);
      box-sizing: border-box;
      overflow-x: hidden;
    }
    * { box-sizing: border-box; }
    .spec-header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-end;
      gap: var(--space-card);
      padding-bottom: var(--space-card);
      border-bottom: 1px solid var(${borderVar});
      margin-bottom: var(--space-section);
    }
    .spec-title { margin: 0; font-size: var(--text-title, 28px); line-height: 1.2; font-weight: 700; letter-spacing: -0.02em; }
    .spec-sub { margin: var(--space-1, 4px) 0 0; color: var(${mutedVar}); font-size: var(--text-body, 14px); }
    .badge-row { display: flex; flex-wrap: wrap; gap: var(--space-2, 8px); min-width: 0; }
    .mono-pill {
      display: inline-block;
      font-family: var(--font-mono);
      font-size: var(--text-caption, 12px);
      padding: 2px 8px;
      border-radius: var(--radius-sm);
      border: 1px solid var(${borderVar});
      background: var(${surfaceVar});
      color: var(${mutedVar});
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    .spec-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: var(--space-section); }
    .spec-section {
      border-top: 1px solid var(${borderVar});
      padding-top: var(--space-card);
      min-width: 0;
    }
    .spec-section.full { grid-column: 1 / -1; }
    .section-heading { margin: 0 0 var(--space-card); font-size: var(--text-caption, 12px); text-transform: uppercase; letter-spacing: 0.08em; color: var(${mutedVar}); }
    .swatch-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(176px, 1fr)); gap: var(--space-2, 8px); }
    .swatch-card { border: 1px solid var(${borderVar}); border-radius: var(--radius-md); overflow: hidden; background: var(${surfaceVar}); min-width: 0; }
    .swatch-chip { height: 48px; border-bottom: 1px solid var(${borderVar}); }
    .swatch-meta { padding: var(--space-2, 8px); min-width: 0; }
    .swatch-name { font-family: var(--font-mono); font-size: var(--text-caption, 12px); font-weight: 500; overflow-wrap: anywhere; }
    .swatch-val, .type-nums { font-family: var(--font-mono); font-variant-numeric: tabular-nums lining-nums; font-size: var(--text-caption, 12px); color: var(${mutedVar}); overflow-wrap: anywhere; }
    .type-list { display: flex; flex-direction: column; gap: var(--space-2, 8px); }
    .type-row { padding-bottom: var(--space-2, 8px); border-bottom: 1px solid var(${borderVar}); }
    .type-meta { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
    .type-sample { padding-block: 0.18em; overflow-wrap: anywhere; font-variant-numeric: tabular-nums lining-nums; }
    .space-list { display: flex; flex-direction: column; gap: var(--space-2, 8px); }
    .space-row { display: grid; grid-template-columns: 96px 1fr 48px; align-items: center; gap: var(--space-2, 8px); }
    .space-bar-track { height: 10px; border-radius: var(--radius-pill); background: var(${surfaceVar}); overflow: hidden; }
    .space-bar-fill { height: 100%; border-radius: var(--radius-pill); background: var(--color-accent); }
    .concentric-outer {
      padding: var(--space-card);
      border-radius: var(--radius-xl);
      border: 1px solid var(${borderVar});
      background: var(${surfaceVar});
    }
    .concentric-inner {
      padding: var(--space-card);
      border-radius: var(--radius-md);
      outline: 1px dashed var(--color-accent);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .state-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-2, 8px); }
    .state-cell {
      display: flex; flex-direction: column; gap: var(--space-2, 8px);
      padding: var(--space-2, 8px); border: 1px solid var(${borderVar}); border-radius: var(--radius-md); background: var(${surfaceVar});
    }
    .demo-btn {
      min-height: var(--touch-min);
      padding: 0 var(--space-card);
      border: none;
      border-radius: var(--radius-md);
      background: var(--color-accent);
      color: var(--color-on-accent);
      font-family: var(--font-sans);
      font-weight: 600;
      cursor: pointer;
      transition: transform var(--dur-fast) var(--ease-snappy), opacity var(--dur-fast) var(--ease-standard);
    }
    .demo-btn.state-hover { opacity: 0.9; transform: translateY(-1px); }
    .demo-btn.state-focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
    .demo-btn.state-active { transform: scale(0.97); }
    .demo-btn.state-disabled { opacity: 0.42; cursor: not-allowed; }
    .demo-btn.state-loading { opacity: 0.72; }
    .motion-list { display: flex; flex-direction: column; gap: var(--space-2, 8px); }
    .motion-strip {
      padding: var(--space-2, 8px);
      border: 1px solid var(${borderVar});
      border-radius: var(--radius-md);
      background: var(${surfaceVar});
      cursor: pointer;
    }
    .motion-header { display: flex; justify-content: space-between; margin-bottom: 6px; }
    .motion-track { height: 22px; border-radius: var(--radius-pill); background: var(${bgVar}); padding: 3px; }
    .motion-dot { width: 16px; height: 16px; border-radius: var(--radius-pill); background: var(--color-accent); }
    .motion-strip:hover .motion-dot, .motion-strip:focus .motion-dot { transform: translateX(180px); }
    .guardrail-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-2, 8px); }
    .guardrail-card { padding: var(--space-2, 8px); border: 1px solid var(${borderVar}); border-radius: var(--radius-md); background: var(${surfaceVar}); }
    .cjk-sample { margin: var(--space-2, 8px) 0 0; font-size: var(--text-body, 16px); line-height: 1.72; letter-spacing: 0.015em; max-width: 38em; }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition-duration: 0.01ms !important;
        animation-duration: 0.01ms !important;
      }
    }
  </style>
</head>
<body data-surface-mode="${surfaceMode}">
  <main class="ag-board-root" data-ue-id="spec-root" data-surface-mode="${surfaceMode}" data-screen-label="00 UE Spec Sheet">
    <header class="spec-header" data-ue-id="spec-header">
      <div>
        <h1 class="spec-title" data-ue-id="spec-title">${escapeHtmlText(spec.brandName)} · UE Specification</h1>
        <p class="spec-sub" data-ue-id="spec-subtitle">${escapeHtmlText(subtitleText)}</p>
      </div>
      <div class="badge-row" data-ue-id="spec-badges">
        <span class="mono-pill">density: ${escapeHtmlText(spec.defaults.density)}</span>
        <span class="mono-pill">corners: ${escapeHtmlText(spec.defaults.cornerStyle)}</span>
        <span class="mono-pill">motion: ${escapeHtmlText(spec.defaults.motionFeel)}</span>
        <span class="mono-pill">grid: ${spec.spacing.baseUnitPx}px</span>
        <span class="mono-pill">touch: >=${spec.interaction.minTouchTargetPx}px</span>
      </div>
    </header>

    <div class="spec-grid" data-ue-id="spec-grid">
      <section class="spec-section full" data-ue-id="spec-section-colors">
        <h2 class="section-heading">01 · Color Roles (60-30-10 Light / Dark)</h2>
        <div class="swatch-grid">
${swatchCards}
        </div>
      </section>

      <section class="spec-section full" data-ue-id="spec-section-typography">
        <h2 class="section-heading">02 · Typography Scale &amp; Optical Tracking</h2>
        <div class="type-list">
${typeRows}
        </div>
      </section>

      <section class="spec-section" data-ue-id="spec-section-spacing">
        <h2 class="section-heading">03 · ${spec.spacing.baseUnitPx}px Spacing Grid</h2>
        <div class="space-list">
${spacingBars}
        </div>
      </section>

      <section class="spec-section" data-ue-id="spec-section-radii">
        <h2 class="section-heading">04 · Concentric Radii &amp; Surfaces</h2>
        <div class="concentric-outer" data-ue-id="spec-concentric-outer">
          <div class="concentric-inner" data-ue-id="spec-concentric-inner">
            <span class="swatch-name">r_outer: ${spec.radii.xl}px -> r_inner: ${spec.radii.md}px</span>
            <span class="mono-pill">${escapeHtmlText(spec.radii.concentricFormula ?? 'max(8px, r_outer - p)')}</span>
          </div>
        </div>
      </section>

      <section class="spec-section" data-ue-id="spec-section-states">
        <h2 class="section-heading">05 · Interaction States (Min ${spec.interaction.minTouchTargetPx}px)</h2>
        <div class="state-grid">
${stateCells}
        </div>
      </section>

      <section class="spec-section" data-ue-id="spec-section-motion">
        <h2 class="section-heading">06 · Motion &amp; Spring Curves (Hover / Focus)</h2>
        <div class="motion-list">
${motionStrips}
        </div>
      </section>

      <section class="spec-section full" data-ue-id="spec-section-guardrails">
        <h2 class="section-heading">07 · Layout, Hierarchy &amp; CJK/Latin Guardrails</h2>
        <div class="guardrail-grid">
          <div class="guardrail-card" data-ue-id="spec-guard-hier">
            <div class="swatch-name">Hierarchy Ceilings</div>
            <div class="type-nums">&lt;=${mergeLayoutAndTypographyGuardrails(spec.layoutAndTypographyGuardrails).maxDistinctFontSizes} sizes · &lt;=${mergeLayoutAndTypographyGuardrails(spec.layoutAndTypographyGuardrails).maxFontFamilies} families · &lt;=${mergeLayoutAndTypographyGuardrails(spec.layoutAndTypographyGuardrails).maxNestedBorderedCards} nested card</div>
          </div>
          <div class="guardrail-card" data-ue-id="spec-guard-cjk">
            <div class="swatch-name">CJK + Latin Rules</div>
            <div class="type-nums">Latin-first · LH &gt;=${mergeLayoutAndTypographyGuardrails(spec.layoutAndTypographyGuardrails).cjkMixedRules.minBodyLineHeight} · &lt;=${mergeLayoutAndTypographyGuardrails(spec.layoutAndTypographyGuardrails).cjkMixedRules.maxProseMeasureEm}em</div>
          </div>
          <div class="guardrail-card" data-ue-id="spec-guard-scale">
            <div class="swatch-name">Scale &amp; Table Rules</div>
            <div class="type-nums">${mergeLayoutAndTypographyGuardrails(spec.layoutAndTypographyGuardrails).dynamicTypeScaleResilience}x Dynamic Type · tabular-nums right</div>
          </div>
        </div>
        <p class="cjk-sample" lang="zh" data-ue-id="spec-cjk-sample">中英混排基准：拉丁字形优先于汉字，行高 1.72 配合 38em 行宽与 1,280.50 等宽数字，在 1.35x 缩放下依然保持清晰呼吸感。</p>
      </section>

      <section class="spec-section full" data-ue-id="spec-section-semantic">
        <h2 class="section-heading">08 · Semantic Contract (Wait Ladder &amp; Popup Escalation)</h2>
        <div class="guardrail-grid"><div class="guardrail-card" data-ue-id="spec-sem-wait"><div class="swatch-name">Wait &amp; Hold Ladder</div><div class="type-nums">press ${(spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS).pressMs}ms · show ${(spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS).showMs}ms · hold ${(spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS).holdMs}ms · say ${(spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS).sayMs}ms · exit ${(spec.interaction.waitThresholds ?? DEFAULT_WAIT_THRESHOLDS).wayOutMs}ms</div></div><div class="guardrail-card" data-ue-id="spec-sem-popups"><div class="swatch-name">Popup Escalation (${(spec.popupLadder ?? DEFAULT_POPUP_LADDER).length} tiers)</div><div class="type-nums">${escapeHtmlText((spec.popupLadder ?? DEFAULT_POPUP_LADDER).map((p) => p.kind).join(' → '))}</div></div><div class="guardrail-card" data-ue-id="spec-sem-states"><div class="swatch-name">Semantic States (${(spec.semanticStates ?? DEFAULT_SEMANTIC_STATES).length})</div><div class="type-nums">${escapeHtmlText((spec.semanticStates ?? DEFAULT_SEMANTIC_STATES).map((s) => s.key).join(' · '))}</div></div></div>
      </section>
    </div>
  </main>
</body>
</html>
`;
}

export async function initUeSpecFromTemplate(
  pluginRoot        ,
  workspaceRoot        ,
  opts                    = {},
)                            {
  const effectiveTemplateId = (opts.templateId ?? 'custom-blank').trim() || 'custom-blank';
  const baseTemplate = loadRawTemplate(pluginRoot, effectiveTemplateId);
  const custom = opts.customSpec;

  const density                = opts.density ?? baseTemplate.defaults.density ?? 'comfortable';
  const cornerStyle                    = opts.cornerStyle ?? baseTemplate.defaults.cornerStyle ?? 'rounded';
  const motionFeel                   = opts.motionFeel ?? baseTemplate.defaults.motionFeel ?? 'fluid';

  const hasCustomAccent = typeof opts.brandAccent === 'string' && opts.brandAccent.trim().length > 0;
  const brandAccent = normalizeHexColor(
    opts.brandAccent ?? custom?.colors?.light?.accent ?? baseTemplate.defaults.brandAccent,
  );
  const onAccent = pickOnAccentColor(brandAccent);
  const brandName = (opts.brandName ?? custom?.name ?? baseTemplate.name).trim() || baseTemplate.name;

  // Apply base preset transforms first, then deep-merge explicit user+LLM customSpec overrides on top
  const transformedSpacing = applyDensityTransform(baseTemplate.spacing, density);
  const mergedSpacing                            = {
    ...transformedSpacing,
    ...(custom?.spacing ?? {}),
    ...(custom?.spacing?.scalePx ? { scalePx: [...custom.spacing.scalePx] } : {}),
  };

  const transformedRadii = applyCornerTransform(baseTemplate.radii, cornerStyle);
  const mergedRadii                          = {
    ...transformedRadii,
    ...(custom?.radii
      ? {
          ...(custom.radii.sm !== undefined ? { sm: parsePx(custom.radii.sm, transformedRadii.sm) } : {}),
          ...(custom.radii.md !== undefined ? { md: parsePx(custom.radii.md, transformedRadii.md) } : {}),
          ...(custom.radii.lg !== undefined ? { lg: parsePx(custom.radii.lg, transformedRadii.lg) } : {}),
          ...(custom.radii.xl !== undefined ? { xl: parsePx(custom.radii.xl, transformedRadii.xl) } : {}),
          ...(custom.radii.pill !== undefined ? { pill: parsePx(custom.radii.pill, transformedRadii.pill) } : {}),
          ...(custom.radii.concentricFormula ? { concentricFormula: custom.radii.concentricFormula } : {}),
        }
      : {}),
  };

  const semanticDefaults = mergeSemanticDefaults(baseTemplate, custom);

  const transformedMotion = applyMotionTransform(baseTemplate.motion, motionFeel);
  const mergedMotion                           = {
    durationsMs: {
      ...transformedMotion.durationsMs,
      ...(custom?.motion?.durationsMs ?? {}),
    },
    easings: {
      ...transformedMotion.easings,
      ...(custom?.motion?.easings ?? {}),
    },
    springs: semanticDefaults.springs,
    reducedMotion: custom?.motion?.reducedMotion ?? transformedMotion.reducedMotion,
  };

  const mergedTypography                               = {
    fontSans: ensureLatinFirstCjkStack(
      custom?.typography?.fontSans ?? baseTemplate.typography.fontSans,
      'sans',
    ),
    fontMono: ensureLatinFirstCjkStack(
      custom?.typography?.fontMono ?? baseTemplate.typography.fontMono,
      'mono',
    ),
    scale:
      Array.isArray(custom?.typography?.scale) && custom.typography.scale.length > 0
        ? custom.typography.scale
        : baseTemplate.typography.scale,
  };

  const mergedGuardrails = mergeLayoutAndTypographyGuardrails(
    baseTemplate.layoutAndTypographyGuardrails,
    custom?.layoutAndTypographyGuardrails,
  );
  const mergedTableGuardrails = mergeTableGuardrails(
    baseTemplate.tableGuardrails,
    custom?.tableGuardrails,
  );

  const mergedInteraction                                = {
    minTouchTargetPx: custom?.interaction?.minTouchTargetPx ?? baseTemplate.interaction.minTouchTargetPx,
    states:
      Array.isArray(custom?.interaction?.states) && custom.interaction.states.length > 0
        ? custom.interaction.states
        : baseTemplate.interaction.states,
    waitThresholds: semanticDefaults.waitThresholds,
    toastDurations: semanticDefaults.toastDurations,
  };

  const customLightCount = Object.keys(custom?.colors?.light ?? {}).length;
  const customDarkCount = Object.keys(custom?.colors?.dark ?? {}).length;
  const isCustomBlank = effectiveTemplateId === 'custom-blank';
  const replaceBlankLight = isCustomBlank && customLightCount >= 3;
  const replaceBlankDark = isCustomBlank && customDarkCount >= 3;

  const resolvedColors                           = {
    light: replaceBlankLight
      ? {
          ...(hasCustomAccent ? { accent: brandAccent, onAccent } : {}),
          ...(custom?.colors?.light ?? {}),
        }
      : replaceBlankDark && customLightCount === 0
        ? {
            ...(hasCustomAccent ? { accent: brandAccent, onAccent } : {}),
            ...(custom?.colors?.dark ?? {}),
          }
        : {
            ...baseTemplate.colors.light,
            ...(hasCustomAccent ? { accent: brandAccent, onAccent } : {}),
            ...(custom?.colors?.light ?? {}),
          },
    dark: replaceBlankDark
      ? {
          ...(hasCustomAccent ? { accent: brandAccent, onAccent } : {}),
          ...(custom?.colors?.dark ?? {}),
        }
      : replaceBlankLight && customDarkCount === 0
        ? {
            ...(hasCustomAccent ? { accent: brandAccent, onAccent } : {}),
            ...(custom?.colors?.light ?? {}),
          }
        : {
            ...baseTemplate.colors.dark,
            ...(hasCustomAccent ? { accent: brandAccent, onAccent } : {}),
            ...(custom?.colors?.dark ?? {}),
          },
    ...(baseTemplate.colors.elevated || custom?.colors?.elevated
      ? {
          elevated: {
            ...(baseTemplate.colors.elevated ?? {}),
            ...(custom?.colors?.elevated ?? {}),
          },
        }
      : {}),
  };

  const mergedActivePacks = Array.isArray(custom?.activePacks)
    ? [...custom.activePacks]
    : [...baseTemplate.activePacks];

  const resolvedSpec                 = {
    ...baseTemplate,
    schemaVersion: 1,
    templateId: effectiveTemplateId,
    name: custom?.name ?? baseTemplate.name,
    platform: custom?.platform ?? baseTemplate.platform,
    ...(custom?.styleBrief ?? baseTemplate.styleBrief
      ? { styleBrief: custom?.styleBrief ?? baseTemplate.styleBrief }
      : {}),
    activePacks: mergedActivePacks,
    brandName,
    generatedAt: new Date().toISOString(),
    defaults: {
      brandAccent,
      density,
      cornerStyle,
      motionFeel,
    },
    colors: resolvedColors,
    typography: mergedTypography,
    spacing: mergedSpacing,
    radii: mergedRadii,
    motion: mergedMotion,
    interaction: mergedInteraction,
    authorityOrder: semanticDefaults.authorityOrder,
    semanticStates: semanticDefaults.semanticStates,
    popupLadder: semanticDefaults.popupLadder,
    terminology: semanticDefaults.terminology,
    ...(semanticDefaults.components.length > 0 ? { components: semanticDefaults.components } : {}),
    layoutAndTypographyGuardrails: mergedGuardrails,
    tableGuardrails: mergedTableGuardrails,
  };

  ensureDesignWorkspace(workspaceRoot, {
    title: `${brandName} Design`,
    activePacks: resolvedSpec.activePacks,
  });

  const designDir = getDesignDir(workspaceRoot);
  const specPath = join(designDir, 'ue-spec.json');
  const tokensPath = join(designDir, 'tokens.json');
  const tokensCssPath = join(designDir, 'tokens.css');
  const designMdPath = join(designDir, 'DESIGN.md');
  const tweaksPath = join(designDir, 'tweaks.json');

  const { tokens, tokenCount } = buildDtcgTokensFromSpec(resolvedSpec);
  const tokensCss = compileUeSpecToTokensCss(resolvedSpec);
  const designMd = buildDesignMdFromSpec(resolvedSpec);

  atomicWriteJson(specPath, resolvedSpec);
  updateSystem(workspaceRoot, {project:{tokens,css:tokensCss,guide:designMd}});

  const tweaks               = {
    schemaVersion: 1,
    rev: 1,
    controls: buildTweaksControlsForSpec(resolvedSpec),
  };
  atomicWriteJson(tweaksPath, tweaks);

  const manifest = readManifest(workspaceRoot);
  manifest.activePacks = [...resolvedSpec.activePacks];
  manifest.tokensHash = shortHash(readFileSync(tokensPath));
  manifest.tweaksHash = shortHash(readFileSync(tweaksPath));
  manifest.rev += 1;
  writeManifestBack(workspaceRoot,manifest,{projectDirty:true,touchedBoardIds:[]});

  let specBoardId                    ;
  if (opts.createSpecBoard !== false) {
    specBoardId = '00-ue-spec-sheet';
    const preferDarkSpec = isDarkFirstSpec(resolvedSpec, custom);
    const specSurfaceMode                   = preferDarkSpec ? 'dark' : 'light';
    const specHtml = generateSpecSheetHtml(resolvedSpec, specSurfaceMode);
    const boardPlatform                = 'doc';
    const specPalette = preferDarkSpec ? resolvedSpec.colors.dark : resolvedSpec.colors.light;
    upsertBoard(workspaceRoot, {
      id: specBoardId,
      label: '00 UE Spec Sheet',
      platform: boardPlatform,
      renderMode: 'shadow-static',
      html: specHtml,
      w: 1200,
      h: 1480,
      dominantBg:
        specPalette.bgCanvas ??
        specPalette.background ??
        specPalette.bgSurface ??
        (preferDarkSpec ? '#0B0C0E' : '#FAF9F5'),
    });
  }

  return {
    specPath,
    tokensPath,
    tokensCssPath,
    designMdPath,
    ...(specBoardId ? { specBoardId } : {}),
    activePacks: resolvedSpec.activePacks,
    tokenCount,
  };
}
