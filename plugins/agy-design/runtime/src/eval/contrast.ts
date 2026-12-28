export interface RgbaColor {
  readonly r: number; // 0..255
  readonly g: number; // 0..255
  readonly b: number; // 0..255
  readonly a: number; // 0..1
}

export interface ContrastEvaluation {
  readonly wcagRatio: number;
  readonly passesAA: boolean;
  readonly passesAALarge: boolean;
  readonly passesAAA: boolean;
  readonly apcaLc: number;
  readonly apcaAbsLc: number;
  readonly passesApcaBody: boolean;
  readonly passesApcaLarge: boolean;
}

const NAMED_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  transparent: '#00000000',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  navy: '#000080',
  teal: '#008080',
  orange: '#ffa500',
  yellow: '#ffff00',
  purple: '#800080',
  slate: '#708090',
};

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampAlpha(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): { r: number; g: number; b: number } {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const s = Math.max(0, Math.min(1, sPct / 100));
  const l = Math.max(0, Math.min(1, lPct / 100));

  if (s === 0) {
    const v = clampByte(l * 255);
    return { r: v, g: v, b: v };
  }

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (tIn: number): number => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  return {
    r: clampByte(hue2rgb(h + 1 / 3) * 255),
    g: clampByte(hue2rgb(h) * 255),
    b: clampByte(hue2rgb(h - 1 / 3) * 255),
  };
}

export function parseCssColor(input: string): RgbaColor | null {
  const raw = input.trim().toLowerCase();
  if (!raw) return null;

  const named = NAMED_COLORS[raw];
  const str = named ?? raw;

  // Hex formats: #rgb, #rgba, #rrggbb, #rrggbbaa
  if (str.startsWith('#')) {
    const hex = str.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt((hex[0] ?? '0') + (hex[0] ?? '0'), 16);
      const g = parseInt((hex[1] ?? '0') + (hex[1] ?? '0'), 16);
      const b = parseInt((hex[2] ?? '0') + (hex[2] ?? '0'), 16);
      const a = hex.length === 4 ? parseInt((hex[3] ?? 'f') + (hex[3] ?? 'f'), 16) / 255 : 1;
      if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || Number.isNaN(a)) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || Number.isNaN(a)) return null;
      return { r, g, b, a };
    }
    return null;
  }

  // rgb() / rgba() (comma or space separated)
  const rgbMatch =
    /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(
      str,
    );
  if (rgbMatch) {
    const parseCh = (v: string): number =>
      v.endsWith('%') ? (parseFloat(v) / 100) * 255 : parseFloat(v);
    const parseA = (v: string | undefined): number => {
      if (v === undefined) return 1;
      return v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v);
    };
    return {
      r: clampByte(parseCh(rgbMatch[1] ?? '0')),
      g: clampByte(parseCh(rgbMatch[2] ?? '0')),
      b: clampByte(parseCh(rgbMatch[3] ?? '0')),
      a: clampAlpha(parseA(rgbMatch[4])),
    };
  }

  // hsl() / hsla()
  const hslMatch =
    /^hsla?\(\s*(-?[0-9.]+)(?:deg)?\s*[,\s]\s*([0-9.]+)%\s*[,\s]\s*([0-9.]+)%(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(
      str,
    );
  if (hslMatch) {
    const rgb = hslToRgb(
      parseFloat(hslMatch[1] ?? '0'),
      parseFloat(hslMatch[2] ?? '0'),
      parseFloat(hslMatch[3] ?? '0'),
    );
    const aRaw = hslMatch[4];
    const a = aRaw === undefined ? 1 : aRaw.endsWith('%') ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: clampAlpha(a) };
  }

  return null;
}

/**
 * Porter-Duff source-over compositing of `fg` over `bg`.
 */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const alpha = fg.a + bg.a * (1 - fg.a);
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: clampByte((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / alpha),
    g: clampByte((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / alpha),
    b: clampByte((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / alpha),
    a: clampAlpha(alpha),
  };
}

/**
 * WCAG 2.2 relative luminance (IEC 61966-2-1 sRGB transfer).
 */
export function wcagRelativeLuminance(color: RgbaColor): number {
  const linearize = (ch: number): number => {
    const s = ch / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(color.r) + 0.7152 * linearize(color.g) + 0.0722 * linearize(color.b);
}

/**
 * WCAG 2.2 contrast ratio in [1, 21]. Composites semi-transparent fg over bg first.
 */
export function wcagContrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  const opaqueBg = bg.a < 1 ? compositeOver(bg, { r: 255, g: 255, b: 255, a: 1 }) : bg;
  const effFg = fg.a < 1 ? compositeOver(fg, opaqueBg) : fg;
  const l1 = wcagRelativeLuminance(effFg);
  const l2 = wcagRelativeLuminance(opaqueBg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * APCA-W3 0.0.98G-4g lightness contrast (Lc) in approximately [-108, +106].
 * Positive Lc = dark text on light background; Negative Lc = light text on dark background.
 */
export function apcaContrastLc(fg: RgbaColor, bg: RgbaColor): number {
  const opaqueBg = bg.a < 1 ? compositeOver(bg, { r: 255, g: 255, b: 255, a: 1 }) : bg;
  const effFg = fg.a < 1 ? compositeOver(fg, opaqueBg) : fg;

  const mainTRC = 2.4;
  const sRco = 0.2126729;
  const sGco = 0.7151522;
  const sBco = 0.072175;

  const yOf = (c: RgbaColor): number =>
    sRco * Math.pow(c.r / 255, mainTRC) +
    sGco * Math.pow(c.g / 255, mainTRC) +
    sBco * Math.pow(c.b / 255, mainTRC);

  const blkThrs = 0.022;
  const blkClmp = 1.414;
  const softClamp = (y: number): number => (y > blkThrs ? y : y + Math.pow(blkThrs - y, blkClmp));

  const yTxt = softClamp(yOf(effFg));
  const yBg = softClamp(yOf(opaqueBg));

  if (Math.abs(yBg - yTxt) < 0.0005) return 0;

  const normBG = 0.56;
  const normTXT = 0.57;
  const revTXT = 0.62;
  const revBG = 0.65;
  const scaleBoW = 1.14;
  const scaleWoB = 1.14;
  const loBoWoffset = 0.027;
  const loWoBoffset = 0.027;
  const loClip = 0.1;

  let sapc = 0;
  let outputContrast = 0;

  if (yBg > yTxt) {
    // Dark text on light background (BoW)
    sapc = (Math.pow(yBg, normBG) - Math.pow(yTxt, normTXT)) * scaleBoW;
    outputContrast = sapc < loClip ? 0 : sapc - loBoWoffset;
  } else {
    // Light text on dark background (WoB)
    sapc = (Math.pow(yBg, revBG) - Math.pow(yTxt, revTXT)) * scaleWoB;
    outputContrast = sapc > -loClip ? 0 : sapc + loWoBoffset;
  }

  return Math.round(outputContrast * 1000) / 10;
}

export function evaluateContrast(fg: RgbaColor, bg: RgbaColor): ContrastEvaluation {
  const wcagRatio = Math.round(wcagContrastRatio(fg, bg) * 100) / 100;
  const apcaLc = apcaContrastLc(fg, bg);
  const apcaAbsLc = Math.abs(apcaLc);

  return {
    wcagRatio,
    passesAA: wcagRatio >= 4.5,
    passesAALarge: wcagRatio >= 3.0,
    passesAAA: wcagRatio >= 7.0,
    apcaLc,
    apcaAbsLc,
    passesApcaBody: apcaAbsLc >= 60,
    passesApcaLarge: apcaAbsLc >= 45,
  };
}
