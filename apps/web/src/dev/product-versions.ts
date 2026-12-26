// Чистые правила отображения экрана «Версии всех продуктов» и «Страницы версии» (GitLab #393).
import type {
  CadenceMonth,
  ReleaseCadence6m,
  VersionEnvKind,
  VersionKey,
  VersionRatingsSummary,
  VersionRatingValue,
} from '../api/dev-product-versions';
import type { DevTone } from './dev-tones';
import { plural } from './intake-rows';

export const VERSION_PRODUCT_KEY = 'vproduct';
export const VERSION_ID_KEY = 'version';

const VERSION_KEY_RE = /^(deploy|release):[1-9][0-9]*$/;
const DAY_MS = 86_400_000;
const pad2 = (n: number): string => String(n).padStart(2, '0');

export function parseVersionKeyParam(raw: string | null): VersionKey | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return VERSION_KEY_RE.test(trimmed) ? (trimmed as VersionKey) : null;
}

export function envTone(envKind: VersionEnvKind, rollback = false): DevTone {
  if (rollback) return 'danger';
  if (envKind === 'prod') return 'success';
  if (envKind === 'preprod') return 'info';
  if (envKind === 'test') return 'warning';
  return 'neutral';
}

export function envBadgeText(envKind: VersionEnvKind, envLabel: string, rollback = false): string {
  if (rollback) return 'ОТКАТ';
  if (envLabel.trim()) return envLabel;
  if (envKind === 'prod') return 'ПРОД';
  if (envKind === 'preprod') return 'ПРЕДПРОД';
  if (envKind === 'test') return 'ТЕСТ';
  return 'СТЕНД';
}

/** Относительное время выхода сборки: «сегодня», «вчера», «позавчера», «5 дней назад», «2 недели назад». */
export function relativeWhen(iso: string, now: Date = new Date()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  const startNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startThen = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.max(0, Math.round((startNow - startThen) / DAY_MS));
  if (days === 0) return 'сегодня';
  if (days === 1) return 'вчера';
  if (days === 2) return 'позавчера';
  if (days < 14) return `${days} ${plural(days, 'день', 'дня', 'дней')} назад`;
  if (days < 45) {
    const weeks = Math.round(days / 7);
    return `${weeks} ${plural(weeks, 'неделю', 'недели', 'недель')} назад`;
  }
  const months = Math.max(1, Math.round(days / 30));
  return `${months} ${plural(months, 'месяц', 'месяца', 'месяцев')} назад`;
}

/** «11.12.2026 в 16:20» для заголовка страницы версии. */
export function formatDeployedAt(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} в ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** «11.12.2026 16:20» для бокового блока «Об этой сборке». */
export function formatDateTimeCompact(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** «проверено сегодня 13.12 в 21:40». */
export function formatCheckedAt(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return `проверено сегодня ${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} в ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Короткая строка оценок команды для карточек и ячеек таблицы. */
export function ratingsLine(summary: VersionRatingsSummary, compact = false): string {
  if (!summary.total) return 'оценок ещё нет';
  const parts: string[] = [];
  if (summary.ok > 0) {
    parts.push(
      compact || summary.minor > 0 || summary.major > 0
        ? `работает · ${summary.ok}`
        : `работает · ${summary.ok} ${plural(summary.ok, 'оценка', 'оценки', 'оценок')}`,
    );
  }
  if (summary.minor > 0) {
    parts.push(compact ? `мелкие проблемы · ${summary.minor}` : `мелкие проблемы · ${summary.minor}`);
  }
  if (summary.major > 0) {
    parts.push(compact ? `серьёзная · ${summary.major}` : `серьёзная проблема · ${summary.major}`);
  }
  return parts.join(', ');
}

/** «15 выпусков · раз в 12 дней». */
export function cadenceSummary(c: ReleaseCadence6m): string {
  if (!c.total) return 'выпусков за 6 мес. нет';
  const countText = `${c.total} ${plural(c.total, 'выпуск', 'выпуска', 'выпусков')}`;
  if (c.avgIntervalDays == null) return countText;
  return `${countText} · раз в ${c.avgIntervalDays} ${plural(c.avgIntervalDays, 'день', 'дня', 'дней')}`;
}

/** Нормализованные высоты столбиков мини-графика (в px, от 3 до 28). */
export function cadenceBarHeights(months: readonly CadenceMonth[]): number[] {
  const max = Math.max(1, ...months.map((m) => m.count));
  return months.map((m) => (m.count <= 0 ? 3 : Math.max(6, Math.round((m.count / max) * 28))));
}

/** Крупный заголовок версии: числовые версии получают префикс v, хеши коммитов — нет. */
export function heroVersionHeading(version: string): string {
  const trimmed = version.trim();
  if (/^\d+\.\d+/.test(trimmed)) return `v${trimmed}`;
  return trimmed;
}

export function ratingText(rating: VersionRatingValue): string {
  if (rating === 'ok') return 'работает хорошо';
  if (rating === 'minor') return 'мелкая проблема';
  return 'серьёзная проблема';
}

export function ratingTone(rating: VersionRatingValue): DevTone {
  if (rating === 'ok') return 'success';
  if (rating === 'minor') return 'warning';
  return 'danger';
}

/** Разрешаем открывать во внешней ссылке только http(s) URL. */
export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}
