export interface DealRuleInput {
  typeKey: string;
  data: Record<string, unknown>;
  status: { key: string; active?: boolean; outcome?: string | null } | null;
  mode: 'create' | 'update' | 'status';
  /** У старых сделок отсутствие нового поля не мешает исправить несвязанное поле. */
  changedKeys?: readonly string[];
}
export function dealRuleError(input: DealRuleInput): string | null {
  if (input.typeKey !== 'deal') return null;
  const text = (key: string): string => typeof input.data[key] === 'string' ? String(input.data[key]).trim() : '';
  const outcome = input.status?.outcome ?? input.status?.key;
  if (outcome === 'lost' && !text('loss_reason') && (input.mode !== 'update' || input.changedKeys?.includes('loss_reason'))) {
    return 'Укажите причину проигрыша сделки в поле «Причина проигрыша»';
  }
  const active = input.status?.active !== false && outcome !== 'lost' && outcome !== 'won';
  if (active && !text('next_action') && (input.mode !== 'update' || input.changedKeys?.includes('next_action'))) {
    return 'Укажите следующее действие по сделке';
  }
  return null;
}
export function assertDealRules(input: DealRuleInput): void {
  const error = dealRuleError(input);
  if (error) throw Object.assign(new Error(error), { status: 400, code: 'deal_incomplete' });
}
export function dealStagnationDays(since: string | Date, now = new Date()): number {
  const start = new Date(since).getTime();
  return Number.isFinite(start) ? Math.max(0, Math.floor((now.getTime() - start) / 86_400_000)) : 0;
}
