// Аватарки-кружки с инициалами и пастельные бейджи тегов — как в Weeek.
// Цвет детерминирован от строки: один человек и один тег всегда одного цвета.
import type { AvatarTone } from '@/components/ui/avatar';

const AVATAR_COLORS = [
  'oklch(0.55 0.15 25)', 'oklch(0.55 0.13 60)', 'oklch(0.52 0.12 150)',
  'oklch(0.52 0.11 200)', 'oklch(0.52 0.15 260)', 'oklch(0.52 0.16 300)',
  'oklch(0.55 0.16 340)', 'oklch(0.52 0.11 110)',
];
/** Тот же порядок оттенков в палитре темы: красный, янтарный, зелёный, бирюзовый, синий, фиолетовый, розовый, оливковый. */
const AVATAR_TONES: readonly AvatarTone[] = [6, 3, 2, 5, 1, 7, 4, 8];
/** У тегов последний оттенок прежний, серо-синий: перекрашивать их незачем. */
const TAG_COLORS = [...AVATAR_COLORS.slice(0, -1), 'oklch(0.45 0.05 260)'];

function hashOf(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Плотный цвет кружка под белые буквы — на карточке доски; там же точки и значки проектов. */
export function avatarColor(name: string): string {
  return AVATAR_COLORS[hashOf(name) % AVATAR_COLORS.length]!;
}

/** Светлый тон того же оттенка, что и avatarColor: человек одного цвета на всех экранах. */
export function avatarTone(name: string): AvatarTone {
  return AVATAR_TONES[hashOf(name) % AVATAR_TONES.length]!;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '?';
  const second = parts[1]?.[0] ?? '';
  return (first + second).toUpperCase();
}

/** Инициалы-иконка доски или проекта, как цветные квадратики Weeek: знаки препинания в имени пропускаем. */
export function boardBadge(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => /[а-яёa-z0-9]/i.test(w[0] ?? ''));
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

/** Пастельный бейдж тега: мягкий фон и контрастный (>= 5.5:1 Light/Dark/HC) текст того же тона. */
export function tagStyle(tag: string): Record<string, string> {
  const c = TAG_COLORS[hashOf(tag) % TAG_COLORS.length]!;
  return {
    backgroundColor: `color-mix(in oklab, ${c} 14%, var(--background))`,
    color: `color-mix(in oklab, ${c} 55%, var(--foreground))`,
  };
}
