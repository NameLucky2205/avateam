import { t } from './i18n/core.js';

/**
 * Готовность задачи к спринту — одно правило для строки «Бэклога» и для числа
 * «готовы к спринту» на «Обзоре проекта» (GitLab #390).
 */
export type BacklogReadinessKey = 'description' | 'estimate' | 'milestone' | 'blockers' | 'acceptance';

export interface BacklogReadinessInput {
  hasDescription: boolean;
  estimate: number | null;
  milestoneId: number | null;
  blockers: number;
  hasAcceptance: boolean;
}

/** Пять условий, с которыми задачу можно брать не глядя. */
export function backlogReadiness(item: BacklogReadinessInput): Array<{ key: BacklogReadinessKey; label: string; ok: boolean }> {
  return [
    { key: 'description', label: t('Описание'), ok: item.hasDescription },
    { key: 'estimate', label: t('Оценка'), ok: item.estimate != null },
    { key: 'milestone', label: t('Веха'), ok: item.milestoneId != null },
    { key: 'blockers', label: t('Нет блокирующих задач'), ok: item.blockers === 0 },
    { key: 'acceptance', label: t('Критерий приёмки'), ok: item.hasAcceptance },
  ];
}

export const isBacklogReady = (item: BacklogReadinessInput): boolean => backlogReadiness(item).every((c) => c.ok);
