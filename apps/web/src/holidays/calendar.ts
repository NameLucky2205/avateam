import type { HolidayPreferences, HolidayTheme } from '@avateam/shared';
import { i18n, t } from '@/i18n';

export const presets = [
  { title: i18n('Новый год'), icon: '🎄', color: '#167e72', effect: 'snow', loader: 'orange', progress: 'candy' },
  { title: i18n('Праздник весны'), icon: '🌷', color: '#cb487b', effect: 'petals', loader: 'symbol', progress: 'accent' },
  { title: i18n('День компании'), icon: '🎉', color: '#3765c9', effect: 'confetti', loader: 'symbol', progress: 'accent' },
  { title: i18n('Свой праздник'), icon: '✨', color: '#b97318', effect: 'symbol', loader: 'symbol', progress: 'accent' },
] as const;

export type Preset = typeof presets[number];

// В январе предлагаем идущий новогодний сезон, в остальные месяцы — ближайший.
export function createTheme(preset: Preset, today: string): HolidayTheme {
  const winter = preset.effect === 'snow';
  const year = Number(today.slice(0, 4)) - (today.slice(5) <= '01-10' ? 1 : 0);
  return {
    id: crypto.randomUUID(), title: preset.effect === 'symbol' ? '' : t(preset.title),
    icon: preset.icon, color: preset.color, effect: preset.effect,
    startDate: winter ? year + '-12-10' : today, endDate: winter ? (year + 1) + '-01-10' : today,
    enabled: winter,
    defaults: {
      mode: 'festive', density: 2, wind: 0, drifts: winter, shake: true,
      badge: '', loader: preset.loader, progress: preset.progress,
    },
  };
}

export function dateRange(theme: HolidayTheme): string {
  const format = (day: string) => day.split('-').reverse().join('.');
  return theme.startDate === theme.endDate ? format(theme.startDate)
    : format(theme.startDate) + ' – ' + format(theme.endDate);
}

export function overlap(theme: HolidayTheme, calendar: HolidayTheme[]): string {
  const other = theme.enabled && calendar.find((item) =>
    item.enabled && item.id !== theme.id && item.startDate <= theme.endDate && theme.startDate <= item.endDate);
  return other
    ? t('Даты пересекаются с праздником «{v0}» ({v1}). Измените даты или отключите одну из тем.', {
        v0: t(other.title),
        v1: dateRange(other),
      })
    : '';
}

export const modes: { key: HolidayPreferences['mode']; label: string }[] = [
  { key: 'festive', label: i18n('Праздничный') },
  { key: 'quiet', label: i18n('Спокойный') },
  { key: 'off', label: i18n('Без украшений') },
];
