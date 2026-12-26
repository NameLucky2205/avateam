// Поля метамодели, которые повторяют системные даты записи.
//
// Было (жучки №154, №153): у проекта в карточке два поля «Срок» — системный
// срок (08.03.2027) и поле «Срок» из Planfix (пусто, «—»), у договора рядом
// «Старт/Срок» и «Начало/Окончание». Человек не понимал, какое из двух —
// настоящее. Системные даты главные: по ним считаются просрочка, «Сегодня» и
// диаграмма. Поле-двойник в сводке показываем, только если в нём своя дата.

/** Ключ поля метамодели → системная дата, которую оно повторяет. */
const DATE_TWINS: Readonly<Record<string, 'startAt' | 'dueAt'>> = { start: 'startAt', end: 'dueAt' };

function dayKey(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (plain) return `${plain[1]}-${plain[2]}-${plain[3]}`;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Поле лишнее в сводке карточки: это дата-двойник системной, и она пуста
 * или совпадает с системной по дню. Отличающаяся дата остаётся на виду —
 * расхождение человек должен видеть.
 */
export function isRedundantDateTwin(
  field: { key: string; type: string },
  record: { data?: Record<string, unknown> | null; startAt: string | null; dueAt: string | null },
): boolean {
  const system = DATE_TWINS[field.key];
  if (!system || (field.type !== 'date' && field.type !== 'datetime')) return false;
  const own = dayKey(record.data?.[field.key]);
  if (own == null) return true;
  return own === dayKey(record[system]);
}
