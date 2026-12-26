// Какой карточкой открыть запись по номеру (прямая ссылка, уведомление).
//
// Было: в разделе «Разработка» любая запись открывалась карточкой задачи
// разработки. Ссылка на обращение со звонком показывала ключ ветки, токены и
// пустую ленту «Пока ничего не происходило» — звонков, писем и сообщений в
// этой карточке нет (прод, 25.11.2026).
//
// Стало: карточка разработки — только для задач. Обращение, контакт, договор
// открываются своей карточкой, а раздел переключается на их тип.

export interface OpenedRecord { objectTypeKey: string; data?: Record<string, unknown> | null; locations?: unknown[] | null }

export type RecordOpenPlan =
  /** Карточка разработки в текущем разделе «Разработка». */
  | { panel: 'dev-section' }
  /** Боковая карточка разработки поверх другого раздела. */
  | { panel: 'development' }
  /** Обычная карточка; keepSection — остаться в текущем разделе (запись не прочитана). */
  | { panel: 'standard'; typeKey: string; keepSection: boolean };

export function recordOpenPlan(input: { inDevSection: boolean; devSectionOpen: boolean; record: OpenedRecord | null }): RecordOpenPlan {
  const { record } = input;
  // Запись не прочиталась: тип неизвестен, остаёмся там, где человек находится.
  if (record == null) return input.inDevSection ? { panel: 'dev-section' } : { panel: 'standard', typeKey: '', keepSection: true };
  const isTask = record.objectTypeKey === 'task';
  if (input.inDevSection && isTask) return { panel: 'dev-section' };
  // У старых задач признак «Разработка» мог не сохраниться: размещение на доске тоже считается.
  const isDevelopmentTask = isTask && (record.data?._dev === true || Boolean(record.locations?.length));
  if (isDevelopmentTask && input.devSectionOpen) return { panel: 'development' };
  return { panel: 'standard', typeKey: record.objectTypeKey, keepSection: false };
}
