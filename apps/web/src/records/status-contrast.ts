const WHITE_INK = '#ffffff';
const DARK_INK = '#111827';
const DEFAULT_BADGE_BG = '#5a6a7f';
const MIN_AA_CONTRAST = 4.5;
const TARGET_WHITE_CONTRAST = 4.6;
// Порог для тёмного текста на светлой заливке: на ярких пастельных/жёлтых/голубых
// плашках (#f0ad4e, #4bacc6) тёмный текст #111827 даёт 6.7–15:1 и сохраняет
// исходный цвет плашки; средние синие/красные (#3d85c6) чуть затемняем под белый текст.
const PREFER_DARK_INK_CONTRAST = 5.0;

function parseHex(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3
    ? clean.split('').map((ch) => ch + ch).join('')
    : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** Относительная яркость по WCAG 2.1 (чистая функция без браузерных зависимостей). */
export function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

/** Коэффициент контрастности WCAG 2.1 между двумя hex-цветами (1..21). */
export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function normalizeHex(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const rgb = parseHex(raw);
  if (!rgb) return null;
  return toHex(rgb[0], rgb[1], rgb[2]);
}

function mixHex(base: string, target: string, ratio: number): string {
  const a = parseHex(base);
  const b = parseHex(target);
  if (!a || !b) return base;
  return toHex(
    a[0] + (b[0] - a[0]) * ratio,
    a[1] + (b[1] - a[1]) * ratio,
    a[2] + (b[2] - a[2]) * ratio,
  );
}

function darkenForWhite(bgHex: string, minRatio = TARGET_WHITE_CONTRAST): string {
  if (contrastRatio(WHITE_INK, bgHex) >= minRatio) return bgHex;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 14; i += 1) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(WHITE_INK, mixHex(bgHex, '#000000', mid)) >= minRatio) hi = mid;
    else lo = mid;
  }
  return mixHex(bgHex, '#000000', hi);
}

/**
 * Пара `{ background, color }` для сплошного бейджа/кнопки статуса с гарантией
 * контраста WCAG 2.2 AA (>= 4.5:1) для любого пользовательского hex-цвета.
 */
export function solidBadgeColors(
  rawColor: string | null | undefined,
  fallbackBg = DEFAULT_BADGE_BG,
): { background: string; color: string } {
  const bg = normalizeHex(rawColor) ?? normalizeHex(fallbackBg) ?? DEFAULT_BADGE_BG;
  if (contrastRatio(WHITE_INK, bg) >= MIN_AA_CONTRAST) {
    return { background: bg, color: WHITE_INK };
  }
  if (contrastRatio(DARK_INK, bg) >= PREFER_DARK_INK_CONTRAST) {
    return { background: bg, color: DARK_INK };
  }
  return { background: darkenForWhite(bg), color: WHITE_INK };
}
