// Память предпочтений списка — по КАЖДОМУ типу объекта отдельно: договоры удобно
// смотреть по проектам, задачи по исполнителям, и переключение раздела не должно
// сбрасывать привычку. Содержимое localStorage не считаем доверенным: каждое
// значение проверяем, при мусоре молча берём значение по умолчанию.

import type { GroupAxis, LifePreset } from './list-model';

const PREFIX = 'avateam:records:';

const AXES: readonly GroupAxis[] = ['none', 'project', 'status', 'due', 'assignee', 'team'];
const PRESETS: readonly LifePreset[] = ['open', 'all', 'archive'];

export interface ListPrefs {
  groupBy: GroupAxis | null;   // null — ось не выбирали, работает автоподбор
  preset: LifePreset | null;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // приватный режим/запрет хранилища — просто без памяти
  }
}

export function loadListPrefs(typeKey: string): ListPrefs {
  const axis = read(`${PREFIX}${typeKey}:groupBy`);
  const preset = read(`${PREFIX}${typeKey}:preset`);
  return {
    groupBy: AXES.includes(axis as GroupAxis) ? (axis as GroupAxis) : null,
    preset: PRESETS.includes(preset as LifePreset) ? (preset as LifePreset) : null,
  };
}

export function saveListPref(typeKey: string, field: 'groupBy' | 'preset', value: string): void {
  try {
    localStorage.setItem(`${PREFIX}${typeKey}:${field}`, value);
  } catch {
    // не смогли запомнить — не повод ломать работу списка
  }
}
