// Чистые хелперы экрана «Замыслы» (GitLab #399, Figma 461:5596).
import type { DevIdeaItem, IdeaStatus } from '../api/dev-ideas';
import type { DevTone } from './dev-tones';

export type IdeaFilter = 'all' | 'discussing' | 'accepted' | 'postponed' | 'rejected';

export function ideaStatusLabel(status: IdeaStatus): string {
  switch (status) {
    case 'draft': return 'сырое';
    case 'discussing': return 'обсуждаем';
    case 'ready': return 'ждёт решения';
    case 'accepted': return 'делаем';
    case 'postponed': return 'отложено';
    case 'rejected': return 'не делаем';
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
  const abs = Math.abs(n) % 100;
  const mod = abs % 10;
  if (abs >= 11 && abs <= 19) return `${n} голосов`;
  if (mod === 1) return `${n} голос`;
  if (mod >= 2 && mod <= 4) return `${n} голоса`;
  return `${n} голосов`;
}
