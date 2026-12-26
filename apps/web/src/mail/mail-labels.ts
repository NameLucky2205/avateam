// Чистые хелперы меток/ярлыков и тредов модуля «Почта».
// Без сайд-эффектов и без any — держим логику вне .vue для когезии и тестируемости.
// Стор и компоненты импортируют отсюда отображение меток, цветовые стили,
// сбор messageIds из выбранных тредов и метаданные «куда переместить».

import type {
  MailFolderKey, MailLabel, MailMessage, MailThread,
} from '../api';
import { CARD_BG_DARK, CARD_BG_LIGHT, contrastRatio, PAGE_BG_DARK } from '../color-scheme';
import { isDark } from '../theme';
import { i18n, t } from '@/i18n';

/** Палитра по умолчанию для создания меток (Gmail-подобные мягкие тона). */
export const LABEL_COLORS: readonly string[] = [
  '#ef4444', // red
  '#f97316', // orange
  '#eab308', // amber
  '#22c55e', // green
  '#14b8a6', // teal
  '#3b82f6', // blue
  '#6366f1', // indigo
  '#a855f7', // purple
  '#ec4899', // pink
  '#64748b', // slate
];

/** HEX по умолчанию, если у метки нет валидного цвета. */
const DEFAULT_LABEL_COLOR = '#64748b';

// Поверхности, на которых может лежать мягкий чип метки (карточка, холст,
// выделенная строка списка). Текст обязан проходить WCAG AA (≥ 4.5:1) на каждой.
const LIGHT_SURFACES: readonly string[] = ['#ffffff', CARD_BG_LIGHT, '#e6f1fb'];
const DARK_SURFACES: readonly string[] = [CARD_BG_DARK, PAGE_BG_DARK, '#262f3d'];
const LIGHT_SOFT_ALPHA = 0.12;
const DARK_SOFT_ALPHA = 0.18;
const MIN_SOFT_CONTRAST = 5.0;

/** Валиден ли цвет как #rgb / #rrggbb. */
function isHexColor(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim());
}

/** Нормализованный цвет метки (валидный HEX либо дефолт). */
export function labelColor(label: Pick<MailLabel, 'color'> | null | undefined): string {
  const c = label?.color?.trim();
  return isHexColor(c) ? c : DEFAULT_LABEL_COLOR;
}

/** Разворачивает #rgb → #rrggbb для расчёта яркости. */
function expandHex(hex: string): string {
  const h = hex.replace('#', '');
  if (h.length === 3) {
    const [r, g, b] = [h[0] ?? '0', h[1] ?? '0', h[2] ?? '0'];
    return `${r}${r}${g}${g}${b}${b}`;
  }
  return h;
}

function hexToRgb(hex: string): [number, number, number] {
  const full = expandHex(hex);
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return [h, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hh = ((h % 360) + 360) % 360;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = l - c / 2;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hh < 60) [rn, gn, bn] = [c, x, 0];
  else if (hh < 120) [rn, gn, bn] = [x, c, 0];
  else if (hh < 180) [rn, gn, bn] = [0, c, x];
  else if (hh < 240) [rn, gn, bn] = [0, x, c];
  else if (hh < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  return rgbToHex((rn + m) * 255, (gn + m) * 255, (bn + m) * 255);
}

/** Альфа-композитинг цвета чипа поверх заданной поверхности (source-over). */
export function compositeOver(fgHex: string, alpha: number, surfaceHex: string): string {
  const [fr, fg, fb] = hexToRgb(fgHex);
  const [sr, sg, sb] = hexToRgb(surfaceHex);
  return rgbToHex(
    fr * alpha + sr * (1 - alpha),
    fg * alpha + sg * (1 - alpha),
    fb * alpha + sb * (1 - alpha),
  );
}

function minContrastAgainst(fgHex: string, backgrounds: readonly string[]): number {
  let min = Infinity;
  for (const bg of backgrounds) {
    const ratio = contrastRatio(fgHex, bg);
    if (ratio < min) min = ratio;
  }
  return min;
}

const softStyleCache = new Map<string, { backgroundColor: string; color: string }>();

function computeSoftStyle(hex: string, dark: boolean): { backgroundColor: string; color: string } {
  const normalized = `#${expandHex(hex).toLowerCase()}`;
  const key = `${normalized}:${dark ? 'd' : 'l'}`;
  const cached = softStyleCache.get(key);
  if (cached) return cached;

  const [r, g, b] = hexToRgb(normalized);
  const alpha = dark ? DARK_SOFT_ALPHA : LIGHT_SOFT_ALPHA;
  const surfaces = dark ? DARK_SURFACES : LIGHT_SURFACES;
  const effectiveBgs = surfaces.map((s) => compositeOver(normalized, alpha, s));
  const [h, s, l] = rgbToHsl(r, g, b);

  let textColor: string;
  if (dark) {
    // В тёмной теме осветляем оттенок до высококонтрастной пастели (L ≥ 78%).
    const targetSat = Math.min(s, 0.92);
    const startL = Math.max(l, 0.78);
    let candidate = hslToHex(h, targetSat, startL);
    if (minContrastAgainst(candidate, effectiveBgs) < MIN_SOFT_CONTRAST) {
      let lo = startL;
      let hi = 0.98;
      for (let i = 0; i < 14; i += 1) {
        const mid = (lo + hi) / 2;
        if (minContrastAgainst(hslToHex(h, targetSat, mid), effectiveBgs) >= MIN_SOFT_CONTRAST) hi = mid;
        else lo = mid;
      }
      candidate = hslToHex(h, targetSat, hi);
    }
    textColor = minContrastAgainst(candidate, effectiveBgs) >= 4.5 ? candidate : '#f8fafc';
  } else {
    // В светлой теме затемняем оттенок с сохранением насыщенности до гарантированного AA.
    const targetSat = Math.min(1, s * 1.05);
    const startL = Math.min(l, 0.42);
    let candidate = hslToHex(h, targetSat, startL);
    if (minContrastAgainst(candidate, effectiveBgs) < MIN_SOFT_CONTRAST) {
      let lo = 0.06;
      let hi = startL;
      for (let i = 0; i < 14; i += 1) {
        const mid = (lo + hi) / 2;
        if (minContrastAgainst(hslToHex(h, targetSat, mid), effectiveBgs) >= MIN_SOFT_CONTRAST) lo = mid;
        else hi = mid;
      }
      candidate = hslToHex(h, targetSat, lo);
    }
    textColor = minContrastAgainst(candidate, effectiveBgs) >= 4.5 ? candidate : '#0f172a';
  }

  const style = {
    backgroundColor: `rgba(${r}, ${g}, ${b}, ${alpha})`,
    color: textColor,
  };
  softStyleCache.set(key, style);
  return style;
}

/**
 * Контрастный цвет текста (чёрный/белый) для фона-метки по WCAG 2.1.
 */
export function labelTextColor(color: string): string {
  const hex = `#${expandHex(isHexColor(color) ? color : DEFAULT_LABEL_COLOR)}`;
  return contrastRatio('#ffffff', hex) >= contrastRatio('#1f2937', hex) ? '#ffffff' : '#1f2937';
}

/** Инлайн-стиль чипа-метки (насыщенный фон + контрастный текст). */
export function labelChipStyle(label: Pick<MailLabel, 'color'>): Record<string, string> {
  const bg = labelColor(label);
  return { backgroundColor: bg, color: labelTextColor(bg) };
}

/**
 * Инлайн-стиль «мягкого» чипа метки (полупрозрачный фон + контрастный текст).
 * Реактивно подстраивается под светлую и тёмную тему (WCAG AA ≥ 4.5:1).
 */
export function labelSoftStyle(
  label: Pick<MailLabel, 'color'>,
  darkOverride?: boolean,
): Record<string, string> {
  const reactiveDark = isDark.value;
  const dark = darkOverride ?? (
    reactiveDark
    || (typeof document !== 'undefined'
      && document.documentElement.classList.contains('dark')
      && !document.documentElement.classList.contains('hc'))
  );
  const c = labelColor(label);
  return { ...computeSoftStyle(c, dark) };
}

/** Карта меток по id для быстрого резолва labelIds → MailLabel. */
export function labelMap(labels: readonly MailLabel[]): ReadonlyMap<number, MailLabel> {
  return new Map(labels.map((l) => [l.id, l] as const));
}

/** Резолв списка id меток в объекты меток (пропуская неизвестные id). */
export function resolveLabels(
  labelIds: readonly number[] | null | undefined,
  map: ReadonlyMap<number, MailLabel>,
): MailLabel[] {
  if (!labelIds || labelIds.length === 0) return [];
  const out: MailLabel[] = [];
  for (const id of labelIds) {
    const l = map.get(id);
    if (l) out.push(l);
  }
  return out;
}

/** Сбор всех messageIds из набора выбранных тредов (для массовых действий). */
export function collectMessageIds(
  threads: readonly MailThread[],
  selectedThreadIds: ReadonlySet<string>,
): number[] {
  const ids: number[] = [];
  for (const t of threads) {
    if (selectedThreadIds.has(t.threadId)) ids.push(...t.messageIds);
  }
  return ids;
}

/** Целевые папки для перемещения (move) — без виртуальных «избранное»/«черновики». */
export interface MoveTarget {
  key: MailFolderKey;
  label: string;
}

export const MOVE_TARGETS: readonly MoveTarget[] = [
  { key: 'inbox', label: i18n('Входящие') },
  { key: 'archive', label: i18n('Архив') },
  { key: 'spam', label: i18n('Спам') },
  { key: 'trash', label: i18n('Корзина') },
];

/** Доступные цели перемещения, исключая текущую папку треда/письма. */
export function moveTargetsExcept(current: MailFolderKey | null | undefined): MoveTarget[] {
  return MOVE_TARGETS.filter((item) => item.key !== current).map((item) => ({ ...item, label: t(item.label) }));
}

/** Объединённый набор labelIds для набора писем (для отметки «назначено всем/частично»). */
export function commonLabelState(
  messages: readonly Pick<MailMessage, 'labelIds'>[],
  labelId: number,
): 'all' | 'some' | 'none' {
  if (messages.length === 0) return 'none';
  let count = 0;
  for (const m of messages) {
    if (m.labelIds.includes(labelId)) count += 1;
  }
  if (count === 0) return 'none';
  if (count === messages.length) return 'all';
  return 'some';
}
