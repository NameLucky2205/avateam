// Закрыть запись с незавершёнными подзадачами — только осознанно.
//
// Родитель закрывался молча, подзадачи оставались «Новыми»: на боевом таких
// закрытых родителей набралось 12 (жучки №124, №128). Спрашиваем «завершить
// все / отмена»: согласие закрывает подзадачи (подзадачу другого типа — первым
// завершающим статусом её типа), отказ не меняет ничего. Подзадача не
// закрылась (нет прав, процесс не пускает) — родителя не трогаем.
//
// Только для записей других типов. У задач каскад выполняет сервер в транзакции родителя.

import { api } from '../api';
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { openChildren, openChildrenQuestion } from './subtasks';

/** Завершающий статус типа: «Выполнена», если есть, иначе первый неактивный. */
const DONE_KEY = 'done';
function finalKeyOf(statuses: ReadonlyArray<{ key: string; active: boolean }>): string | null {
  const inactive = statuses.filter((st) => !st.active);
  return (inactive.find((st) => st.key === DONE_KEY) ?? inactive[0])?.key ?? null;
}

/** Тост после каскада: сколько подзадач закрыто вместе с записью (GitLab #116). */
export function cascadeToast(count: number): string {
  return `Вместе с записью завершено подзадач: ${count}`;
}

/**
 * true — можно закрывать саму запись (открытых подзадач нет или их закрыли);
 * false — человек передумал или подзадачи закрыть не удалось.
 */
export async function closeOpenChildrenFirst(
  parent: { id: number; objectTypeKey: string }, targetKey: string,
): Promise<boolean> {
  if (parent.objectTypeKey === 'task') return true;
  const open = openChildren(await api.recordChildren(parent.id));
  if (!open.length) return true;
  if (!(await confirmAction(openChildrenQuestion(open), {
    effect: 'Подзадачи перейдут в завершающий статус, затем завершится эта запись.',
    scope: `Эта запись и её незавершённые подзадачи (${open.length}).`,
    undo: 'Статус каждой подзадачи возвращается вручную в её карточке.',
  }))) return false;
  try {
    // Подзадача того же типа идёт тем же переходом, что и родитель; другого
    // типа — его «Выполнена» (или первым завершающим статусом).
    const finalKeys = new Map<string, string | null>([[parent.objectTypeKey, targetKey]]);
    for (const c of open) {
      if (finalKeys.has(c.objectTypeKey)) continue;
      finalKeys.set(c.objectTypeKey, finalKeyOf((await api.objectType(c.objectTypeKey)).statuses));
    }
    // Сначала убеждаемся, что закрыть можно все: иначе часть закрылась бы, а
    // родитель остался открытым — не то, на что соглашались.
    const stuck = open.find((c) => !finalKeys.get(c.objectTypeKey));
    if (stuck) {
      toast.error(`У подзадачи «${stuck.title || `#${stuck.id}`}» нет завершающего статуса — закройте её вручную. Ничего не изменено.`);
      return false;
    }
    // closeChildren: на «завершить вместе» человек согласился — и за подзадачи
    // подзадач тоже; без флага сервер отказал бы такой подзадаче (жучок №226).
    // cascadeFrom: в ленте каждой подзадачи останется «закрыта вместе с
    // #родитель» — иначе там только «сменил статус» от имени человека, который
    // её не открывал (GitLab #116).
    const status = open.map((c) => ({
      id: c.id, statusKey: finalKeys.get(c.objectTypeKey)!, closeChildren: true, cascadeFrom: parent.id,
    }));
    const res = await api.recordsBatch({ status });
    const failed = res.results.filter((r) => !r.ok);
    if (failed.length) {
      toast.error(`Завершено подзадач: ${status.length - failed.length} из ${status.length}; запись оставлена открытой.`, {
        description: failed[0]?.error ?? 'Остальные не закрылись — откройте их и проверьте.',
      });
      return false;
    }
    toast.success(cascadeToast(status.length), {
      description: 'В ленте каждой подзадачи отмечено, что её закрыли вместе с этой записью.',
    });
    return true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось завершить подзадачи');
    return false;
  }
}
