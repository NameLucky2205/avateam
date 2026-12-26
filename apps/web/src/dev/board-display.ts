// Настройки отображения доски — шестерёнка, как в Weeek: что показывать на
// карточке. Хранятся у пользователя в браузере: это его удобство просмотра,
// а не свойство доски, и коллег его выбор не касается.
import { reactive, watch } from 'vue';

import type { BoardSort } from './board-cards';

export interface DisplaySettings {
  showDone: boolean;
  showSubtasks: boolean;
  /** Выполненные — в конец колонки, а не вперемешку с работой (жучок №66). */
  doneLast: boolean;
  /** Чем упорядочены карточки: раскладкой мышью, приоритетом или сроком. */
  sort: BoardSort;
  number: boolean;
  assignee: boolean;
  date: boolean;
  overdue: boolean;
  estimate: boolean;
  ttype: boolean;
  priority: boolean;
  tags: boolean;
}

/** Ключи-тумблеры: из них строится меню «Вид». Порядок — не тумблер, у него свой список. */
type ToggleKey = {
  [K in keyof DisplaySettings]: DisplaySettings[K] extends boolean ? K : never
}[keyof DisplaySettings];

const KEY = 'avateam.dev.display';

const DEFAULTS: DisplaySettings = {
  // Умолчание по порядку — прежнее: карточки лежат так, как их разложили
  // мышью. Автосортировка включается сознательно, иначе она «переставила бы
  // доску сама» у всех, кто об этом не просил.
  showDone: true, showSubtasks: true, doneLast: false, sort: 'manual',
  number: true, assignee: true, date: true, overdue: true,
  estimate: true, ttype: true, priority: true, tags: true,
};

function load(): DisplaySettings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<DisplaySettings>) } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

export function useDisplaySettings(): DisplaySettings {
  const state = reactive(load());
  watch(state, () => localStorage.setItem(KEY, JSON.stringify(state)));
  return state;
}

/** Варианты порядка карточек в колонке — человеческими словами. */
export const SORT_OPTIONS: ReadonlyArray<{ value: BoardSort; label: string }> = [
  { value: 'manual', label: 'Как разложил я (перетаскиванием)' },
  { value: 'priority', label: 'Сначала важные' },
  { value: 'due', label: 'Сначала срочные' },
];

export const DISPLAY_GROUPS: ReadonlyArray<{
  title: string;
  items: ReadonlyArray<{ key: ToggleKey; label: string }>;
}> = [
  {
    title: 'Отображение задач',
    items: [
      // Тумблер прячет все закрытые: отменённые тоже не работа, и в «Бэклоге»
      // их тысяча с лишним (жучок №134). Подпись говорит это прямо.
      { key: 'showDone', label: 'Выполненные и отменённые задачи' },
      { key: 'doneLast', label: 'Закрытые — в конец колонки' },
      { key: 'showSubtasks', label: 'Подзадачи' },
    ],
  },
  {
    title: 'Отображение полей',
    items: [
      { key: 'number', label: 'Номер' },
      { key: 'assignee', label: 'Исполнитель' },
      { key: 'date', label: 'Дата' },
      { key: 'overdue', label: 'Просроченность' },
      { key: 'estimate', label: 'Оценка' },
      { key: 'ttype', label: 'Тип' },
      { key: 'priority', label: 'Приоритет' },
      { key: 'tags', label: 'Теги' },
    ],
  },
];
