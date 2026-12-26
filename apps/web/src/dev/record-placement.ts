/*
 * Какое размещение задачи показывать в карточке «Разработки».
 *
 * Было: карточка показывала первичное размещение всегда. Задача, лежащая и на
 * «Релиз версии 3.3.0 - Dogma», и на «Релиз версии X.X.X», открытая с доски
 * X.X.X, утверждала, что она на Dogma.
 * Стало: открыли с доски (в адресе #…&board=<id>) и задача на ней есть —
 * показываем место на этой доске; иначе первичное. Все доски задачи — списком
 * под полем (GitLab #337; раньше — подсказкой «ещё на N досках»).
 * Почему: жучок №79 (задача №60672, 16.10.2026).
 */
import type { RecordLocation } from '../api';
import { readHash } from '../records/view-hash';

export interface Placement {
  /** Размещение, которое показывает «Доска и колонка»; null — задача не на доске. */
  current: RecordLocation | null;
  /** Остальные доски задачи — для подсказки. */
  others: RecordLocation[];
}

/** Выбрать размещение: открытая доска → первичное → первое по порядку сервера. */
export function pickPlacement(locations: readonly RecordLocation[], contextBoardId: number | null): Placement {
  const current = (contextBoardId != null ? locations.find((l) => l.boardId === contextBoardId) : undefined)
    ?? locations.find((l) => l.isPrimary)
    ?? locations[0]
    ?? null;
  return { current, others: current ? locations.filter((l) => l !== current) : [] };
}

/**
 * Все размещения задачи для списка «Доски · N»: главное первым, остальные в
 * порядке сервера.
 *
 * Было: карточка показывала одно размещение, остальные прятались под «ещё на N
 * досках» — человек не видел, что задача лежит и в релизной доске (GitLab #337).
 * Почему главное первым: им управляется статус, с него и начинают читать.
 */
export function orderedPlacements(locations: readonly RecordLocation[]): RecordLocation[] {
  return [...locations].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

/** «Проект › Доска › Колонка» — строка списка размещений. */
export function placementTitle(l: RecordLocation): string {
  return [l.projectName, l.boardName, l.columnName].filter(Boolean).join(' › ');
}

/** Доска из адреса (#view=dev&board=<id>), которую сейчас открыла «Разработка». */
export function boardFromHash(): number | null {
  const raw = readHash('board');
  return raw && /^\d+$/.test(raw) ? Number(raw) : null;
}
