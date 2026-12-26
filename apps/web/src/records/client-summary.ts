/** Сводка по клиенту (GitLab #294) — подписи без сети и без DOM. */
import type { ClientSummary, SummaryFact, SummaryPoint } from '../api';
import { i18n, intlLocale, t } from '@/i18n';

const KIND_LABEL: Record<SummaryFact['kind'], string> = {
  mail: i18n('письмо'), message: i18n('сообщение'), call: i18n('звонок'), comment: i18n('комментарий'), ticket: i18n('обращение'), invoice: i18n('счёт'), record: i18n('запись'),
};

/** «письмо от 20.11.2026 · Запрос КП» — дата всегда с годом. */
export function factLabel(fact: Pick<SummaryFact, 'kind' | 'date' | 'title'> & { direction?: SummaryFact['direction'] }): string {
  const date = fact.date ? new Date(fact.date) : null;
  const when = date && !Number.isNaN(date.getTime())
    ? t(' от {v0}', { v0: date.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' }) }) : '';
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
