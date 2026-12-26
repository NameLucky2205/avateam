// Какие кнопки блока «Действия» показать на записи.
//
// Было (жучок №201, п. 3 жучка №116): у задачи «В работе» оставалась кнопка
// «В работу», у выполненной — «Завершить», в том числе после F5. Кнопки
// отбирались только по условиям показа, а их у типовых кнопок нет. Кнопка,
// которая переводит запись в её же статус, ничего не делает; переход, которого
// нет в графе процесса, сервер отклонит («недоступен по процессу»). Такие
// кнопки не показываем — остаются только допустимые переходы.

import { evaluateConditions, type Conditions, type RecordContext } from './automation/conditions.js';

export interface ButtonRow {
  id: number;
  label: string;
  targetStatusKey: string | null;
  scenarioId: number | null;
  workflowId?: number | null;
  showConditions: unknown;
  [key: string]: unknown;
}

function passesShowConditions(raw: unknown, ctx: RecordContext): boolean {
  const c = raw as Conditions | null;
  if (!c || !Array.isArray(c.items) || !c.items.length) return true;
  // Битые условия кнопку не прячут: лучше лишняя кнопка, чем пропавшее действие.
  try { return evaluateConditions(c, ctx); } catch { return true; }
}

/**
 * @param reachable статусы, достижимые из текущего по графу переходов (с учётом
 *   роли); null — граф для набора статусов не задан, переходы свободные.
 */
export function visibleButtons<T extends ButtonRow>(
  buttons: readonly T[],
  ctx: RecordContext,
  reachable: ReadonlySet<string> | null,
): T[] {
  return buttons.filter((b) => {
    if (!passesShowConditions(b.showConditions, ctx)) return false;
    const target = b.targetStatusKey;
    if (!target) return true;
    // Переход в свой же статус без сценария и автоматизации — пустое действие.
    if (target === ctx.status && b.scenarioId == null && b.workflowId == null) return false;
    if (target !== ctx.status && reachable && !reachable.has(target)) return false;
    return true;
  });
}
