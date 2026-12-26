// Расчёт контраста по настоящим цветам темы: переменные берутся из index.css,
// заливка — из класса метки. Нужен тестам вида, в приложение не входит.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { t } from '@/i18n';

export type Rgb = readonly [number, number, number];
export type ThemeName = 'light' | 'dark';

const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Переменные всех блоков верхнего уровня с таким селектором. */
function readVars(selector: RegExp): Map<string, string> {
  const out = new Map<string, string>();
  for (const block of css.matchAll(selector)) {
    for (const line of block[1]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out.set(line[1]!, line[2]!.trim());
  }
  return out;
}
const light = readVars(/^(?::root|@theme inline|@theme)\s*\{([^}]*)\}/gm);
const THEMES: Record<ThemeName, Map<string, string>> = {
  light,
  dark: new Map([...light, ...readVars(/^\.dark\s*\{([^}]*)\}/gm)]),
};

function hex(name: string, theme: ThemeName): Rgb {
  let value = `var(${name})`;
  for (let ref = value.match(/^var\((--[\w-]+)\)$/); ref; ref = value.match(/^var\((--[\w-]+)\)$/)) {
    const next = THEMES[theme].get(ref[1]!);
    if (next === undefined) throw new Error(t('Нет переменной {v0} в теме {v1}', { v0: ref[1], v1: theme }));
    value = next;
  }
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(t('{v0} — не цвет вида #rrggbb: {v1}', { v0: name, v1: value }));
  return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255) as unknown as Rgb;
}

const toLinear = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const toGamma = (x: number): number => {
  const v = Math.min(1, Math.max(0, x));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
};

function toOklab(color: Rgb): Rgb {
  const [r, g, b] = color.map(toLinear) as unknown as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToRgb([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const blend = (top: Rgb, share: number, under: Rgb): Rgb =>
  top.map((v, i) => v * share + under[i]! * (1 - share)) as unknown as Rgb;

export function contrast(one: Rgb, two: Rgb): number {
  const [hi, lo] = [one, two].map((c) => {
    const [r, g, b] = c.map(toLinear) as unknown as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }).sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Имя класса Tailwind → переменная темы: bg-status-danger-bg, text-[var(--x)]. */
function classColor(value: string, theme: ThemeName): Rgb {
  const mix = value.match(/^\[color-mix\(in_oklab,var\((--[\w-]+)\)_(\d+)%,var\((--[\w-]+)\)\)\]$/);
  if (mix) return oklabToRgb(blend(toOklab(hex(mix[1]!, theme)), Number(mix[2]) / 100, toOklab(hex(mix[3]!, theme))));
  const raw = value.match(/^\[var\((--[\w-]+)\)\]$/);
  return hex(raw ? raw[1]! : `--color-${value}`, theme);
}

/** Фон и текст набора классов в этой теме; dark: перекрывает основной класс. */
export function toneColors(classes: string, theme: ThemeName): { bg: Rgb; text: Rgb } {
  const pick = (prefix: string): Rgb => {
    const all = classes.split(' ');
    const own = theme === 'dark' ? all.find((c) => c.startsWith(`dark:${prefix}`)) : undefined;
    const found = own?.slice('dark:'.length) ?? all.find((c) => c.startsWith(prefix));
    if (!found) throw new Error(t('Нет класса {v0}* в «{v1}»', { v0: prefix, v1: classes }));
    return classColor(found.slice(prefix.length), theme);
  };
  return { bg: pick('bg-'), text: pick('text-') };
}

/** Фон строки списка: обычная, выбранная (bg-primary/5), под указателем (bg-accent/50). */
export function rowBackgrounds(theme: ThemeName): Record<'обычная' | 'выбранная' | 'под указателем', Rgb> {
  const card = hex('--card', theme);
  return {
    обычная: card,
    выбранная: blend(hex('--primary', theme), 0.05, card),
    'под указателем': blend(hex('--accent', theme), 0.5, card),
  };
}
