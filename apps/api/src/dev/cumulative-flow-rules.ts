import { zonedParts } from '@avateam/shared';

export const FLOW_STAGES = ['done', 'cancelled', 'review', 'active', 'waiting', 'backlog', 'unknown'] as const;
export type FlowStage = typeof FLOW_STAGES[number];
export interface FlowEvent { recordId: number; at: string; stage: string | null; id?: number }
export interface FlowLocation { recordId: number; stage: string; addedAt: string }
export interface CumulativeFlowPoint { date: string; counts: Record<FlowStage, number>; total: number }

function dayOf(instant: Date, timeZone: string): string {
  const p = zonedParts(instant, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
function stageOf(stage: string): FlowStage { return FLOW_STAGES.includes(stage as FlowStage) ? stage as FlowStage : 'unknown'; }

/** Срезы на конец календарного дня. Снятая с доски карточка перестаёт входить в сумму. */
export function buildCumulativeFlow(
  events: readonly FlowEvent[], locations: readonly FlowLocation[], dates: readonly string[], timeZone: string, now: Date,
): CumulativeFlowPoint[] {
  const known = new Set(events.map((event) => event.recordId));
  const latest = new Map<number, FlowEvent>();
  for (const event of events) {
    const previous = latest.get(event.recordId);
    if (!previous || Date.parse(event.at) >= Date.parse(previous.at)) latest.set(event.recordId, event);
  }
  const changes: FlowEvent[] = [...events];
  for (const location of locations) {
    // Размещение известно, прежняя колонка — нет. Не выдаём нынешнюю колонку за всю историю.
    if (!known.has(location.recordId)) changes.push({ recordId: location.recordId, at: location.addedAt, stage: 'unknown' });
    else {
      const last = latest.get(location.recordId)!;
      if (last.stage !== location.stage) {
        // Нынешний этап расходится с последним событием: момент старого автопереноса неизвестен.
        const uncertainFrom = Math.min(now.getTime(), Math.max(Date.parse(last.at) + 1, Date.parse(location.addedAt)));
        changes.push({ recordId: location.recordId, at: new Date(uncertainFrom).toISOString(), stage: 'unknown' });
      }
    }
    changes.push({ recordId: location.recordId, at: now.toISOString(), stage: location.stage, id: Number.MAX_SAFE_INTEGER });
  }
  const currentIds = new Set(locations.map((location) => location.recordId));
  for (const recordId of known) {
    if (!currentIds.has(recordId)) changes.push({ recordId, at: now.toISOString(), stage: null, id: Number.MAX_SAFE_INTEGER });
  }
  changes.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id ?? 0) - (b.id ?? 0));
  const state = new Map<number, FlowStage>();
  let index = 0;
  return dates.map((date) => {
    while (index < changes.length && dayOf(new Date(changes[index]!.at), timeZone) <= date) {
      const change = changes[index++]!;
      if (change.stage == null) state.delete(change.recordId);
      else state.set(change.recordId, stageOf(change.stage));
    }
    const counts = Object.fromEntries(FLOW_STAGES.map((stage) => [stage, 0])) as Record<FlowStage, number>;
    for (const stage of state.values()) counts[stage] += 1;
    return { date, counts, total: state.size };
  });
}
