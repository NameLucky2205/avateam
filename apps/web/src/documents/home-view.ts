import { t } from '@/i18n';
export * from '@avateam/shared/workflow-home-view';

import type { WorkflowHomeMoney } from '@avateam/shared';
import { amount, compactMoney, PAY_LABELS, type SavedView } from '@avateam/shared/workflow-home-view';
import { caseParts, clientParts, type CaseRow, type ClientRow, type HomeRow } from './home-model';
const VIEWS_KEY = 'avateam.docflow.views';
export function loadViews(): SavedView[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is SavedView => !!item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.filters === 'object') : [];
  } catch { return []; }
}
export function storeViews(views: SavedView[]): void {
  try { localStorage.setItem(VIEWS_KEY, JSON.stringify(views)); } catch { /* приватный режим: вид живёт до перезагрузки */ }
}

export function totalLabel(total: WorkflowHomeMoney, field: 'sum' | 'debt'): string {
  if (!total.currencies?.length) return compactMoney(total[field]);
  const parts = total.currencies.filter(part => part[field] !== 0);
  return (parts.length ? parts : total.currencies).map(part => compactMoney(part[field], part.currency)).join(' · ');
}
export function rowLabel(row: CaseRow | ClientRow, field: 'sum' | 'debt' | 'debtOutside' | 'debtClosed' | 'debtLegacy', compact = false): string {
  const parts = row.type === 'case' ? caseParts(row) : clientParts(row);
  return parts.filter(part => field === 'sum' ? part.sum !== 0 : part[field] >= 0.5)
    .map(part => (compact ? compactMoney : amount)(part[field], part.currency)).join(' · ');
}
export function suggestion(row: HomeRow): string | null {
  if (row.type === 'invoice') return t(PAY_LABELS[row.pay]);
  const waiting = rowLabel(row, 'debt', true);
  if (waiting) return t('ждём {v0}', { v0: waiting });
  if ((row.type === 'case' ? row.pay : row.worst) === 'closed') return t(PAY_LABELS.closed);
  return row.type === 'case' ? row.c.stageName : null;
}
export function debtLabel(total: WorkflowHomeMoney): string {
  return total.debt >= 0.5 || total.currencies?.some(item => item.debt >= 0.5) ? t(' · ждём {v0}', { v0: totalLabel(total, 'debt') }) : '';
}
