// Мягкая заливка тоном: светлый фон и текст того же тона. Одно место для меток
// (Badge, варианты soft-*) и кружков людей (Avatar).
//
// В тёмной теме фон считается от поверхности карточки: общие --status-*-bg и
// --color-data-*-subtle там почти равны карточке, и метка на ней пропадает.
// Общие переменные не трогаем — ими пользуются другие разделы. Контраст с текстом
// и со строкой закреплён в dev/dev-look.test.ts (GitLab #402).
//
// Классы выписаны целиком: собранное по частям имя Tailwind не увидит.
export const SOFT_TONES = {
  danger: 'bg-status-danger-bg text-status-danger-fg dark:bg-[color-mix(in_oklab,var(--color-danger-icon)_28%,var(--card))]',
  warning: 'bg-status-warning-bg text-status-warning-fg dark:bg-[color-mix(in_oklab,var(--color-warning-icon)_28%,var(--card))]',
  success: 'bg-status-success-bg text-status-success-fg dark:bg-[color-mix(in_oklab,var(--color-success-icon)_28%,var(--card))]',
  info: 'bg-status-info-bg text-status-info-fg dark:bg-[color-mix(in_oklab,var(--color-info-icon)_28%,var(--card))]',
  neutral: 'bg-muted text-muted-foreground dark:bg-[color-mix(in_oklab,var(--muted-foreground)_20%,var(--card))]',
  plain: 'bg-muted text-foreground dark:bg-[color-mix(in_oklab,var(--muted-foreground)_20%,var(--card))]',
  data1: 'bg-[var(--color-data-1-subtle)] text-[var(--color-data-1-text)] dark:bg-[color-mix(in_oklab,var(--color-data-1)_28%,var(--card))]',
  data2: 'bg-[var(--color-data-2-subtle)] text-[var(--color-data-2-text)] dark:bg-[color-mix(in_oklab,var(--color-data-2)_28%,var(--card))]',
  data3: 'bg-[var(--color-data-3-subtle)] text-[var(--color-data-3-text)] dark:bg-[color-mix(in_oklab,var(--color-data-3)_28%,var(--card))]',
  data4: 'bg-[var(--color-data-4-subtle)] text-[var(--color-data-4-text)] dark:bg-[color-mix(in_oklab,var(--color-data-4)_28%,var(--card))]',
  data5: 'bg-[var(--color-data-5-subtle)] text-[var(--color-data-5-text)] dark:bg-[color-mix(in_oklab,var(--color-data-5)_28%,var(--card))]',
  data6: 'bg-[var(--color-data-6-subtle)] text-[var(--color-data-6-text)] dark:bg-[color-mix(in_oklab,var(--color-data-6)_28%,var(--card))]',
  data7: 'bg-[var(--color-data-7-subtle)] text-[var(--color-data-7-text)] dark:bg-[color-mix(in_oklab,var(--color-data-7)_28%,var(--card))]',
  data8: 'bg-[var(--color-data-8-subtle)] text-[var(--color-data-8-text)] dark:bg-[color-mix(in_oklab,var(--color-data-8)_28%,var(--card))]',
} as const;
