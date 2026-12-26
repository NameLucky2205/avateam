// Наблюдатели записи в карточке.
//
// Жучок №113 (и предложение №182): поставить наблюдателя было негде — QA
// писал имена в пользовательское поле «Пользователи». Роль в модели есть
// (record_assignees.role = 'auditor'): наблюдатель видит запись, получает
// уведомления о статусе и комментариях и ничего в ней не меняет.
//
// Себя и тех, кто уже на записи, наблюдателем не предлагаем: сервер всё равно
// откажет (apps/api/src/record-roles.ts) — себя потом не снять, а исполнитель
// потерял бы право менять свою задачу.

export interface RolePerson {
  id: number;
  role?: string;
}

/** Наблюдатели записи. */
export function observersOf<T extends RolePerson>(people: readonly T[]): T[] {
  return people.filter((p) => p.role === 'auditor');
}

/** Кого не предлагать в выборе наблюдателя: всех на записи и меня. */
export function observerExclude(people: readonly RolePerson[], meId: number | null | undefined): number[] {
  const ids = people.map((p) => p.id);
  return meId != null && !ids.includes(meId) ? [...ids, meId] : ids;
}
