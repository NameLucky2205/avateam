// Чистые хелперы экрана «Замыслы» (GitLab #399, Figma 461:5596).
import type { DevIdeaItem, IdeaStatus } from '../api/dev-ideas';
import type { DevTone } from './dev-tones';
import { t, tp } from '@/i18n';

export type IdeaFilter = 'all' | 'discussing' | 'accepted' | 'postponed' | 'rejected';

export function ideaStatusLabel(status: IdeaStatus): string {
  switch (status) {
    case 'draft': return t('сырое');
    case 'discussing': return t('обсуждаем');
    case 'ready': return t('ждёт решения');
    case 'accepted': return t('делаем');
    case 'postponed': return t('отложено');
    case 'rejected': return t('не делаем');
  }
}

export function ideaStatusTone(status: IdeaStatus): DevTone {
  switch (status) {
    case 'discussing': return 'info';
    case 'ready': return 'warning';
    case 'accepted': return 'success';
    default: return 'neutral';
  }
}

export function matchesIdeaFilter(item: Pick<DevIdeaItem, 'status'>, filter: IdeaFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'discussing') return item.status === 'draft' || item.status === 'discussing' || item.status === 'ready';
  return item.status === filter;
}

export function formatShortIdeaDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}`;
}

export function pluralVotes(n: number): string {
  return `${n} ${tp(n, ['голос', 'голоса', 'голосов'], ['vote', 'votes'])}`;
}
