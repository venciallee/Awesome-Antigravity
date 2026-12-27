                                                        

                              
                      
                                        
                           
                         
                           
                            
                            
                             
 

                                     
                               
                             
                                
                                    
 

                                         
                           
                                            
                                       
 

                                                      
                                         
                                    
                                              
                                                   
                                     
                                        
                                           
                                            
                                             
                                             
                                  
                                
                             
                                
                                   
    
                            
                                           
                                        
                                             
                                        
    
                                
                            
                                   
    
                                               
                                   
                                         
                                           
 

                                                
                                    
                                           
                                               
                                             
                                        
                                      
 

                                        
                                                
                                              
                                        
                                                 
                                                 
                                                   
                                             
                                          
                                     
                                                           
                                  
                                                 
                                                 
                                                     
    
                                                     
                                                                   
 

                             
                         
                                                                                         
    
                      
                                 
                                         
    
                     
                                                  
                                              
    
                                                                               
                                                   
 

                                     
                             
                        
                              
                              
                                             
                                             
                                      
                                
                                 
 

function extractCssFromHtml(html        )         {
  const blocks           = [];
  const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m                        ;
  while ((m = styleRegex.exec(html)) !== null) {
    if (m[1]) blocks.push(m[1]);
  }
  const inlineRegex = /\bstyle\s*=\s*["']([^"']+)["']/gi;
  while ((m = inlineRegex.exec(html)) !== null) {
    if (m[1]) blocks.push(`inline { ${m[1].trim().replace(/;+$/, '')}; }`);
  }
  return blocks.join('\n');
}

function stripScriptAndStyle(html        )         {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

function checkExternalUrlsAndCsp(boardId        , html        )                                             {
  const findings                = [];
  let count = 0;

  // Check external http(s) references in src, href, @import, url(...)
  // Allow standard SVG/HTML XML namespace URIs (xmlns="http://www.w3.org/...")
  const patterns                                          = [
    { regex: /<(?:script|img|iframe|video|audio|source)\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/gi, label: 'external media/script src' },
    { regex: /<link\b[^>]*\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi, label: 'external stylesheet/link href' },
    { regex: /@import\s+(?:url\()?["']?(https?:\/\/[^"')\s]+)["']?\)?/gi, label: 'external CSS @import' },
    { regex: /url\(\s*["']?(https?:\/\/[^"')\s]+)["']?\s*\)/gi, label: 'external CSS url()' },
  ];

  const foundUrls = new Set        ();
  for (const { regex } of patterns) {
    let m                        ;
    while ((m = regex.exec(html)) !== null) {
      const url = m[1];
      if (!url) continue;
      if (/^https?:\/\/www\.w3\.org\//i.test(url)) continue;
      foundUrls.add(url);
    }
  }

  count = foundUrls.size;
  if (count > 0) {
    const sample = Array.from(foundUrls).slice(0, 3).join(', ');
    findings.push({
      id: 'L1-CSP-EXT',
      severity: 'P0',
      boardId,
      layer: 0,
      category: 'csp',
      message: `Found ${count} external HTTP(S) resource reference(s) blocked by Antigravity MCP App default-src 'none' CSP: ${sample}`,
      fixHint: 'Inline local assets as data: URIs, remove CDN links, and rely on pre-bundled starters/tokens.',
    });
  }

  // Block eval / new Function / localStorage / srcdoc
  if (/\beval\s*\(|\bnew\s+Function\s*\(/i.test(html)) {
    findings.push({
      id: 'L1-CSP-EVAL',
      severity: 'P0',
      boardId,
      layer: 0,
      category: 'csp',
      message: 'Dynamic code execution (eval / new Function) is forbidden under strict CSP.',
      fixHint: 'Replace dynamic eval with declarative HTML/CSS or static JS handlers.',
    });
  }

  if (/\blocalStorage\b|\bsessionStorage\b/.test(html)) {
    findings.push({
      id: 'L1-NO-STORAGE',
      severity: 'P1',
      boardId,
      layer: 0,
      category: 'mcp-app',
      message: 'Browser localStorage/sessionStorage is non-persistent or unavailable inside isolated Antigravity MCP App frames.',
      fixHint: 'Persist state via .design/tweaks.json or MCP app-only server tools (design_app_apply_ops).',
    });
  }

  if (/<iframe\b[^>]*\bsrcdoc\s*=/i.test(html)) {
    findings.push({
      id: 'L1-NO-SRCDOC',
      severity: 'P0',
      boardId,
      layer: 0,
      category: 'csp',
      message: 'Nested <iframe srcdoc> is disallowed under Antigravity MCP App CSP (use Open Shadow DOM isolation).',
      fixHint: 'Remove nested iframe srcdoc and render artboard content directly inside the Shadow DOM host.',
    });
  }

  return { findings, count };
}

function checkUeIdCoverage(boardId        , html        )                                                {
  const findings                = [];
  const markup = stripScriptAndStyle(html);

  const idRegex = /\bdata-ue-id\s*=\s*["']([^"']+)["']/gi;
  const seen = new Map                ();
  let m                        ;
  while ((m = idRegex.exec(markup)) !== null) {
    const id = m[1];
    if (!id) continue;
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }

  const duplicates = Array.from(seen.entries())
    .filter(([, cnt]) => cnt > 1)
    .map(([id]) => id);
  if (duplicates.length > 0) {
    findings.push({
      id: 'L0-UEID-DUP',
      severity: 'P1',
      boardId,
      ueId: duplicates[0],
      layer: 0,
      category: 'anchoring',
      message: `Duplicate data-ue-id attribute(s) detected: ${duplicates.slice(0, 5).join(', ')}.`,
      fixHint: 'Ensure every data-ue-id is unique within a board so inline comments and surgical patches anchor cleanly.',
    });
  }

  // Interactive + semantic elements should have data-ue-id coverage
  const keyTags = markup.match(/<(?:section|header|main|nav|footer|button|a|form|article)\b[^>]*>/gi) ?? [];
  const taggedKey = keyTags.filter((tag) => /\bdata-ue-id\s*=/.test(tag)).length;
  const coverage = keyTags.length === 0 ? 1 : taggedKey / keyTags.length;

  if (keyTags.length >= 3 && coverage < 0.5) {
    findings.push({
      id: 'L0-UEID-COV',
      severity: 'P2',
      boardId,
      layer: 0,
      category: 'anchoring',
      message: `Low data-ue-id coverage (${Math.round(coverage * 100)}% of key semantic/interactive elements).`,
      fixHint: 'Stamp stable data-ue-id attributes on primary sections, cards, and interactive controls.',
    });
  }

  return { findings, coverage };
}

function computeDtar(
  boardId        ,
  css        ,
  tokenValues                      ,
  isWireframe          ,
)                                                   {
  const findings                = [];
  if (isWireframe) return { findings, dtar: null };

  const trackedProps = new Set([
    'color',
    'background-color',
    'background',
    'border-color',
    'fill',
    'stroke',
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'gap',
    'row-gap',
    'column-gap',
    'border-radius',
    'font-size',
    'font-family',
  ]);

  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const declRegex = /([a-z-]+)\s*:\s*([^;{}]+?)(?:;|(?=\s*\}))/gi;
  let total = 0;
  let bound = 0;
  let m                        ;

  while ((m = declRegex.exec(cleaned)) !== null) {
    const prop = m[1]?.toLowerCase().trim();
    const val = m[2]?.trim();
    if (!prop || !val || !trackedProps.has(prop)) continue;
    if (/^(?:inherit|initial|unset|none|auto|transparent|currentcolor|0|0px|100%)$/i.test(val)) continue;

    total += 1;
    const usesVar = /\bvar\(\s*--[a-zA-Z0-9_-]+/.test(val);
    const matchesKnownToken = tokenValues !== undefined && tokenValues.has(val.toLowerCase());
    // Also count 4px/8px grid spacing/radius literals as compliant when no tokenValues set is supplied
    const onSpacingGrid =
      tokenValues === undefined &&
      (prop.startsWith('padding') || prop.startsWith('margin') || prop.includes('gap') || prop === 'border-radius') &&
      /^(?:\d+(?:\.\d+)?px\s*)+$/.test(val) &&
      val
        .split(/\s+/)
        .every((tok) => {
          const n = parseFloat(tok);
          return !Number.isNaN(n) && (n % 4 === 0 || n === 999 || n === 9999);
        });

    if (usesVar || matchesKnownToken || onSpacingGrid) {
      bound += 1;
    }
  }

  if (total < 4) return { findings, dtar: null };
  const dtar = Math.round((bound / total) * 1000) / 1000;

  if (tokenValues !== undefined && tokenValues.size > 0 && dtar < 0.9) {
    findings.push({
      id: 'L1-TOK-DTAR',
      severity: dtar < 0.65 ? 'P1' : 'P2',
      boardId,
      layer: 0,
      category: 'tokens',
      message: `Design Token Adherence Rate (DTAR) is ${Math.round(dtar * 100)}% (target >= 90% when tokens are indexed).`,
      fixHint: 'Replace hard-coded color, spacing, radius, and type literals with var(--token) from .design/tokens.css.',
    });
  }

  return { findings, dtar };
}

function checkAntiSlop(
  boardId        ,
  platform        ,
  html        ,
  css        ,
  allowEmoji          ,
)                                                 {
  const findings                = [];
  let slopFlags = 0;

  // 1. SLOP-GRADIENT-CARD: >=2 unprompted high-saturation gradients (especially purple/indigo/cyan AI defaults)
  const gradientMatches = css.match(/linear-gradient\([^)]*\)/gi) ?? [];
  const neonPurpleGradients = gradientMatches.filter((g) =>
    /(#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5|ec4899|06b6d4)|purple|violet|fuchsia|indigo)/i.test(g),
  );
  if (gradientMatches.length >= 2 && neonPurpleGradients.length >= 1) {
    slopFlags += 1;
    findings.push({
      id: 'SLOP-GRADIENT-CARD',
      severity: 'P1',
      boardId,
      layer: 0,
      category: 'anti-slop',
      message: `Detected ${gradientMatches.length} linear-gradient backgrounds including generic purple/indigo/neon AI-slop stops.`,
      fixHint: 'Use grounded surface tokens from the active pack/brand instead of decorative purple/neon gradients.',
    });
  }

  // 2. SLOP-LEFT-ACCENT: rounded card with thick left accent border
  if (
    /border-radius\s*:\s*(?:[6-9]|[1-9]\d)px[\s\S]{0,220}border-left(?:-width)?\s*:\s*(?:[3-9]|[1-9]\d)px/i.test(
      css,
    ) ||
    /border-left(?:-width)?\s*:\s*(?:[3-9]|[1-9]\d)px[\s\S]{0,220}border-radius\s*:\s*(?:[6-9]|[1-9]\d)px/i.test(
      css,
    )
  ) {
    slopFlags += 1;
    findings.push({
      id: 'SLOP-LEFT-ACCENT',
      severity: 'P2',
      boardId,
      layer: 0,
      category: 'anti-slop',
      message: 'Rounded container with thick left-border accent bar detected (common AI-slop callout trope).',
      fixHint: 'Use clean typographic hierarchy, inset surfaces, or subtle full perimeter borders instead of left accent bars.',
    });
  }

  // 3. SLOP-EMOJI: raw Unicode emoji in UI chrome when not explicitly opted-in
  if (!allowEmoji) {
    const visibleText = stripScriptAndStyle(html).replace(/<[^>]+>/g, ' ');
    const emojiMatches = visibleText.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu) ?? [];
    if (emojiMatches.length >= 3) {
      slopFlags += 1;
      findings.push({
        id: 'SLOP-EMOJI',
        severity: 'P1',
        boardId,
        layer: 0,
        category: 'anti-slop',
        message: `Found ${emojiMatches.length} raw Unicode emojis in UI content without brand opt-in.`,
        fixHint: 'Replace decorative emojis with crisp inline SVG icons or clean typography.',
      });
    }
  }

  // 4. SLOP-GENERIC-FONT: bare generic stack outside Android M3
  if (platform !== 'android') {
    const genericFontRegex = /font-family\s*:\s*["']?(?:Inter|Roboto|Arial)["']?\s*(?:,\s*sans-serif)?\s*(?:;|(?=\s*\}))/i;
    if (genericFontRegex.test(css) && !/var\(--font/.test(css)) {
      slopFlags += 1;
      findings.push({
        id: 'SLOP-GENERIC-FONT',
        severity: 'P2',
        boardId,
        layer: 0,
        category: 'anti-slop',
        message: 'Bare generic font-family (Inter/Roboto/Arial) declared without design-system font tokens.',
        fixHint: 'Bind typography to var(--font-display) / var(--font-sans) from the active design pack or brand tokens.',
      });
    }
  }

  // 5. SLOP-PILL-OVERLOAD: excessive border-radius: 999px pills
  const pillCssCount = (css.match(/border-radius\s*:\s*(?:999|9999)px/gi) ?? []).length;
  const badgeMarkupCount = (html.match(/class\s*=\s*["'][^"']*\b(?:badge|pill|chip|tag)\b[^"']*["']/gi) ?? []).length;
  if (badgeMarkupCount >= 8 || (pillCssCount >= 5 && badgeMarkupCount >= 5)) {
    slopFlags += 1;
    findings.push({
      id: 'SLOP-PILL-OVERLOAD',
      severity: 'P2',
      boardId,
      layer: 0,
      category: 'anti-slop',
      message: `Excessive pill/badge density (${badgeMarkupCount} badge/pill elements) increases visual clutter.`,
      fixHint: 'Limit pills to high-signal status indicators; convert metadata chips to plain secondary text.',
    });
  }

  // 6. SLOP-LOREM: placeholder filler copy
  const textOnly = stripScriptAndStyle(html).replace(/<[^>]+>/g, ' ');
  if (/\b(?:lorem\s+ipsum|dolor\s+sit\s+amet|john\s+doe|jane\s+doe|insert\s+text\s+here|placeholder\s+text)\b/i.test(textOnly)) {
    slopFlags += 1;
    findings.push({
      id: 'SLOP-LOREM',
      severity: 'P1',
      boardId,
      layer: 0,
      category: 'anti-slop',
      message: 'Filler placeholder copy (Lorem ipsum / John Doe) detected in design output.',
      fixHint: 'Replace dummy copy with realistic, domain-authentic content or explicit structural placeholders.',
    });
  }

  return { findings, slopFlags };
}

function checkDeckCanonicalRules(board            , css        )                {
  const findings                = [];
  if (board.platform !== 'deck') return findings;

  // Canonical deck resolution is 1280x720 (9525 EMU/px); scale 1.5x if 1920x1080
  const scaleFactor = board.w >= 1800 ? 1.5 : 1.0;
  const minCaptionPx = Math.round(14 * scaleFactor);
  const fontRegex = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)px/gi;
  let m                        ;
  const tooSmall           = [];

  while ((m = fontRegex.exec(css)) !== null) {
    const px = Number(m[1]);
    if (!Number.isNaN(px) && px > 0 && px < minCaptionPx) {
      tooSmall.push(px);
    }
  }

  if (tooSmall.length > 0) {
    const lowest = Math.min(...tooSmall);
    findings.push({
      id: 'L1-DECK-TYPE-MIN',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'typography',
      message: `Slide deck text size ${lowest}px falls below canonical ${board.w}x${board.h} caption floor (${minCaptionPx}px; body target >= ${Math.round(18 * scaleFactor)}px).`,
      fixHint: `Raise slide text sizes to >= ${Math.round(18 * scaleFactor)}px for body and >= ${minCaptionPx}px for captions so PPTX export renders at legible physical pt.`,
    });
  }

  return findings;
}

/**
 * Defense-in-depth platform scoping for Design Pack rules so iOS/Android/MiniProgram
 * rules never false-positive on boards of a different platform in mixed workspaces.
 */
export function isPackRuleApplicableToPlatform(rule          , platform        )          {
  const p = platform.toLowerCase();
  const explicitPlatforms = Array.isArray((rule                           )['platforms'])
    ? ((rule                           )['platforms']             )
        .filter((x)              => typeof x === 'string')
        .map((x) => x.toLowerCase())
    : null;
  if (explicitPlatforms && explicitPlatforms.length > 0 && !explicitPlatforms.includes(p)) {
    return false;
  }
  const id = String(rule.id ?? '').toUpperCase();
  if (id.startsWith('IOS-')) return p === 'ios';
  if (id.startsWith('AND-') || id.startsWith('M3-')) return p === 'android';
  if (id.startsWith('MP-')) return p === 'miniprogram';
  return true;
}

function evaluateSinglePackStaticRule(
  boardId        ,
  html        ,
  css        ,
  rule          ,
)                     {
  if ((rule                           )['disabled'] === true) return null;
  const check = rule.check;
  if (!check || typeof check !== 'object') return null;

  const checkType = check['type'];
  if (typeof checkType !== 'string' || !checkType.startsWith('static-')) return null;

  const severity = rule.severity === 'P0' || rule.severity === 'P1' || rule.severity === 'P2' ? rule.severity : 'P1';
  const makeFinding = (extra         )              => ({
    id: rule.id,
    severity,
    boardId,
    layer: 0,
    category: rule.category,
    message: extra ? `${rule.message} (${extra})` : rule.message,
    fixHint: rule.fixHint,
  });

  if (checkType === 'static-css-forbid-regex') {
    const pattern = check['pattern'];
    if (typeof pattern !== 'string') return null;
    const flags = typeof check['flags'] === 'string' ? check['flags'] : 'i';
    const unlessPattern = check['unlessPattern'];
    try {
      const re = new RegExp(pattern, flags);
      if (re.test(css)) {
        if (typeof unlessPattern === 'string' && new RegExp(unlessPattern, flags).test(css)) {
          return null;
        }
        return makeFinding();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (checkType === 'static-css-require-regex') {
    const pattern = check['pattern'];
    if (typeof pattern !== 'string') return null;
    const flags = typeof check['flags'] === 'string' ? check['flags'] : 'i';
    const whenPattern = check['whenPattern'];
    try {
      if (typeof whenPattern === 'string' && !new RegExp(whenPattern, flags).test(css)) {
        return null;
      }
      if (!new RegExp(pattern, flags).test(css)) {
        return makeFinding();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (checkType === 'static-html-forbid-regex') {
    const pattern = check['pattern'];
    if (typeof pattern !== 'string') return null;
    const flags = typeof check['flags'] === 'string' ? check['flags'] : 'i';
    try {
      if (new RegExp(pattern, flags).test(html)) {
        return makeFinding();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (checkType === 'static-html-require-regex') {
    const pattern = check['pattern'];
    if (typeof pattern !== 'string') return null;
    const flags = typeof check['flags'] === 'string' ? check['flags'] : 'i';
    const whenPattern = check['whenPattern'];
    try {
      if (typeof whenPattern === 'string' && !new RegExp(whenPattern, flags).test(html)) {
        return null;
      }
      if (!new RegExp(pattern, flags).test(html)) {
        return makeFinding();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (checkType === 'static-token-floor') {
    const property = check['property'];
    const minPx = check['minPx'];
    if (typeof property !== 'string' || typeof minPx !== 'number') return null;
    const exemptRegex = typeof check['exemptRegex'] === 'string' ? new RegExp(check['exemptRegex'], 'i') : null;
    const escapedProp = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const propRegex = new RegExp(`${escapedProp}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)px`, 'gi');
    let m                        ;
    while ((m = propRegex.exec(css)) !== null) {
      const val = Number(m[1]);
      if (Number.isNaN(val) || val <= 0 || val >= minPx) continue;
      if (exemptRegex) {
        const contextSlice = css.slice(Math.max(0, m.index - 80), m.index + m[0].length);
        if (exemptRegex.test(contextSlice)) continue;
      }
      return makeFinding(`found ${property}: ${val}px < ${minPx}px`);
    }
    return null;
  }

  return null;
}

/**
 * Fallback static checks for critical platform invariants when Chromium is absent
 * (nested backdrop-filter, raw 100vh, MiniProgram capsule overlap hint, concentric radius).
 */
function checkStaticPlatformHeuristics(
  board            ,
  html        ,
  css        ,
  existingIds                     ,
)                {
  const findings                = [];

  // Raw 100vh on web/mobile without 100dvh/100svh fallback
  if (
    (board.platform === 'web' || board.platform === 'ios' || board.platform === 'android') &&
    !existingIds.has('WEB-VH-01') &&
    /\b100vh\b/i.test(css) &&
    !/\b100(?:d|s)vh\b/i.test(css)
  ) {
    findings.push({
      id: 'L0-NO-RAW-100VH',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'layout',
      message: 'Raw 100vh detected without 100dvh/100svh fallback (causes mobile browser chrome clipping).',
      fixHint: 'Use 100dvh or 100cqh inside artboard container queries instead of raw 100vh.',
    });
  }

  // Static nested backdrop-filter heuristic (two nested elements both declaring backdrop-filter inline or glass-on-glass classes)
  if (
    board.platform === 'ios' &&
    /<[^>]+backdrop-filter[^>]*>[\s\S]{0,600}<[^>]+backdrop-filter/i.test(html)
  ) {
    findings.push({
      id: 'L0-GLASS-NESTED',
      severity: 'P0',
      boardId: board.id,
      layer: 0,
      category: 'materials',
      message: 'Potential nested backdrop-filter (glass-on-glass) detected in iOS Liquid Glass markup.',
      fixHint: 'Keep Liquid Glass strictly single-plane on floating navigation controls; use opaque surfaces or pure gradient fade behind glass.',
    });
  }

  return findings;
}

function checkUeSpecCompliance(
  board            ,
  css        ,
  ueSpec                    ,
)                {
  const findings                = [];
  if (!ueSpec) return findings;
  // Skip the visual spec sheet itself
  if (board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html')) {
    return findings;
  }

  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const declRegex = /([a-zA-Z0-9_-]+)\s*:\s*([^;{}]+?)(?:;|(?=\s*\}))/g;

  // 1. SPEC-TYPE-SCALE: font-size literal px not in ue-spec typography.scale[].sizePx (±0.5px)
  const allowedFontSizes = (ueSpec.typography?.scale ?? [])
    .map((s) => s.sizePx)
    .filter((n)              => typeof n === 'number' && Number.isFinite(n));

  // 2. SPEC-SPACING-GRID: padding/margin/gap literal px not divisible by baseUnitPx and not in scalePx
  const baseUnitPx =
    typeof ueSpec.spacing?.baseUnitPx === 'number' && ueSpec.spacing.baseUnitPx > 0
      ? ueSpec.spacing.baseUnitPx
      : 4;
  const allowedSpacingSet = new Set(
    (ueSpec.spacing?.scalePx ?? []).filter((n)              => typeof n === 'number' && Number.isFinite(n)),
  );
  const spacingProps = new Set([
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'padding-inline',
    'padding-block',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'margin-inline',
    'margin-block',
    'gap',
    'row-gap',
    'column-gap',
  ]);

  // 4. SPEC-MOTION-TOKEN: durationsMs & easings
  const allowedDurationsMs = Object.values(ueSpec.motion?.durationsMs ?? {}).filter(
    (n)              => typeof n === 'number' && Number.isFinite(n),
  );
  const normalizeEasing = (s        )         => s.replace(/\s+/g, '').toLowerCase();
  const allowedEasings = new Set(
    Object.values(ueSpec.motion?.easings ?? {})
      .filter((s)              => typeof s === 'string')
      .map(normalizeEasing),
  );
  const motionProps = new Set([
    'transition',
    'transition-duration',
    'transition-timing-function',
    'animation',
    'animation-duration',
    'animation-timing-function',
  ]);

  const badTypeSizes           = [];
  const badSpacings           = [];
  const rawHexColors           = [];
  const badMotions           = [];

  let m                        ;
  while ((m = declRegex.exec(cleaned)) !== null) {
    const prop = m[1]?.toLowerCase().trim();
    const val = m[2]?.trim();
    if (!prop || !val) continue;
    // Ignore CSS custom property declarations themselves (--my-token: ...)
    if (prop.startsWith('--')) continue;

    // 1. Type scale check
    if (prop === 'font-size' && allowedFontSizes.length > 0 && !/\bvar\(\s*--text-/.test(val)) {
      const pxMatch = /^([0-9]+(?:\.[0-9]+)?)px$/i.exec(val);
      if (pxMatch && pxMatch[1] !== undefined) {
        const px = Number(pxMatch[1]);
        const matchesScale = allowedFontSizes.some((allowed) => Math.abs(allowed - px) <= 0.5);
        if (!matchesScale) badTypeSizes.push(px);
      }
    }

    // 2. Spacing grid check
    if (spacingProps.has(prop) && !/\bvar\(\s*--space-/.test(val)) {
      const pxRegex = /(-?[0-9]+(?:\.[0-9]+)?)px\b/gi;
      let pm                        ;
      while ((pm = pxRegex.exec(val)) !== null) {
        const px = Math.abs(Number(pm[1]));
        if (px === 0) continue;
        const onGrid = Math.abs(px % baseUnitPx) < 0.01 || Math.abs(baseUnitPx - (px % baseUnitPx)) < 0.01;
        if (!onGrid && !allowedSpacingSet.has(px)) {
          badSpacings.push(px);
        }
      }
    }

    // 3. Color token check (strip var(...) fallback args so var(--color-x, #fff) is allowed)
    const valWithoutVarCalls = val.replace(/\bvar\([^)]*\)/g, '');
    const hexRegex = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
    let hm                        ;
    while ((hm = hexRegex.exec(valWithoutVarCalls)) !== null) {
      rawHexColors.push(hm[0]);
    }

    // 4. Motion token check
    if (motionProps.has(prop)) {
      if (!/\bvar\(\s*--dur-/.test(val) && allowedDurationsMs.length > 0) {
        const durRegex = /\b([0-9]+(?:\.[0-9]+)?)(m?s)\b/gi;
        let dm                        ;
        while ((dm = durRegex.exec(val)) !== null) {
          const num = Number(dm[1]);
          const unit = dm[2]?.toLowerCase();
          const ms = unit === 's' ? num * 1000 : num;
          if (ms === 0) continue;
          const matchesSpec = allowedDurationsMs.some((d) => Math.abs(d - ms) <= 5);
          if (!matchesSpec) badMotions.push(`${dm[1]}${unit}`);
        }
      }
      if (!/\bvar\(\s*--ease-/.test(val)) {
        const bezRegex = /cubic-bezier\([^)]+\)/gi;
        let bm                        ;
        while ((bm = bezRegex.exec(val)) !== null) {
          if (!allowedEasings.has(normalizeEasing(bm[0]))) {
            badMotions.push(bm[0]);
          }
        }
      }
    }
  }

  if (badTypeSizes.length > 0) {
    const uniq = Array.from(new Set(badTypeSizes)).slice(0, 5);
    findings.push({
      id: 'SPEC-TYPE-SCALE',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'ue-spec',
      message: `Off-scale font-size literal(s) [${uniq.map((n) => `${n}px`).join(', ')}] not in .design/ue-spec.json typography.scale.`,
      fixHint: 'Bind typography to var(--text-*) or use exact sizePx steps declared in .design/ue-spec.json.',
    });
  }

  if (badSpacings.length > 0) {
    const uniq = Array.from(new Set(badSpacings)).slice(0, 5);
    findings.push({
      id: 'SPEC-SPACING-GRID',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'ue-spec',
      message: `Off-grid spacing literal(s) [${uniq.map((n) => `${n}px`).join(', ')}] violate ue-spec ${baseUnitPx}px grid / scalePx.`,
      fixHint: `Use var(--space-*) tokens or multiples of ${baseUnitPx}px defined in .design/ue-spec.json.`,
    });
  }

  if (rawHexColors.length > 0) {
    const uniq = Array.from(new Set(rawHexColors)).slice(0, 5);
    findings.push({
      id: 'SPEC-COLOR-TOKEN',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'ue-spec',
      message: `Hard-coded hex color(s) [${uniq.join(', ')}] found while .design/ue-spec.json is active.`,
      fixHint: 'Replace raw hex literals with semantic var(--color-*) tokens from .design/tokens.css.',
    });
  }

  if (badMotions.length > 0) {
    const uniq = Array.from(new Set(badMotions)).slice(0, 5);
    findings.push({
      id: 'SPEC-MOTION-TOKEN',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'ue-spec',
      message: `Off-spec motion literal(s) [${uniq.join(', ')}] do not match .design/ue-spec.json durationsMs/easings.`,
      fixHint: 'Bind transitions and animations to var(--dur-*) and var(--ease-*) tokens from .design/tokens.css.',
    });
  }

  return findings;
}

const CJK_FONT_RE =
  /\b(?:pingfang|microsoft\s+yahei|yahei|hiragino\s+sans|noto\s+(?:sans|serif)\s+cjk|songti|stsong|simsun|simhei|source\s+han|heiti|stheiti|wenquanyi|fangsong|kaiti)\b/i;

const LATIN_FONT_RE =
  /\b(?:-apple-system|blinkmacsystemfont|sf\s+pro|sf\s+mono|segoe\s+ui|helvetica|arial|inter|roboto|georgia|new\s+york|iowan|times|menlo|consolas|ui-sans-serif|ui-serif|ui-monospace|system-ui|jetbrains|ibm\s+plex|dm\s+sans|plus\s+jakarta|playfair|newsreader|geist)\b/i;

const STATIC_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

                        
                            
                        
 

function parseSimpleCssRuleBlocks(css        )                 {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks                 = [];
  const blockRe = /([^{}@][^{}]*?)\{([^{}]*)\}/g;
  let m                        ;
  while ((m = blockRe.exec(cleaned)) !== null) {
    const selector = (m[1] ?? '').trim();
    const body = (m[2] ?? '').trim();
    if (!selector || !body) continue;
    blocks.push({ selector, body });
  }
  return blocks;
}

function cssBlockIsBorderedCard(body        )          {
  const hasVisibleBorder =
    /(?:^|[;\s])border(?:-(?:top|bottom|left|right))?\s*:\s*(?!none\b|0\b|0px\b)[^;{}]*(?:[1-9]\d*(?:\.\d+)?px|solid|dashed)/i.test(
      body,
    );
  const hasRadius =
    /border-radius\s*:\s*(?:(?:[6-9]|[1-9]\d)px|var\(\s*--radius-)/i.test(body);
  const hasBg =
    /background(?:-color)?\s*:\s*(?!transparent\b|none\b)[^;{}]+/i.test(body);
  return hasVisibleBorder && hasRadius && hasBg;
}

const STATIC_SHELL_TOKEN_RE =
  /(?:^|[-_\s])(?:root|shell|stage|phone|device|frame|split|diff|viewport|mockup|bezel|window)(?:$|[-_\s])/i;

function cssBlockIsViewportWidthShell(body        , boardW        )          {
  if (/(?:^|[;\s])width\s*:\s*(?:9[0-9]|100)%/i.test(body)) return true;
  if (/(?:^|[;\s])width\s*:\s*(?:9[0-9]|100)(?:vw|cqw)\b/i.test(body)) return true;
  const pxMatch = /(?:^|[;\s])width\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(body);
  if (pxMatch?.[1] && boardW > 0 && Number(pxMatch[1]) >= boardW * 0.9) return true;
  return false;
}

function detectStaticNestedBorderedCards(
  html        ,
  cssBlocks                         ,
  maxDepth        ,
  boardW = 1280,
)                                                   {
  const borderedCardClasses = new Set        ();
  const viewportShellClasses = new Set        ();
  for (const blk of cssBlocks) {
    const isCardBlock = cssBlockIsBorderedCard(blk.body);
    const isWideShell = cssBlockIsViewportWidthShell(blk.body, boardW);
    for (const sel of blk.selector.split(',')) {
      const clsMatches = sel.match(/\.([a-zA-Z0-9_-]+)/g);
      if (clsMatches) {
        for (const cls of clsMatches) {
          const name = cls.slice(1);
          if (isCardBlock) borderedCardClasses.add(name);
          if (isWideShell) viewportShellClasses.add(name);
        }
      }
    }
  }

  const markup = stripScriptAndStyle(html);
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  const containerTags = new Set(['div', 'section', 'article', 'aside', 'li', 'form', 'figure']);
  const stack                                                            = [];
  let cardDepth = 0;
  let m                        ;

  while ((m = tagRe.exec(markup)) !== null) {
    const isClose = m[1] === '/';
    const tag = (m[2] ?? '').toLowerCase();
    const attrs = m[3] ?? '';
    const isSelfClosing = attrs.trimEnd().endsWith('/') || STATIC_VOID_TAGS.has(tag);

    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const popped = stack.pop();
        if (popped?.isCard) cardDepth = Math.max(0, cardDepth - 1);
        if (popped?.tag === tag) break;
      }
      continue;
    }

    const parentIgnored = stack.some((s) => s.ignored);
    const selfIgnored =
      /\bdata-ue-chrome\s*=\s*["']true["']/i.test(attrs) ||
      /\bdata-eval-ignore\s*=\s*["'][^"']*(?:all|nest)[^"']*["']/i.test(attrs) ||
      /\baria-hidden\s*=\s*["']true["']/i.test(attrs);
    const ignored = parentIgnored || selfIgnored;

    let isCard = false;
    if (!ignored && containerTags.has(tag)) {
      const classAttr = /\bclass\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const idAttr = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const roleAttr = /\bdata-role\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const classes = classAttr.split(/\s+/).filter(Boolean);
      const inlineStyle = /\bstyle\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const isShell =
        STATIC_SHELL_TOKEN_RE.test(`${classAttr} ${idAttr} ${roleAttr}`) ||
        classes.some((c) => viewportShellClasses.has(c)) ||
        (inlineStyle !== '' && cssBlockIsViewportWidthShell(inlineStyle, boardW));
      if (!isShell) {
        isCard =
          classes.some((c) => borderedCardClasses.has(c)) ||
          (inlineStyle !== '' && cssBlockIsBorderedCard(inlineStyle));
      }
    }

    if (isCard) {
      cardDepth += 1;
      if (cardDepth > maxDepth) {
        const ueId = /\bdata-ue-id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
        return { found: true, ueId, depth: cardDepth };
      }
    }

    if (!isSelfClosing) {
      stack.push({ tag, isCard, ignored });
    } else if (isCard) {
      cardDepth = Math.max(0, cardDepth - 1);
    }
  }

  return { found: false, depth: 0 };
}

function checkLayoutAndTypographyStatic(
  board            ,
  html        ,
  css        ,
  ueSpec                    ,
)                {
  const findings                = [];
  const isSpecSheet = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');
  const guard = ueSpec?.layoutAndTypographyGuardrails;
  const maxDistinctFontSizes = guard?.maxDistinctFontSizes ?? 6;
  const maxFontFamilies = guard?.maxFontFamilies ?? 3;
  const maxNestedBorderedCards = guard?.maxNestedBorderedCards ?? 1;
  const forbidDense = guard?.forbidGridAutoFlowDense ?? true;
  const latinFirst = guard?.cjkMixedRules?.latinFirstFontStack ?? true;
  const minCjkLineHeight = Math.min(guard?.cjkMixedRules?.minBodyLineHeight ?? 1.55, 1.55);
  const maxSmallWeight = guard?.cjkMixedRules?.maxSmallTextWeightPx14 ?? 600;

  const cleanedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const cssBlocks = parseSimpleCssRuleBlocks(cleanedCss);

  // 1. HIER-DENSE-01: forbid grid-auto-flow: dense (breaks WCAG 1.3.2 / 2.4.3 Tab & reading order)
  if (forbidDense && /grid-auto-flow\s*:\s*[^;{}]*\bdense\b/i.test(cleanedCss)) {
    findings.push({
      id: 'HIER-DENSE-01',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'layout',
      message: 'grid-auto-flow: dense is forbidden because visual backfilling breaks DOM Tab and screen-reader order (WCAG 1.3.2 / 2.4.3).',
      fixHint: 'Use explicit 12-column grid spans (e.g. grid-column: span 7 / span 5) aligned 1:1 with DOM order.',
    });
  }

  // 2. HIER-NEST-01: nested bordered cards (card-in-card border soup; skip spec sheet demo)
  if (!isSpecSheet) {
    const nest = detectStaticNestedBorderedCards(html, cssBlocks, maxNestedBorderedCards, board.w);
    if (nest.found) {
      findings.push({
        id: 'HIER-NEST-01',
        severity: 'P0',
        boardId: board.id,
        ...(nest.ueId ? { ueId: nest.ueId } : {}),
        layer: 0,
        category: 'hierarchy',
        message: `Nested bordered card depth ${nest.depth} exceeds ceiling <= ${maxNestedBorderedCards} (card-in-card border soup).`,
        fixHint: 'Use 1 inset grouped container with borderless inner rows separated by 0.5-1px hairlines or tinted fills.',
      });
    }
  }

  // 3. TYPE-CJK-01: Latin fonts MUST precede CJK fonts in font-family / --font-* stacks
  if (latinFirst) {
    const fontDeclRe = /(?:font-family|--font-[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+?)(?:;|(?=\s*\}))/gi;
    let fm                        ;
    while ((fm = fontDeclRe.exec(cleanedCss)) !== null) {
      const stackRaw = (fm[1] ?? '').trim();
      if (!stackRaw || stackRaw.startsWith('var(')) continue;
      const parts = stackRaw.split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''));
      const firstCjkIdx = parts.findIndex((p) => CJK_FONT_RE.test(p));
      if (firstCjkIdx === -1) continue;
      const firstLatinIdx = parts.findIndex((p) => LATIN_FONT_RE.test(p));
      if (firstLatinIdx === -1 || firstCjkIdx < firstLatinIdx) {
        findings.push({
          id: 'TYPE-CJK-01',
          severity: 'P1',
          boardId: board.id,
          layer: 0,
          category: 'typography',
          message: `CJK font '${parts[firstCjkIdx]}' appears before Latin sans/serif fonts in font stack (causes clunky wide ASCII/numerals).`,
          fixHint: 'List Latin fonts (-apple-system, "SF Pro Text", "Segoe UI", Georgia) BEFORE CJK fonts ("PingFang SC", "Microsoft YaHei").',
        });
        break;
      }
    }
  }

  // 4. TYPE-CJK-02: CJK/mixed typography anti-patterns (break-all, cramped line-height, bold <=14px)
  const visibleText = stripScriptAndStyle(html).replace(/<[^>]+>/g, ' ');
  const cjkCharCount = (visibleText.match(/[\u4E00-\u9FFF]/g) ?? []).length;
  const hasCjkContext = cjkCharCount > 0 || /:lang\(\s*zh|class\s*=\s*["'][^"']*cjk/i.test(html) || /:lang\(\s*zh|\.cjk-/i.test(cleanedCss);

  if (hasCjkContext) {
    const cjkReasons           = [];
    if (/word-break\s*:\s*break-all\b/i.test(cleanedCss)) {
      cjkReasons.push('word-break: break-all chops embedded English words');
    }
    for (const blk of cssBlocks) {
      const selLower = blk.selector.toLowerCase();
      const isHeadingOrMicro = /\b(?:h[1-6]|kpi|metric|badge|pill|btn|button|title|hero|heading|eyebrow|num)\b/.test(selLower);
      const isCjkProseRule =
        /:lang\(\s*zh\b|\bcjk-prose\b/.test(selLower) ||
        (cjkCharCount >= 12 && /\b(?:body|p|prose|article|content|desc|copy)\b/.test(selLower));

      if (isCjkProseRule && !isHeadingOrMicro) {
        const lhMatch = /line-height\s*:\s*([0-9]+(?:\.[0-9]+)?)(?:;|(?=\s*\}))/i.exec(blk.body);
        if (lhMatch && lhMatch[1] !== undefined) {
          const lh = Number(lhMatch[1]);
          if (lh > 0 && lh < minCjkLineHeight) {
            cjkReasons.push(`cramped CJK prose line-height ${lh} < ${minCjkLineHeight}`);
          }
        }
      }

      // Small-text (<= 14px) font-weight >= 700 (above maxSmallWeight)
      const fsMatch = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(blk.body);
      const fwMatch = /font-weight\s*:\s*(bold|[0-9]{3})\b/i.exec(blk.body);
      if (fsMatch?.[1] && fwMatch?.[1]) {
        const fsPx = Number(fsMatch[1]);
        const fw = fwMatch[1].toLowerCase() === 'bold' ? 700 : Number(fwMatch[1]);
        if (fsPx <= 14 && fw > maxSmallWeight) {
          cjkReasons.push(`small CJK/mixed text ${fsPx}px uses heavy weight ${fw} (> ${maxSmallWeight})`);
        }
      }
    }

    if (cjkReasons.length > 0) {
      findings.push({
        id: 'TYPE-CJK-02',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: 'typography',
        message: `CJK/mixed typography violation: ${Array.from(new Set(cjkReasons)).slice(0, 3).join('; ')}.`,
        fixHint: 'Use word-break: normal + overflow-wrap: anywhere, CJK prose line-height 1.65-1.75, and cap <=14px CJK weight at 500-600.',
      });
    }
  }

  // 5. HIER-SCALE-01: distinct font-size tiers <= maxDistinctFontSizes & font families <= maxFontFamilies
  if (!isSpecSheet) {
    const distinctSizes = new Set        ();
    const distinctFamilies = new Set        ();
    for (const blk of cssBlocks) {
      if (/:root\b|:host\b/.test(blk.selector)) continue;
      const fsRe = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)(px|rem)\b/gi;
      let sm                        ;
      while ((sm = fsRe.exec(blk.body)) !== null) {
        const raw = Number(sm[1]);
        const px = sm[2]?.toLowerCase() === 'rem' ? Math.round(raw * 16) : Math.round(raw);
        if (px > 0) distinctSizes.add(px);
      }

      const ffRe = /font-family\s*:\s*([^;{}]+?)(?:;|(?=\s*\}))/gi;
      let fm                        ;
      while ((fm = ffRe.exec(blk.body)) !== null) {
        const val = (fm[1] ?? '').trim();
        if (!val || /^(?:inherit|initial|unset)$/i.test(val)) continue;
        const primary = val.split(',')[0]?.trim().replace(/^["']|["']$/g, '').toLowerCase() ?? '';
        if (primary) distinctFamilies.add(primary);
      }
    }

    const scaleViolations           = [];
    if (distinctSizes.size > maxDistinctFontSizes) {
      scaleViolations.push(`${distinctSizes.size} distinct font-size values (max ${maxDistinctFontSizes})`);
    }
    if (distinctFamilies.size > maxFontFamilies) {
      scaleViolations.push(`${distinctFamilies.size} distinct font families (max ${maxFontFamilies})`);
    }
    if (scaleViolations.length > 0) {
      findings.push({
        id: 'HIER-SCALE-01',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: 'hierarchy',
        message: `Typography sprawl: ${scaleViolations.join(' and ')}.`,
        fixHint: 'Consolidate typography onto a single modular type scale (<= 6 sizes) and <= 2-3 font families.',
      });
    }
  }

  // 6. TYPE-CLAMP-01: -webkit-line-clamp with rigid height: or cramped px line-height (< 1.2 * fontSize)
  for (const blk of cssBlocks) {
    if (!/(?:-webkit-)?line-clamp\s*:/i.test(blk.body)) continue;
    const hasRigidHeight = /(?:^|[;\s])height\s*:\s*[0-9]+(?:\.[0-9]+)?(?:px|rem|em)\b/i.test(blk.body);
    if (hasRigidHeight) {
      findings.push({
        id: 'TYPE-CLAMP-01',
        severity: 'P0',
        boardId: board.id,
        layer: 0,
        category: 'typography',
        message: '-webkit-line-clamp combined with rigid height: clips lines and descenders under 1.35x Dynamic Type.',
        fixHint: 'Remove rigid height: on clamped text; use unitless line-height >= 1.35 and padding-bottom: 0.08em.',
      });
      break;
    }
    const fsM = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(blk.body);
    const lhPxM = /line-height\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(blk.body);
    const lhUnitlessM = /line-height\s*:\s*([0-9]+(?:\.[0-9]+)?)(?:;|(?=\s*\}))/i.exec(blk.body);
    if (
      (fsM?.[1] && lhPxM?.[1] && Number(lhPxM[1]) < Number(fsM[1]) * 1.2) ||
      (lhUnitlessM?.[1] && Number(lhUnitlessM[1]) < 1.2)
    ) {
      findings.push({
        id: 'TYPE-CLAMP-01',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: 'typography',
        message: 'Clamped text declares line-height < 1.2x font-size, clipping descenders (g/p/y) and CJK bottom strokes.',
        fixHint: 'Use unitless line-height: 1.4-1.5 and padding-bottom: 0.08em on .clamp-2 blocks.',
      });
      break;
    }
  }

  return findings;
}

function isTranslucentCssBg(body        )          {
  if (/background(?:-color)?\s*:\s*transparent\b/i.test(body)) return true;
  const rgbaRe = /background(?:-color)?\s*:[^;{}]*rgba\(\s*[0-9.]+\s*[,\s]\s*[0-9.]+\s*[,\s]\s*[0-9.]+\s*[,/]\s*([0-9.]+%?)\s*\)/gi;
  let m                        ;
  while ((m = rgbaRe.exec(body)) !== null) {
    const raw = m[1] ?? '1';
    const alpha = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
    if (!Number.isNaN(alpha) && alpha < 0.99) return true;
  }
  const hslaRe = /background(?:-color)?\s*:[^;{}]*hsla\([^,)]+,[^,)]+,[^,)]+[,/]\s*([0-9.]+%?)\s*\)/gi;
  while ((m = hslaRe.exec(body)) !== null) {
    const raw = m[1] ?? '1';
    const alpha = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
    if (!Number.isNaN(alpha) && alpha < 0.99) return true;
  }
  return false;
}

function hasExplicitSolidBg(body        )          {
  const bgMatch = /background(?:-color)?\s*:\s*([^;{}]+?)(?:;|(?=\s*\}|$))/i.exec(body);
  if (!bgMatch?.[1]) return false;
  const val = bgMatch[1].trim().toLowerCase();
  if (!val || val === 'none' || val === 'transparent' || val === 'inherit' || val === 'initial') return false;
  if (/^rgba\(\s*0\s*[,\s]\s*0\s*[,\s]\s*0\s*[,/]\s*0\s*\)$/.test(val)) return false;
  return true;
}

function hasVerticalCellBorderCss(body        )          {
  if (/border-(?:left|right)(?:-width)?\s*:\s*(?!none\b|0\b|0px\b)[^;{}]*(?:[1-9]\d*(?:\.\d+)?px|solid|dashed)/i.test(body)) {
    return true;
  }
  if (/(?:^|[;\s])border\s*:\s*(?!none\b|0\b|0px\b)[^;{}]*(?:[1-9]\d*(?:\.\d+)?px|solid|dashed)/i.test(body)) {
    return true;
  }
  return false;
}

function checkTableStaticGuardrails(
  board            ,
  html        ,
  css        ,
  ueSpec                    ,
)                {
  const findings                = [];
  if (board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html')) {
    return findings;
  }

  const markup = stripScriptAndStyle(html);
  const tableRe = /<table\b([^>]*)>([\s\S]*?)<\/table>/gi;
  const tables         
                  
                  
                                                                     
                  
                       
     = [];

  let tm                        ;
  while ((tm = tableRe.exec(markup)) !== null) {
    const attrs = tm[1] ?? '';
    const inner = tm[2] ?? '';
    const rawVariant = /\bdata-table-variant\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase().trim();
    const classAttr = /\bclass\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
    let variant                                                          = 'saas-operational';
    if (rawVariant === 'editorial-open' || /\bag-table-open\b/.test(classAttr)) {
      variant = 'editorial-open';
    } else if (rawVariant === 'editable-grid' || /\bag-table-grid\b/.test(classAttr)) {
      variant = 'editable-grid';
    }
    const ueId = /\bdata-ue-id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    tables.push({ attrs, inner, variant, ueId, startIndex: tm.index });
  }

  if (tables.length === 0) return findings;

  const tg = ueSpec?.tableGuardrails;
  const openRules = tg?.editorialOpenTableRules;
  const requireSeparate = tg?.requireSeparateBorderCollapse ?? true;
  const requireOpaqueSticky = tg?.requireOpaqueStickySurfaces ?? true;
  const requireTabular = tg?.requireTabularNums ?? true;
  const forbidZebraCage = tg?.forbidVerticalCageWithZebra ?? true;

  const cleanedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const cssBlocks = parseSimpleCssRuleBlocks(cleanedCss);

  const hasOperationalTable = tables.some((t) => t.variant !== 'editorial-open');
  const hasNonGridOperationalTable = tables.some((t) => t.variant === 'saas-operational');
  const openTables = tables.filter((t) => t.variant === 'editorial-open');

  // 1. TABLE-STICKY-01 (P0): sticky th/td requires border-collapse: separate & opaque background
  if (hasOperationalTable) {
    const stickyCellBlocks = cssBlocks.filter(
      (b) =>
        /position\s*:\s*sticky\b/i.test(b.body) &&
        /\b(?:th|td|thead|tfoot)\b|is-sticky/i.test(b.selector),
    );
    const hasInlineStickyCell = /<(?:th|td|thead)\b[^>]*style\s*=\s*["'][^"']*position\s*:\s*sticky/i.test(markup);

    if (stickyCellBlocks.length > 0 || hasInlineStickyCell) {
      const reasons           = [];
      if (requireSeparate && /border-collapse\s*:\s*collapse\b/i.test(cleanedCss)) {
        reasons.push('border-collapse: collapse breaks sticky header/column borders');
      }
      if (requireOpaqueSticky) {
        const hasTranslucentStickyBlock = stickyCellBlocks.some((b) => isTranslucentCssBg(b.body));
        const hasTranslucentInlineSticky =
          /<(?:th|td|thead)\b[^>]*style\s*=\s*["'][^"']*position\s*:\s*sticky[^"']*background(?:-color)?\s*:\s*(?:transparent|rgba\([^)]*,\s*0?\.[0-9]+\s*\))/i.test(
            markup,
          );
        if (hasTranslucentStickyBlock || hasTranslucentInlineSticky) {
          reasons.push('sticky th/td uses translucent or transparent background (scrolling rows bleed through)');
        }
      }
      if (reasons.length > 0) {
        const opTable = tables.find((t) => t.variant !== 'editorial-open');
        findings.push({
          id: 'TABLE-STICKY-01',
          severity: 'P0',
          boardId: board.id,
          ...(opTable?.ueId ? { ueId: opTable.ueId } : {}),
          layer: 0,
          category: 'table',
          message: `Sticky table defect: ${reasons.join('; ')}.`,
          fixHint: 'Set border-collapse: separate; border-spacing: 0; and use 100% opaque backgrounds (or color-mix) on sticky cells.',
        });
      }
    }
  }

  // 2. TABLE-TABULAR-01 (P1): operational tables with numeric/currency cells require tabular-nums / tnum
  if (hasOperationalTable && requireTabular) {
    const numericCellRe = /(?:[$€£¥]\s*[0-9]|[0-9][\d,.]*%|[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+\.[0-9]+)/;
    let numericTable                                     ;
    for (const tbl of tables) {
      if (tbl.variant === 'editorial-open') continue;
      const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
      let dm                        ;
      while ((dm = tdRe.exec(tbl.inner)) !== null) {
        const text = (dm[1] ?? '').replace(/<[^>]+>/g, ' ').trim();
        if (numericCellRe.test(text)) {
          numericTable = tbl;
          break;
        }
      }
      if (numericTable) break;
    }

    if (numericTable) {
      const hasTabularInCss =
        /tabular-nums/i.test(cleanedCss) ||
        /font-feature-settings\s*:[^;{}]*["']tnum["']/i.test(cleanedCss);
      const hasTabularClass = /\b(?:tabular-nums|ag-table-saas|drb-kpi|ag-tabular)\b/.test(markup);
      if (!hasTabularInCss && !hasTabularClass) {
        findings.push({
          id: 'TABLE-TABULAR-01',
          severity: 'P1',
          boardId: board.id,
          ...(numericTable.ueId ? { ueId: numericTable.ueId } : {}),
          layer: 0,
          category: 'table',
          message: 'Operational table contains numeric/currency cells without font-variant-numeric: tabular-nums (or "tnum").',
          fixHint: 'Apply font-variant-numeric: tabular-nums lining-nums and text-align: right on numeric table columns.',
        });
      }
    }
  }

  // 3. TABLE-ZEBRA-01 (P2): forbid combining zebra striping + vertical cell borders on non-grid tables
  if (hasNonGridOperationalTable && forbidZebraCage) {
    const hasZebra = cssBlocks.some(
      (b) =>
        /tr\s*:nth-child\(\s*(?:even|odd|2n(?:\+1)?)\s*\)/i.test(b.selector) &&
        hasExplicitSolidBg(b.body),
    );
    const hasVerticalCellBorders = cssBlocks.some(
      (b) =>
        /\b(?:td|th)\b/i.test(b.selector) &&
        !/is-sticky/i.test(b.selector) &&
        hasVerticalCellBorderCss(b.body),
    );
    if (hasZebra && hasVerticalCellBorders) {
      const tbl = tables.find((t) => t.variant === 'saas-operational');
      findings.push({
        id: 'TABLE-ZEBRA-01',
        severity: 'P2',
        boardId: board.id,
        ...(tbl?.ueId ? { ueId: tbl.ueId } : {}),
        layer: 0,
        category: 'table',
        message: 'Non-spreadsheet table combines zebra striping with vertical cell borders (high visual grid-cage noise).',
        fixHint: 'Remove zebra striping and vertical borders; rely on 1px horizontal hairlines and subtle hover tint.',
      });
    }
  }

  // 4. TABLE-OPEN-01 (P1): Claude-style editorial-open borderless table craft checks
  if (openTables.length > 0) {
    const forbidHeaderBg = openRules?.forbidHeaderBg ?? true;
    const forbidVertical = openRules?.forbidVerticalBorders ?? true;
    const borderedCardClasses = new Set        ();
    for (const blk of cssBlocks) {
      if (!/(?:^|[;\s])border\s*:\s*(?!none\b|0\b|0px\b)[^;{}]*(?:[1-9]\d*(?:\.\d+)?px|solid)/i.test(blk.body)) {
        continue;
      }
      for (const sel of blk.selector.split(',')) {
        const cls = sel.match(/\.([a-zA-Z0-9_-]*card[a-zA-Z0-9_-]*)/gi);
        if (cls) {
          for (const c of cls) borderedCardClasses.add(c.slice(1).toLowerCase());
        }
      }
    }

    for (const tbl of openTables) {
      const reasons           = [];

      // (a) Header solid background fill
      if (forbidHeaderBg) {
        const inlineHeaderBg =
          /<(?:thead|th)\b[^>]*style\s*=\s*["']([^"']+)["']/gi;
        let hm                        ;
        while ((hm = inlineHeaderBg.exec(tbl.inner)) !== null) {
          if (hasExplicitSolidBg(hm[1] ?? '')) {
            reasons.push('thead/th sets a solid background fill (editorial-open headers must be transparent)');
            break;
          }
        }
        if (reasons.length === 0) {
          const cssHeaderBg = cssBlocks.some((b) => {
            const sel = b.selector.toLowerCase();
            const targetsOpenHeader =
              (/(?:editorial-open|ag-table-open)/.test(sel) && /\b(?:thead|th)\b/.test(sel)) ||
              (!hasOperationalTable && /\b(?:thead|th)\b/.test(sel));
            return targetsOpenHeader && hasExplicitSolidBg(b.body);
          });
          if (cssHeaderBg) {
            reasons.push('thead/th sets a solid background fill (editorial-open headers must be transparent)');
          }
        }
      }

      // (b) Vertical cell borders
      if (forbidVertical) {
        const inlineVert = /<(?:table|th|td)\b[^>]*style\s*=\s*["']([^"']+)["']/gi;
        let vm                        ;
        const fullTbl = `<table ${tbl.attrs}>${tbl.inner}`;
        while ((vm = inlineVert.exec(fullTbl)) !== null) {
          if (hasVerticalCellBorderCss(vm[1] ?? '')) {
            reasons.push('vertical cell borders detected on editorial-open table');
            break;
          }
        }
        if (!reasons.some((r) => r.includes('vertical'))) {
          const cssVert = cssBlocks.some((b) => {
            const sel = b.selector.toLowerCase();
            const targetsOpenCells =
              (/(?:editorial-open|ag-table-open)/.test(sel) && /\b(?:table|th|td)\b/.test(sel)) ||
              (!hasOperationalTable && /\b(?:table|th|td)\b/.test(sel));
            return targetsOpenCells && hasVerticalCellBorderCss(b.body);
          });
          if (cssVert) {
            reasons.push('vertical cell borders detected on editorial-open table');
          }
        }
      }

      // (c) Wrapped in a bordered card container
      const beforeTable = markup.slice(Math.max(0, tbl.startIndex - 320), tbl.startIndex);
      const openTags = [...beforeTable.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)];
      const closeCount = (beforeTable.match(/<\/[a-zA-Z][a-zA-Z0-9-]*>/g) ?? []).length;
      const nearestAncestor = openTags[openTags.length - 1];
      if (nearestAncestor && openTags.length > closeCount) {
        const ancAttrs = nearestAncestor[2] ?? '';
        const ancClass = (/\bclass\s*=\s*["']([^"']+)["']/i.exec(ancAttrs)?.[1] ?? '').toLowerCase();
        const ancInline = /\bstyle\s*=\s*["']([^"']+)["']/i.exec(ancAttrs)?.[1] ?? '';
        const hasCardClassWithBorder = ancClass
          .split(/\s+/)
          .some((c) => c.includes('card') && (borderedCardClasses.has(c) || hasVerticalCellBorderCss(ancInline)));
        if (hasCardClassWithBorder) {
          reasons.push('editorial-open table is wrapped inside a bordered card container');
        }
      }

      if (reasons.length > 0) {
        findings.push({
          id: 'TABLE-OPEN-01',
          severity: 'P1',
          boardId: board.id,
          ...(tbl.ueId ? { ueId: tbl.ueId } : {}),
          layer: 0,
          category: 'table',
          message: `Editorial borderless table violation: ${reasons.join('; ')}.`,
          fixHint: 'Keep editorial-open tables chromeless: transparent header, zero vertical borders, flush-left with prose, and no outer card frame.',
        });
        break;
      }
    }
  }

  return findings;
}

const INLINE_SCRIPT_LOGIC_RE =
  /\b(?:fetch\s*\(|XMLHttpRequest\b|document\.(?:querySelector|querySelectorAll|getElementById|getElementsBy|createElement|body\b)|\.addEventListener\s*\(|\.innerHTML\s*=|\.outerHTML\s*=|\.textContent\s*=|\.classList\.(?:add|remove|toggle|replace)\s*\(|\.setAttribute\s*\(|\.removeAttribute\s*\(|useState\s*\(|(?:const|let|var)\s+state\s*=)/;

const NON_EXECUTABLE_SCRIPT_TYPE_RE =
  /\btype\s*=\s*["']\s*(?:application\/(?:ld\+)?json|importmap|text\/template)\s*["']/i;

const INLINE_EVENT_HANDLER_RE = /\b(on(?:click|input|change|submit))\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

export function checkArchitectureSeparation(
  board            ,
  html        ,
  rawSource         ,
)                {
  const findings                = [];
  const source = rawSource ?? html;
  const withoutComments = source.replace(/<!--[\s\S]*?-->/g, ' ');

  // 1. ARCH-UI-LOGIC-01 (P1): forbid interactive JS logic or inline DOM event handlers inside board HTML
  const logicReasons           = [];

  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let sm                        ;
  while ((sm = scriptRe.exec(withoutComments)) !== null) {
    const attrs = sm[1] ?? '';
    const body = sm[2] ?? '';
    if (NON_EXECUTABLE_SCRIPT_TYPE_RE.test(attrs)) continue;
    const nonEmptyLines = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('//'));
    if (nonEmptyLines.length === 0) continue;

    if (nonEmptyLines.length > 10) {
      logicReasons.push(`inline <script> has ${nonEmptyLines.length} non-empty lines (> 10)`);
      break;
    }
    if (INLINE_SCRIPT_LOGIC_RE.test(body)) {
      logicReasons.push('inline <script> contains state/fetch/DOM mutation logic');
      break;
    }
  }

  const markupOnly = stripScriptAndStyle(source);
  const tagRe = /<[a-zA-Z][a-zA-Z0-9-]*\b([^>]*)>/g;
  const foundHandlers = new Set        ();
  let tm                        ;
  while ((tm = tagRe.exec(markupOnly)) !== null) {
    const attrs = tm[1] ?? '';
    let hm                        ;
    INLINE_EVENT_HANDLER_RE.lastIndex = 0;
    while ((hm = INLINE_EVENT_HANDLER_RE.exec(attrs)) !== null) {
      if (hm[1]) foundHandlers.add(hm[1].toLowerCase());
    }
  }
  if (foundHandlers.size > 0) {
    logicReasons.push(`inline DOM event handler attribute(s): ${Array.from(foundHandlers).sort().join(', ')}`);
  }

  if (logicReasons.length > 0) {
    findings.push({
      id: 'ARCH-UI-LOGIC-01',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'architecture',
      message: `UI/Logic separation violation in board HTML: ${logicReasons.join('; ')}.`,
      fixHint:
        'Keep .design/boards/<id>.html pure declarative UI with data-action="..." / data-ue-id="..." and move interactive JS into .design/logic/<id>.js (via design_upsert_board({ ..., logicJs })).',
    });
  }

  // 2. ARCH-COMP-MOD-01 (P2 advisory): flag un-tokenized inline <style> bloat (> 40 lines without var(--*))
  //    or > 500-line boards without component/CSS modularization
  const isSpecSheet = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');
  if (!isSpecSheet) {
    const modReasons           = [];
    const styleRe = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
    let inlineStyleLines = 0;
    let usesCssVarToken = false;
    let stm                        ;
    while ((stm = styleRe.exec(withoutComments)) !== null) {
      const attrs = stm[1] ?? '';
      if (/\bid\s*=\s*["']ue-overrides["']/i.test(attrs)) continue;
      const body = stm[2] ?? '';
      const nonEmpty = body
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      inlineStyleLines += nonEmpty.length;
      if (/\bvar\(\s*--[a-zA-Z0-9_-]+/.test(body)) {
        usesCssVarToken = true;
      }
    }

    if (inlineStyleLines > 40 && !usesCssVarToken) {
      modReasons.push(`${inlineStyleLines} lines of inline <style> without var(--*) token usage`);
    }

    const totalLines = source.split('\n').length;
    const hasExternalCss = Boolean((board                                   ).cssFile);
    const hasComponentReuse =
      /<ag-part\b/i.test(markupOnly) || /\bdata-component\s*=\s*["'][^"']+["']/i.test(markupOnly);
    if (totalLines > 500 && !hasComponentReuse && !hasExternalCss) {
      modReasons.push(
        `board source is ${totalLines} lines (> 500) without modularizing repeated sections into .design/components/ (<ag-part>) or .design/boards/<id>.css`,
      );
    }

    if (modReasons.length > 0) {
      findings.push({
        id: 'ARCH-COMP-MOD-01',
        severity: 'P2',
        boardId: board.id,
        layer: 0,
        category: 'architecture',
        message: `Component/style modularity advisory: ${modReasons.join('; ')}.`,
        fixHint:
          'Bind styles to var(--*) from .design/tokens.css, move screen CSS into .design/boards/<id>.css, and extract repeated UI into .design/components/ (<ag-part>).',
      });
    }
  }

  return findings;
}

export function runStaticProbesForBoard(ctx                    )                         {
  const { board, html, rawSource, tokenValues, activeRules, ueSpec, allowEmoji, isWireframe } = ctx;
  const css = extractCssFromHtml(html);
  const findings                = [];

  // Check CSP / forbidden browser constructs against rawSource (before compiler strips external URLs/iframes)
  // as well as compiled html (in case an expanded <ag-part> introduced an external ref).
  const csp = checkExternalUrlsAndCsp(board.id, rawSource ? `${rawSource}\n${html}` : html);
  findings.push(...csp.findings);

  const ueid = checkUeIdCoverage(board.id, html);
  findings.push(...ueid.findings);

  const dtarRes = computeDtar(board.id, css, tokenValues, isWireframe);
  findings.push(...dtarRes.findings);

  const slop = checkAntiSlop(board.id, board.platform, html, css, allowEmoji);
  findings.push(...slop.findings);

  findings.push(...checkDeckCanonicalRules(board, css));
  findings.push(...checkUeSpecCompliance(board, css, ueSpec));
  findings.push(...checkLayoutAndTypographyStatic(board, html, css, ueSpec));
  findings.push(...checkTableStaticGuardrails(board, html, css, ueSpec));
  findings.push(...checkArchitectureSeparation(board, html, rawSource));

  const emittedRuleIds = new Set        (findings.map((f) => f.id));
  if (activeRules && activeRules.length > 0) {
    for (const rule of activeRules) {
      if (!isPackRuleApplicableToPlatform(rule, board.platform)) continue;
      const finding = evaluateSinglePackStaticRule(board.id, html, css, rule);
      if (finding) {
        findings.push(finding);
        emittedRuleIds.add(finding.id);
      }
    }
  }

  findings.push(...checkStaticPlatformHeuristics(board, html, css, emittedRuleIds));

  return {
    boardId: board.id,
    findings,
    metrics: {
      dtar: dtarRes.dtar,
      slopFlags: slop.slopFlags,
      ueIdCoverage: Math.round(ueid.coverage * 1000) / 1000,
      externalUrlCount: csp.count,
    },
  };
}
