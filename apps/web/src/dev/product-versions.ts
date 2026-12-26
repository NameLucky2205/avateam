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
import { t as tr, tp } from '@/i18n';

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
  if (rollback) return tr('ОТКАТ');
  if (envLabel.trim()) return envLabel;
  if (envKind === 'prod') return tr('ПРОД');
  if (envKind === 'preprod') return tr('ПРЕДПРОД');
  if (envKind === 'test') return tr('ТЕСТ');
  return tr('СТЕНД');
}

/** Относительное время выхода сборки: «сегодня», «вчера», «позавчера», «5 дней назад», «2 недели назад». */
export function relativeWhen(iso: string, now: Date = new Date()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  const startNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startThen = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.max(0, Math.round((startNow - startThen) / DAY_MS));
  if (days === 0) return tr('сегодня');
  if (days === 1) return tr('вчера');
  if (days === 2) return tr('позавчера');
  if (days < 14) return tr('{v0} {v1} назад', { v0: days, v1: tp(days, ['день', 'дня', 'дней'], ['day', 'days']) });
  if (days < 45) {
    const weeks = Math.round(days / 7);
    return tr('{v0} {v1} назад', { v0: weeks, v1: tp(weeks, ['неделю', 'недели', 'недель'], ['week', 'weeks']) });
  }
  const months = Math.max(1, Math.round(days / 30));
  return tr('{v0} {v1} назад', { v0: months, v1: tp(months, ['месяц', 'месяца', 'месяцев'], ['month', 'months']) });
}

/** «11.12.2026 в 16:20» для заголовка страницы версии. */
export function formatDeployedAt(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return tr('{v0}.{v1}.{v2} в {v3}:{v4}', { v0: pad2(d.getDate()), v1: pad2(d.getMonth() + 1), v2: d.getFullYear(), v3: pad2(d.getHours()), v4: pad2(d.getMinutes()) });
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
  return tr('проверено сегодня {v0}.{v1} в {v2}:{v3}', { v0: pad2(d.getDate()), v1: pad2(d.getMonth() + 1), v2: pad2(d.getHours()), v3: pad2(d.getMinutes()) });
}

/** Короткая строка оценок команды для карточек и ячеек таблицы. */
export function ratingsLine(summary: VersionRatingsSummary, compact = false): string {
  if (!summary.total) return tr('оценок ещё нет');
  const parts: string[] = [];
  if (summary.ok > 0) {
    parts.push(
      compact || summary.minor > 0 || summary.major > 0
        ? tr('работает · {v0}', { v0: summary.ok })
        : tr('работает · {v0} {v1}', { v0: summary.ok, v1: tp(summary.ok, ['оценка', 'оценки', 'оценок'], ['rating', 'ratings']) }),
    );
  }
  if (summary.minor > 0) {
    parts.push(compact ? tr('мелкие проблемы · {v0}', { v0: summary.minor }) : tr('мелкие проблемы · {v0}', { v0: summary.minor }));
  }
  if (summary.major > 0) {
    parts.push(compact ? tr('серьёзная · {v0}', { v0: summary.major }) : tr('серьёзная проблема · {v0}', { v0: summary.major }));
  }
  return parts.join(', ');
}

/** «15 выпусков · раз в 12 дней». */
export function cadenceSummary(c: ReleaseCadence6m): string {
  if (!c.total) return tr('выпусков за 6 мес. нет');
  const countText = `${c.total} ${tp(c.total, ['выпуск', 'выпуска', 'выпусков'], ['release', 'releases'])}`;
  if (c.avgIntervalDays == null) return countText;
  return tr('{v0} · раз в {v1} {v2}', { v0: countText, v1: c.avgIntervalDays, v2: tp(c.avgIntervalDays, ['день', 'дня', 'дней'], ['day', 'days']) });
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
  if (rating === 'ok') return tr('работает хорошо');
  if (rating === 'minor') return tr('мелкая проблема');
  return tr('серьёзная проблема');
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
