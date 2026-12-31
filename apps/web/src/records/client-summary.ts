/** Сводка по клиенту (GitLab #294) — подписи без сети и без DOM. */
import { isValidTimezone } from '@avateam/shared';
import type { ClientSummary, SummaryFact, SummaryPoint } from '../api';
import { i18n, intlLocale, t } from '@/i18n';

const KIND_LABEL: Record<SummaryFact['kind'], string> = {
  mail: i18n('письмо'), message: i18n('сообщение'), call: i18n('звонок'), comment: i18n('комментарий'), ticket: i18n('обращение'), invoice: i18n('счёт'), record: i18n('запись'),
};

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function formatFactDate(raw: string | null | undefined, timeZone?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const dateOnly = DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    const [y, m, d] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])];
    const utcDate = new Date(Date.UTC(y, m - 1, d));
    if (utcDate.getUTCFullYear() !== y || utcDate.getUTCMonth() !== m - 1 || utcDate.getUTCDate() !== d) return '';
    return utcDate.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return '';
  const tz = timeZone?.trim();
  return date.toLocaleDateString(intlLocale(), {
    day: '2-digit', month: '2-digit', year: 'numeric',
    ...(tz && isValidTimezone(tz) ? { timeZone: tz } : {}),
  });
}

/** «письмо от 20.11.2026 · Запрос КП» — дата всегда с годом. */
export function factLabel(
  fact: Pick<SummaryFact, 'kind' | 'date' | 'title'> & { direction?: SummaryFact['direction'] },
  timeZone?: string,
): string {
  const formatted = formatFactDate(fact.date, timeZone);
  const when = formatted ? t(' от {v0}', { v0: formatted }) : '';
  const title = fact.title.length > 40 ? `${fact.title.slice(0, 39)}…` : fact.title;
  // Кто говорил — в подписи: обещание клиента и наше обещание читаются по-разному.
  const who = fact.direction === 'out' ? t(' (мы)') : fact.direction === 'in' ? t(' (клиент)') : '';
  return `${t(KIND_LABEL[fact.kind])}${who}${when} · ${title}`;
}

export interface SummarySection { key: 'next' | 'promises' | 'points'; title: string; points: SummaryPoint[] }

/** Разделы в порядке разговора: с чего начать, что обещали, что помнить. Пустые не показываем. */
export function summarySections(summary: Pick<ClientSummary, 'points' | 'promises' | 'nextStep'>): SummarySection[] {
  const all: SummarySection[] = [
    { key: 'next', title: t('Следующий шаг'), points: summary.nextStep ? [summary.nextStep] : [] },
    { key: 'promises', title: t('Обещали клиенту'), points: summary.promises },
    { key: 'points', title: t('На чём остановились'), points: summary.points },
  ];
  return all.filter((s) => s.points.length > 0);
}
