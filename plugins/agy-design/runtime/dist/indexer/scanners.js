import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';

                       
              
              
             
             
             
                  

                           
           
               
                
              
                
            
            
              
            

                               
                        
                          
                         
                                   
                            
                              
                                   
 

                                   
                        
                            
                              
                                    
                                                                                      
 

                             
                                                
                                           
                                                   
                                           
 

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.design',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'coverage',
  'DerivedData',
  '.gradle',
  '.dart_tool',
  'Pods',
  'target',
  'vendor',
  '.cache',
]);

const MAX_FILES_WALK = 2500;
const MAX_FILE_BYTES = 512 * 1024;

function walkWorkspaceFiles(root        )           {
  const results           = [];
  const queue           = [root];

  while (queue.length > 0 && results.length < MAX_FILES_WALK) {
    const dir = queue.shift();
    if (dir === undefined) break;

    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (results.length >= MAX_FILES_WALK) break;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith('.') && !entry.name.endsWith('.xcassets')) continue;
        queue.push(fullPath);
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }
  }

  return results.sort();
}

function safeReadUtf8(filePath        )                {
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function slugifyTokenName(raw        )         {
  return raw
    .trim()
    .replace(/^[-$@]+/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

function classifyTokenCategory(name        , value        )                {
  const lowerName = name.toLowerCase();
  const lowerVal = value.trim().toLowerCase();

  if (
    /^#[0-9a-f]{3,8}$/i.test(lowerVal) ||
    /^(rgba?|hsla?|oklch|oklab|lab|lch|color)\(/.test(lowerVal) ||
    lowerName.includes('color') ||
    lowerName.includes('bg') ||
    lowerName.includes('surface') ||
    lowerName.includes('ink') ||
    lowerName.includes('fill') ||
    lowerName.includes('accent') ||
    lowerName.includes('brand') ||
    lowerName.includes('tint')
  ) {
    return 'color';
  }
  if (lowerName.includes('radius') || lowerName.includes('rounded') || lowerName.includes('corner')) {
    return 'radius';
  }
  if (lowerName.includes('shadow') || lowerName.includes('elevation')) {
    return 'shadow';
  }
  if (lowerName.includes('font-size') || lowerName.includes('text-') || lowerName.includes('type-')) {
    return 'fontSize';
  }
  if (lowerName.includes('font-weight') || lowerName.includes('weight')) {
    return 'fontWeight';
  }
  if (lowerName.includes('font')) {
    return 'fontFamily';
  }
  if (lowerName.includes('duration') || /^\d+(\.\d+)?m?s$/.test(lowerVal)) {
    return 'duration';
  }
  if (
    lowerName.includes('space') ||
    lowerName.includes('spacing') ||
    lowerName.includes('gap') ||
    lowerName.includes('padding') ||
    lowerName.includes('margin') ||
    lowerName.includes('size') ||
    lowerName.includes('width') ||
    lowerName.includes('height') ||
    /^-?\d+(\.\d+)?(px|rem|em|pt|dp|sp|rpx|%)$/.test(lowerVal)
  ) {
    return 'dimension';
  }
  return 'other';
}

function normalizeTailwindCategory(section        , key        , value        )                {
  const s = section.toLowerCase();
  if (s === 'colors' || s === 'color' || s === 'backgroundcolor' || s === 'textcolor') return 'color';
  if (s === 'borderradius' || s === 'radius') return 'radius';
  if (s === 'spacing' || s === 'gap' || s === 'padding' || s === 'margin') return 'dimension';
  if (s === 'fontfamily') return 'fontFamily';
  if (s === 'fontsize') return 'fontSize';
  if (s === 'boxshadow' || s === 'shadow') return 'shadow';
  return classifyTokenCategory(key, value);
}

/**
 * Extracts a balanced `{ ... }` block starting at the first `{` at or after `startIndex`.
 */
function extractBalancedBlock(source        , startIndex        )                                            {
  const openIdx = source.indexOf('{', startIndex);
  if (openIdx === -1) return null;

  let depth = 0;
  let inQuote                = null;
  let escaped = false;

  for (let i = openIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === undefined) break;

    if (inQuote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      inQuote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { body: source.slice(openIdx + 1, i), endIndex: i + 1 };
      }
    }
  }

  return null;
}

/**
 * Safe tokenizer-based parser for Tailwind v3 JS/TS theme objects (zero eval / zero dynamic import).
 */
function parseJsObjectEntries(
  blockBody        ,
  section        ,
  prefix        ,
  relPath        ,
  out                ,
)       {
  const cleaned = blockBody
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

  let pos = 0;
  while (pos < cleaned.length) {
    // Skip whitespace & commas
    while (pos < cleaned.length && /[\s,]/.test(cleaned[pos] ?? '')) pos += 1;
    if (pos >= cleaned.length) break;

    // Match key: quoted or bare identifier
    const rest = cleaned.slice(pos);
    const keyMatch = /^(?:['"]([^'"]+)['"]|([a-zA-Z0-9_$-]+))\s*:/.exec(rest);
    if (!keyMatch) {
      // Advance past unrecognized token to next comma or newline
      const nextStop = cleaned.indexOf('\n', pos);
      pos = nextStop === -1 ? cleaned.length : nextStop + 1;
      continue;
    }

    const rawKey = (keyMatch[1] ?? keyMatch[2] ?? '').trim();
    pos += keyMatch[0].length;
    while (pos < cleaned.length && /\s/.test(cleaned[pos] ?? '')) pos += 1;

    const ch = cleaned[pos];
    if (ch === '{') {
      const nested = extractBalancedBlock(cleaned, pos);
      if (!nested) break;
      const nextPrefix = prefix ? `${prefix}-${rawKey}` : rawKey;
      parseJsObjectEntries(nested.body, section, nextPrefix, relPath, out);
      pos = nested.endIndex;
      continue;
    }

    if (ch === '[') {
      const closeBracket = cleaned.indexOf(']', pos);
      if (closeBracket === -1) break;
      const arrRaw = cleaned.slice(pos + 1, closeBracket);
      const firstStr = /['"]([^'"]+)['"]/.exec(arrRaw);
      if (firstStr && firstStr[1] !== undefined) {
        const joined = rawKey === 'DEFAULT' && prefix ? prefix : prefix ? `${prefix}-${rawKey}` : rawKey;
        const slug = slugifyTokenName(`${section}-${joined}`);
        if (slug) {
          out.push({
            name: slug,
            cssVar: `--${slug}`,
            value: firstStr[1].trim(),
            category: normalizeTailwindCategory(section, slug, firstStr[1]),
            stack: 'tailwind',
            sourceFile: relPath,
          });
        }
      }
      pos = closeBracket + 1;
      continue;
    }

    // Scalar value: string or number
    const valRest = cleaned.slice(pos);
    const strMatch = /^['"]([^'"]+)['"]/.exec(valRest);
    if (strMatch && strMatch[1] !== undefined) {
      const val = strMatch[1].trim();
      const joined = rawKey === 'DEFAULT' && prefix ? prefix : prefix ? `${prefix}-${rawKey}` : rawKey;
      const slug = slugifyTokenName(`${section}-${joined}`);
      if (slug && val) {
        out.push({
          name: slug,
          cssVar: `--${slug}`,
          value: val,
          category: normalizeTailwindCategory(section, slug, val),
          stack: 'tailwind',
          sourceFile: relPath,
        });
      }
      pos += strMatch[0].length;
      continue;
    }

    const numMatch = /^(-?\d+(?:\.\d+)?)/.exec(valRest);
    if (numMatch && numMatch[1] !== undefined) {
      const val = numMatch[1];
      const joined = rawKey === 'DEFAULT' && prefix ? prefix : prefix ? `${prefix}-${rawKey}` : rawKey;
      const slug = slugifyTokenName(`${section}-${joined}`);
      if (slug) {
        out.push({
          name: slug,
          cssVar: `--${slug}`,
          value: val,
          category: normalizeTailwindCategory(section, slug, val),
          stack: 'tailwind',
          sourceFile: relPath,
        });
      }
      pos += numMatch[0].length;
      continue;
    }

    const nextStop = cleaned.indexOf(',', pos);
    pos = nextStop === -1 ? cleaned.length : nextStop + 1;
  }
}

export function scanTailwindV3Config(content        , relPath        )                 {
  const tokens                 = [];
  const sections = ['colors', 'spacing', 'borderRadius', 'fontFamily', 'fontSize', 'boxShadow'];

  for (const section of sections) {
    const regex = new RegExp(`\\b${section}\\s*:\\s*\\{`, 'g');
    let match                        ;
    while ((match = regex.exec(content)) !== null) {
      const block = extractBalancedBlock(content, match.index + match[0].length - 1);
      if (!block) continue;
      parseJsObjectEntries(block.body, section, '', relPath, tokens);
    }
  }

  return tokens;
}

export function scanTailwindV4Css(content        , relPath        )                 {
  const tokens                 = [];
  const themeRegex = /@theme(?:\s+inline)?\s*\{/g;
  let match                        ;

  while ((match = themeRegex.exec(content)) !== null) {
    const block = extractBalancedBlock(content, match.index + match[0].length - 1);
    if (!block) continue;
    const varRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
    let vm                        ;
    while ((vm = varRegex.exec(block.body)) !== null) {
      const rawVar = vm[1];
      const rawVal = vm[2]?.trim();
      if (!rawVar || !rawVal) continue;
      const slug = slugifyTokenName(rawVar);
      if (!slug) continue;
      tokens.push({
        name: slug,
        cssVar: rawVar,
        value: rawVal,
        category: classifyTokenCategory(slug, rawVal),
        stack: 'tailwind',
        sourceFile: relPath,
      });
    }
  }

  return tokens;
}

export function scanCssScssLess(content        , relPath        , ext        )                 {
  const tokens                 = [];
  const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '');

  // CSS custom properties --foo: value;
  const cssVarRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
  let match                        ;
  while ((match = cssVarRegex.exec(stripped)) !== null) {
    const rawVar = match[1];
    const rawVal = match[2]?.trim();
    if (!rawVar || !rawVal) continue;
    const slug = slugifyTokenName(rawVar);
    if (!slug) continue;

    // Heuristic check if declaration sits inside a dark-mode block
    const before = stripped.slice(Math.max(0, match.index - 240), match.index);
    const isDark =
      /prefers-color-scheme\s*:\s*dark|\[data-theme=["']dark["']\]|\[data-surface-mode=["']dark["']\]|\.dark\b/.test(
        before,
      );

    tokens.push({
      name: slug,
      cssVar: rawVar,
      value: rawVal,
      category: classifyTokenCategory(slug, rawVal),
      stack: 'css-vars',
      sourceFile: relPath,
      mode: isDark ? 'dark' : 'light',
    });
  }

  // SCSS $var: value;
  if (ext === '.scss' || ext === '.sass') {
    const scssRegex = /\$([a-zA-Z0-9_-]+)\s*:\s*([^;{}\n!]+?)(?:\s*!default)?\s*;/g;
    while ((match = scssRegex.exec(stripped)) !== null) {
      const key = match[1];
      const val = match[2]?.trim();
      if (!key || !val) continue;
      const slug = slugifyTokenName(key);
      if (!slug) continue;
      tokens.push({
        name: slug,
        cssVar: `--${slug}`,
        value: val,
        category: classifyTokenCategory(slug, val),
        stack: 'css-vars',
        sourceFile: relPath,
      });
    }
  }

  // Less @var: value;
  if (ext === '.less') {
    const lessRegex = /@([a-zA-Z][a-zA-Z0-9_-]+)\s*:\s*([^;{}\n]+);/g;
    while ((match = lessRegex.exec(stripped)) !== null) {
      const key = match[1];
      const val = match[2]?.trim();
      if (!key || !val) continue;
      if (['media', 'import', 'keyframes', 'layer', 'font-face', 'supports', 'page', 'theme'].includes(key)) {
        continue;
      }
      const slug = slugifyTokenName(key);
      if (!slug) continue;
      tokens.push({
        name: slug,
        cssVar: `--${slug}`,
        value: val,
        category: classifyTokenCategory(slug, val),
        stack: 'css-vars',
        sourceFile: relPath,
      });
    }
  }

  return tokens;
}

function rgbFloatToHex(r        , g        , b        )         {
  const clamp = (v        )         => {
    const scaled = v <= 1 ? Math.round(v * 255) : Math.round(v);
    return Math.max(0, Math.min(255, scaled));
  };
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

export function scanSwiftUiFile(content        , relPath        )                 {
  const tokens                 = [];

  // static let brandPrimary = Color(red: 0.85, green: 0.47, blue: 0.34)
  const rgbRegex =
    /(?:static\s+)?let\s+([a-zA-Z0-9_]+)\s*=\s*Color\(\s*(?:red:\s*([0-9.]+)\s*,\s*green:\s*([0-9.]+)\s*,\s*blue:\s*([0-9.]+))/g;
  let match                        ;
  while ((match = rgbRegex.exec(content)) !== null) {
    const key = match[1];
    const r = Number(match[2]);
    const g = Number(match[3]);
    const b = Number(match[4]);
    if (!key || Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) continue;
    const slug = slugifyTokenName(`color-${key}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: rgbFloatToHex(r, g, b),
      category: 'color',
      stack: 'swiftui',
      sourceFile: relPath,
    });
  }

  // Color(hex: "#D97757") or Color(hex: 0xD97757)
  const hexRegex =
    /(?:static\s+)?let\s+([a-zA-Z0-9_]+)\s*=\s*Color\(\s*(?:hex:\s*)?(?:["'](#?[0-9a-fA-F]{6,8})["']|0x([0-9a-fA-F]{6,8}))/g;
  while ((match = hexRegex.exec(content)) !== null) {
    const key = match[1];
    const hexRaw = match[2] ?? match[3];
    if (!key || !hexRaw) continue;
    const hex = hexRaw.startsWith('#') ? hexRaw : `#${hexRaw}`;
    const slug = slugifyTokenName(`color-${key}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: hex.toLowerCase(),
      category: 'color',
      stack: 'swiftui',
      sourceFile: relPath,
    });
  }

  // Font.custom("SF Pro Display", size: 28) / Font.system(size: 17, weight: .semibold)
  const fontRegex =
    /(?:static\s+)?let\s+([a-zA-Z0-9_]+)\s*=\s*Font\.(?:custom\(\s*["']([^"']+)["']\s*,\s*size:\s*([0-9.]+)|system\(\s*size:\s*([0-9.]+))/g;
  while ((match = fontRegex.exec(content)) !== null) {
    const key = match[1];
    const family = match[2];
    const size = match[3] ?? match[4];
    if (!key || !size) continue;
    const slug = slugifyTokenName(`type-${key}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: family ? `${size}px` : `${size}px`,
      category: 'fontSize',
      stack: 'swiftui',
      sourceFile: relPath,
    });
    if (family) {
      const famSlug = slugifyTokenName(`font-${key}`);
      tokens.push({
        name: famSlug,
        cssVar: `--${famSlug}`,
        value: `"${family}", -apple-system, sans-serif`,
        category: 'fontFamily',
        stack: 'swiftui',
        sourceFile: relPath,
      });
    }
  }

  return tokens;
}

export function scanXcassetsColorJson(content        , relPath        )                 {
  const tokens                 = [];
  let parsed         ;
  try {
    parsed = JSON.parse(content);
  } catch {
    return tokens;
  }

  if (!parsed || typeof parsed !== 'object' || !('colors' in parsed)) return tokens;
  const colors = (parsed                        ).colors;
  if (!Array.isArray(colors)) return tokens;

  const setDirMatch = /([^/\\]+)\.colorset[\\/]+Contents\.json$/i.exec(relPath);
  const baseName = setDirMatch?.[1] ?? 'xcasset-color';

  for (const item of colors) {
    if (!item || typeof item !== 'object') continue;
    const entry = item     
                                                                   
                                                                               
     ;
    const comps = entry.color?.components;
    if (!comps?.red || !comps?.green || !comps?.blue) continue;

    const parseComp = (raw        )         => {
      if (raw.startsWith('0x') || raw.startsWith('0X')) return parseInt(raw, 16);
      const n = Number(raw);
      return Number.isNaN(n) ? 0 : n;
    };

    const hex = rgbFloatToHex(parseComp(comps.red), parseComp(comps.green), parseComp(comps.blue));
    const isDark = Array.isArray(entry.appearances)
      ? entry.appearances.some((a) => a.appearance === 'luminosity' && a.value === 'dark')
      : false;
    const slug = slugifyTokenName(isDark ? `color-${baseName}-dark` : `color-${baseName}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: hex,
      category: 'color',
      stack: 'swiftui',
      sourceFile: relPath,
      mode: isDark ? 'dark' : 'light',
    });
  }

  return tokens;
}

function argbHexToCssHex(argb        )         {
  const clean = argb.replace(/^0x/i, '').replace(/^#/, '');
  if (clean.length === 8) {
    const a = clean.slice(0, 2);
    const rgb = clean.slice(2);
    return a.toLowerCase() === 'ff' ? `#${rgb.toLowerCase()}` : `#${rgb.toLowerCase()}${a.toLowerCase()}`;
  }
  if (clean.length === 6) return `#${clean.toLowerCase()}`;
  return `#${clean.toLowerCase()}`;
}

export function scanComposeKotlin(content        , relPath        )                 {
  const tokens                 = [];

  // val BrandPrimary = Color(0xFFD97757)
  const colorRegex = /\bval\s+([a-zA-Z0-9_]+)\s*=\s*Color\(\s*0x([0-9a-fA-F]{6,8})\s*\)/g;
  let match                        ;
  while ((match = colorRegex.exec(content)) !== null) {
    const key = match[1];
    const hex = match[2];
    if (!key || !hex) continue;
    const slug = slugifyTokenName(`color-${key}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: argbHexToCssHex(hex),
      category: 'color',
      stack: 'compose',
      sourceFile: relPath,
    });
  }

  // lightColorScheme(primary = Color(0xFF...), surface = ...)
  const schemeRegex = /\b(primary|secondary|tertiary|background|surface|surfaceContainer|onPrimary|onSurface|error)\s*=\s*Color\(\s*0x([0-9a-fA-F]{6,8})\s*\)/g;
  while ((match = schemeRegex.exec(content)) !== null) {
    const key = match[1];
    const hex = match[2];
    if (!key || !hex) continue;
    const before = content.slice(Math.max(0, match.index - 200), match.index);
    const isDark = /darkColorScheme/i.test(before);
    const slug = slugifyTokenName(isDark ? `color-m3-${key}-dark` : `color-m3-${key}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: argbHexToCssHex(hex),
      category: 'color',
      stack: 'compose',
      sourceFile: relPath,
      mode: isDark ? 'dark' : 'light',
    });
  }

  // val CardRadius = 16.dp / 14.sp
  const dpRegex = /\bval\s+([a-zA-Z0-9_]+)\s*=\s*([0-9]+(?:\.[0-9]+)?)\.(dp|sp)\b/g;
  while ((match = dpRegex.exec(content)) !== null) {
    const key = match[1];
    const num = match[2];
    const unit = match[3];
    if (!key || !num || !unit) continue;
    const slug = slugifyTokenName(key);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: `${num}px`,
      category: unit === 'sp' ? 'fontSize' : classifyTokenCategory(slug, `${num}px`),
      stack: 'compose',
      sourceFile: relPath,
    });
  }

  return tokens;
}

export function scanAndroidColorsXml(content        , relPath        )                 {
  const tokens                 = [];
  const colorRegex = /<color\s+name=["']([^"']+)["']>\s*(#[0-9a-fA-F]{6,8})\s*<\/color>/g;
  let match                        ;
  const isNight = /values-night/i.test(relPath);
  while ((match = colorRegex.exec(content)) !== null) {
    const key = match[1];
    const val = match[2];
    if (!key || !val) continue;
    const slug = slugifyTokenName(isNight ? `color-${key}-dark` : `color-${key}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: argbHexToCssHex(val),
      category: 'color',
      stack: 'compose',
      sourceFile: relPath,
      mode: isNight ? 'dark' : 'light',
    });
  }
  return tokens;
}

export function scanFlutterDart(content        , relPath        )                 {
  const tokens                 = [];

  // static const Color primary = Color(0xFFD97757); or final accent = const Color(0xFF...);
  const colorRegex =
    /(?:static\s+)?(?:const|final)\s+(?:Color\s+)?([a-zA-Z0-9_]+)\s*=\s*(?:const\s+)?Color\(\s*0x([0-9a-fA-F]{6,8})\s*\)/g;
  let match                        ;
  while ((match = colorRegex.exec(content)) !== null) {
    const key = match[1];
    const hex = match[2];
    if (!key || !hex) continue;
    const slug = slugifyTokenName(`color-${key}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: argbHexToCssHex(hex),
      category: 'color',
      stack: 'flutter',
      sourceFile: relPath,
    });
  }

  // ColorScheme(primary: Color(0xFF...), surface: Color(0xFF...))
  const schemeRegex =
    /\b(primary|secondary|tertiary|surface|background|onPrimary|onSurface|error|seedColor)\s*:\s*(?:const\s+)?Color\(\s*0x([0-9a-fA-F]{6,8})\s*\)/g;
  while ((match = schemeRegex.exec(content)) !== null) {
    const key = match[1];
    const hex = match[2];
    if (!key || !hex) continue;
    const before = content.slice(Math.max(0, match.index - 220), match.index);
    const isDark = /Brightness\.dark|ColorScheme\.dark/i.test(before);
    const slug = slugifyTokenName(isDark ? `color-flutter-${key}-dark` : `color-flutter-${key}`);
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: argbHexToCssHex(hex),
      category: 'color',
      stack: 'flutter',
      sourceFile: relPath,
      mode: isDark ? 'dark' : 'light',
    });
  }

  // fontFamily: 'Inter'
  const fontRegex = /\bfontFamily\s*:\s*['"]([^'"]+)['"]/g;
  while ((match = fontRegex.exec(content)) !== null) {
    const fam = match[1];
    if (!fam) continue;
    const slug = 'font-flutter-primary';
    tokens.push({
      name: slug,
      cssVar: `--${slug}`,
      value: `"${fam}", sans-serif`,
      category: 'fontFamily',
      stack: 'flutter',
      sourceFile: relPath,
    });
  }

  return tokens;
}

export function scanMiniProgramStyle(content        , relPath        )                 {
  const tokens                 = [];
  const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '');

  const varRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
  let match                        ;
  while ((match = varRegex.exec(stripped)) !== null) {
    const rawVar = match[1];
    const rawVal = match[2]?.trim();
    if (!rawVar || !rawVal) continue;
    const slug = slugifyTokenName(rawVar);
    if (!slug) continue;
    // Convert rpx values (750rpx = 375px canonical -> 1rpx = 0.5px) while preserving CSS var
    const normalizedVal = rawVal.replace(/(-?\d+(?:\.\d+)?)rpx\b/g, (_m, n        ) => {
      const px = Number(n) * 0.5;
      return `${Number.isInteger(px) ? px : px.toFixed(2)}px`;
    });
    tokens.push({
      name: slug,
      cssVar: rawVar,
      value: normalizedVal,
      category: classifyTokenCategory(slug, normalizedVal),
      stack: 'miniprogram',
      sourceFile: relPath,
    });
  }

  // Always record rpx base scale token when wxss/acss uses rpx
  if (/\d+rpx\b/.test(stripped)) {
    tokens.push({
      name: 'mp-rpx-base',
      cssVar: '--rpx',
      value: 'calc(100cqw / 750)',
      category: 'dimension',
      stack: 'miniprogram',
      sourceFile: relPath,
    });
  }

  return tokens;
}

function extractPropsFromSignature(rawParams        )           {
  const destructured = /\{([^}]{1,400})\}/.exec(rawParams);
  if (destructured && destructured[1] !== undefined) {
    return destructured[1]
      .split(',')
      .map((s) => s.trim().split(/[=:]/)[0]?.trim() ?? '')
      .filter((s) => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(s))
      .slice(0, 12);
  }
  return [];
}

function scanComponentsInFile(
  content        ,
  relPath        ,
  ext        ,
)                     {
  const out                     = [];

  if (ext === '.tsx' || ext === '.jsx') {
    const fnRegex = /export\s+(?:default\s+)?function\s+([A-Z][a-zA-Z0-9_]*)\s*\(([^)]{0,300})\)/g;
    let m                        ;
    while ((m = fnRegex.exec(content)) !== null) {
      if (!m[1]) continue;
      out.push({
        name: m[1],
        stack: 'tailwind',
        sourceFile: relPath,
        props: extractPropsFromSignature(m[2] ?? ''),
        exportKind: 'component',
      });
    }
    const arrowRegex =
      /export\s+const\s+([A-Z][a-zA-Z0-9_]*)(?:\s*:\s*[^=]+)?\s*=\s*\(([^)]{0,300})\)\s*=>/g;
    while ((m = arrowRegex.exec(content)) !== null) {
      if (!m[1]) continue;
      out.push({
        name: m[1],
        stack: 'tailwind',
        sourceFile: relPath,
        props: extractPropsFromSignature(m[2] ?? ''),
        exportKind: 'component',
      });
    }
  } else if (ext === '.swift') {
    const viewRegex = /struct\s+([A-Z][a-zA-Z0-9_]*)\s*:\s*[^{]*\bView\b/g;
    let m                        ;
    while ((m = viewRegex.exec(content)) !== null) {
      if (!m[1]) continue;
      const body = extractBalancedBlock(content, m.index + m[0].length - 1)?.body ?? '';
      const propMatches = [...body.matchAll(/(?:@Binding|@State|let|var)\s+([a-zA-Z0-9_]+)\s*:/g)]
        .map((pm) => pm[1] ?? '')
        .filter((p) => p !== '' && p !== 'body')
        .slice(0, 12);
      out.push({
        name: m[1],
        stack: 'swiftui',
        sourceFile: relPath,
        props: propMatches,
        exportKind: 'view',
      });
    }
  } else if (ext === '.kt') {
    const compRegex = /@Composable\s+(?:public\s+|internal\s+)?fun\s+([A-Z][a-zA-Z0-9_]*)\s*\(([^)]{0,400})\)/g;
    let m                        ;
    while ((m = compRegex.exec(content)) !== null) {
      if (!m[1]) continue;
      const props = (m[2] ?? '')
        .split(',')
        .map((p) => p.trim().split(':')[0]?.trim() ?? '')
        .filter((p) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(p))
        .slice(0, 12);
      out.push({
        name: m[1],
        stack: 'compose',
        sourceFile: relPath,
        props,
        exportKind: 'composable',
      });
    }
  } else if (ext === '.dart') {
    const widgetRegex = /class\s+([A-Z][a-zA-Z0-9_]*)\s+extends\s+(?:StatelessWidget|StatefulWidget)\b/g;
    let m                        ;
    while ((m = widgetRegex.exec(content)) !== null) {
      if (!m[1]) continue;
      const body = extractBalancedBlock(content, m.index + m[0].length - 1)?.body ?? '';
      const props = [...body.matchAll(/final\s+[A-Za-z0-9_<>?]+\s+([a-zA-Z0-9_]+)\s*;/g)]
        .map((pm) => pm[1] ?? '')
        .filter((p) => p !== '')
        .slice(0, 12);
      out.push({
        name: m[1],
        stack: 'flutter',
        sourceFile: relPath,
        props,
        exportKind: 'widget',
      });
    }
  } else if (ext === '.js' || ext === '.ts') {
    if (/\bComponent\(\s*\{/.test(content) && /\bproperties\s*:\s*\{/.test(content)) {
      const propBlock = /\bproperties\s*:\s*\{/.exec(content);
      const body = propBlock ? extractBalancedBlock(content, propBlock.index + propBlock[0].length - 1)?.body ?? '' : '';
      const props = [...body.matchAll(/([a-zA-Z0-9_]+)\s*:\s*\{/g)]
        .map((pm) => pm[1] ?? '')
        .filter((p) => p !== '')
        .slice(0, 12);
      const compName = basename(relPath, ext);
      out.push({
        name: compName,
        stack: 'miniprogram',
        sourceFile: relPath,
        props,
        exportKind: 'miniprogram',
      });
    }
  }

  return out;
}

export function scanWorkspaceDesignSystem(
  workspaceRoot        ,
  opts                             ,
)             {
  const maxComponents = opts?.maxComponents ?? 80;
  const files = walkWorkspaceFiles(workspaceRoot);
  const stacks = new Set           ();
  const rawTokens                 = [];
  const rawComponents                     = [];
  const scannedFiles           = [];

  for (const fullPath of files) {
    const relPath = relative(workspaceRoot, fullPath).replace(/\\/g, '/');
    const name = basename(fullPath);
    const ext = extname(fullPath).toLowerCase();

    // 1. Tailwind v3 config
    if (/^tailwind\.config\.(?:js|ts|cjs|mjs)$/.test(name)) {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        scannedFiles.push(relPath);
        const found = scanTailwindV3Config(content, relPath);
        if (found.length > 0 || /\btheme\s*:/.test(content)) {
          stacks.add('tailwind');
          rawTokens.push(...found);
        }
      }
      continue;
    }

    // 2. CSS / SCSS / Less (also checks Tailwind v4 @theme)
    if (ext === '.css' || ext === '.scss' || ext === '.sass' || ext === '.less') {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        scannedFiles.push(relPath);
        const tw4 = scanTailwindV4Css(content, relPath);
        if (tw4.length > 0 || /@import\s+["']tailwindcss["']/.test(content)) {
          stacks.add('tailwind');
          rawTokens.push(...tw4);
        }
        const cssTokens = scanCssScssLess(content, relPath, ext);
        if (cssTokens.length > 0) {
          stacks.add('css-vars');
          rawTokens.push(...cssTokens);
        }
      }
      continue;
    }

    // 3. SwiftUI & .xcassets
    if (ext === '.swift') {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        scannedFiles.push(relPath);
        const found = scanSwiftUiFile(content, relPath);
        const comps = scanComponentsInFile(content, relPath, ext);
        if (found.length > 0 || comps.length > 0 || /import\s+SwiftUI/.test(content)) {
          stacks.add('swiftui');
          rawTokens.push(...found);
          rawComponents.push(...comps);
        }
      }
      continue;
    }
    if (name === 'Contents.json' && relPath.includes('.colorset')) {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        scannedFiles.push(relPath);
        const found = scanXcassetsColorJson(content, relPath);
        if (found.length > 0) {
          stacks.add('swiftui');
          rawTokens.push(...found);
        }
      }
      continue;
    }

    // 4. Android Compose & colors.xml
    if (ext === '.kt') {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        scannedFiles.push(relPath);
        const found = scanComposeKotlin(content, relPath);
        const comps = scanComponentsInFile(content, relPath, ext);
        if (found.length > 0 || comps.length > 0 || /androidx\.compose/.test(content)) {
          stacks.add('compose');
          rawTokens.push(...found);
          rawComponents.push(...comps);
        }
      }
      continue;
    }
    if (ext === '.xml' && /colors\.xml$/i.test(name)) {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        scannedFiles.push(relPath);
        const found = scanAndroidColorsXml(content, relPath);
        if (found.length > 0) {
          stacks.add('compose');
          rawTokens.push(...found);
        }
      }
      continue;
    }

    // 5. Flutter / Dart
    if (ext === '.dart') {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        scannedFiles.push(relPath);
        const found = scanFlutterDart(content, relPath);
        const comps = scanComponentsInFile(content, relPath, ext);
        if (found.length > 0 || comps.length > 0 || /package:flutter\//.test(content)) {
          stacks.add('flutter');
          rawTokens.push(...found);
          rawComponents.push(...comps);
        }
      }
      continue;
    }

    // 6. WeChat / Alipay MiniProgram
    if (ext === '.wxss' || ext === '.acss') {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        scannedFiles.push(relPath);
        stacks.add('miniprogram');
        rawTokens.push(...scanMiniProgramStyle(content, relPath));
      }
      continue;
    }

    // Component extraction for TSX/JSX/MiniProgram JS
    if (ext === '.tsx' || ext === '.jsx' || ext === '.js' || ext === '.ts') {
      const content = safeReadUtf8(fullPath);
      if (content !== null) {
        const comps = scanComponentsInFile(content, relPath, ext);
        if (comps.length > 0) {
          scannedFiles.push(relPath);
          for (const c of comps) stacks.add(c.stack);
          rawComponents.push(...comps);
        }
      }
    }
  }

  // Deduplicate tokens by (cssVar + mode), preserving first occurrence in sorted file order
  const dedupTokens = new Map                      ();
  for (const token of rawTokens) {
    const key = `${token.cssVar}::${token.mode ?? 'light'}`;
    if (!dedupTokens.has(key)) {
      dedupTokens.set(key, token);
    }
  }

  // Deduplicate & cap components to Top-N (default 80)
  const dedupComps = new Map                          ();
  for (const comp of rawComponents) {
    const key = `${comp.stack}::${comp.name}`;
    if (!dedupComps.has(key)) {
      dedupComps.set(key, comp);
    }
  }

  return {
    stacksDetected: Array.from(stacks).sort(),
    tokens: Array.from(dedupTokens.values()),
    components: Array.from(dedupComps.values()).slice(0, maxComponents),
    scannedFiles: Array.from(new Set(scannedFiles)).sort(),
  };
}

// Locator only. A match is a starting point for inspection, never proof of product behavior.
export function locateProductTerms(root        , terms         ) {
  if (
    !Array.isArray(terms) ||
    !terms.length ||
    terms.length > 8 ||
    terms.some(
      (t) => typeof t !== 'string' || !/^[\p{L}_][\p{L}\p{N}_. -]{1,55}$/u.test(t) || t.trim().length < 2,
    )
  )
    throw Error('Supply one to eight short names from the brief.');
  const normalize = (s        ) => s.toLowerCase().replace(/[._ -]+/g, '');
  const keys = [...new Set((terms            ).map(normalize))];
  if (keys.some((k) => k.length < 2)) throw Error('Use at least two letters per term.');
  const files = walkWorkspaceFiles(root);
                                                                                                     
  const hits                                                     = [];
  let scanned = 0,
    skipped = 0;
  for (const file of files) {
    const path = relative(root, file).replace(/\\/g, '/');
    if (!/\.(swift|kt|dart|tsx?|jsx?|vue|css|scss|less)$/i.test(path) || /(^|\/)\.|[\x00-\x1f]/.test(path))
      continue;
    const content = safeReadUtf8(file);
    if (content === null || content.includes('\x00')) {
      skipped++;
      continue;
    }
    scanned++;
    const positions = new Map               ();
    const name = normalize(basename(path));
    for (const [i, line] of content.split(/\r?\n/).entries()) {
      if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
      const text = normalize(line);
      keys.forEach((k, term) => {
        if (!text.includes(k)) return;
        const hit        = positions.get(term) ?? { term, line: i + 1, last: i + 1 };
        hit.last = i + 1;
        // These are navigation hints only. Keep the decision and a later
        // assignment near the declaration without sending the source text.
        if (/\b(?:if|guard|unless|when|case|switch)\b|&&|\|\|/.test(line)) hit.condition ??= i + 1;
        if (text.includes(k + '=') && !text.includes(k + '==')) hit.assignment = i + 1;
        positions.set(term, hit);
      });
    }
    const names = keys.filter((k) => name.includes(k)).length;
    if (!positions.size && !names) continue;
    const isTest = /(^|\/)(tests?|fixtures?|mocks?)\/|test(s)?\./i.test(path);
    hits.push({
      path,
      matches: [...positions.values()],
      rank: positions.size * 3 + names * 2 - (isTest ? 3 : 0),
    });
  }
  hits.sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path));
  // Give each matching term and platform a chance before filling by total relevance.
  const selected = new Set                       ();
  for (const [i, k] of keys.entries()) {
    const hit = hits.find(
      (h) => h.matches.some((m) => m.term === i) || normalize(basename(h.path)).includes(k),
    );
    if (hit) selected.add(hit);
  }
  for (const suffix of ['.swift', '.kt', '.dart', '.tsx']) {
    const hit = hits.find((h) => h.path.endsWith(suffix));
    if (hit) selected.add(hit);
  }
  for (const h of hits) {
    if (selected.size >= 12) break;
    selected.add(h);
  }
  const locations = Array.from(selected, (h) => ({
    path: h.path,
    lines: h.matches.map((m) => [
      keys[m.term],
      ...new Set([m.line, m.condition, m.assignment, m.last].filter(Boolean)),
    ]),
  }));
  return {
    scanned,
    skipped,
    walkLimitReached: files.length >= MAX_FILES_WALK,
    omitted: hits.length - locations.length,
    locations,
    scope:
      'Relative paths only. Each lines entry gives a term and up to four line numbers including likely conditions and writes. Inspect later matches as well as definitions. These are lexical hints, not verified behavior. No match does not establish absence.',
  };
}
