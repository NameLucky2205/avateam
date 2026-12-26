import { computed, ref } from 'vue';
import { t } from '@/i18n';

export type TaskViewScope = { mode: 'mine' | 'all' | 'created' | 'watching' } | { mode: 'user'; userId: number };
export interface TaskScopeRequest { taskScope?: 'mine' | 'all' | 'user' | 'created' | 'watching'; taskUserId?: number; }

// Расширенный просмотр — осознанный выбор на время работы. При новом входе
// приложение начинает с умолчаний раздела, а не с сохранённого выбора.
//
// Умолчание своё у каждой области. В «Задачах», календаре и обзоре — мои
// задачи. На досках «Разработки» — все задачи доски: там планируют работу
// команды, и срез «мои» прятал задачи коллег (жучки №76, №78). Выбор в одной
// области не меняет другую. Сервер без taskScope на досках берёт то же «все»
// (boardTaskScopeDefault, GitLab #148) — числа экрана, API и MCP совпадают.
export type TaskScopeArea = 'default' | 'dev';
const AREA_DEFAULTS: Readonly<Record<TaskScopeArea, TaskViewScope>> = { default: { mode: 'mine' }, dev: { mode: 'all' } };
const selections = ref<Record<TaskScopeArea, TaskViewScope>>({ ...AREA_DEFAULTS });
const area = ref<TaskScopeArea>('default');
const selection = computed<TaskViewScope>({
  get: () => selections.value[area.value],
  set: (value) => { selections.value = { ...selections.value, [area.value]: value }; },
});
export const taskViewScope = computed(() => selection.value);

/** Раздел сменился — запросы и переключатель берут срез его области. */
export function setTaskScopeArea(next: TaskScopeArea): void {
  area.value = next;
}
export const taskScopeKey = computed(() => selection.value.mode === 'user'
  ? `user:${selection.value.userId}` : selection.value.mode);

export function setTaskViewScope(value: TaskViewScope): void {
  if (!['mine', 'all', 'user', 'created', 'watching'].includes(value.mode) || (value.mode === 'user'
    && (!Number.isSafeInteger(value.userId) || value.userId <= 0))) {
    throw new Error(t('Выберите исполнителя'));
  }
  selection.value = { ...value };
}
/** Сброс к умолчанию: текущей области или (при смене пользователя) всех. */
export function resetTaskViewScope(all = false): void {
  if (all) { selections.value = { ...AREA_DEFAULTS }; return; }
  const fallback = AREA_DEFAULTS[area.value];
  if (selection.value.mode !== fallback.mode) selection.value = { ...fallback };
}
export function taskScopeParams(): TaskScopeRequest {
  const value = selection.value;
  return value.mode === 'user'
    ? { taskScope: 'user', taskUserId: value.userId } : { taskScope: value.mode };
}
export function taskScopeQuery(): string {
  return new URLSearchParams(Object.entries(taskScopeParams()).map(([key, value]) => [key, String(value)])).toString();
}
