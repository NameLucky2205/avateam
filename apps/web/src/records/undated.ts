// Значок «N без даты» в шапке календаря.
//
// Было (жучок №174, п. 2): календарь сделок показывал «70 без даты», а в
// выгрузке CSV сделок без срока было 69. Разница — не ошибка счёта, а разный
// набор: календарь берёт все записи типа, а список по умолчанию стоит на
// «Активных», и выгрузка повторяет список. Лишней оказалась закрытая
// («Неуспешно») сделка без срока. Человек видел две цифры и не мог понять,
// какая верна.
//
// Стало: значок называет обе — сколько без даты всего и сколько из них
// активных; подсказка объясняет, что считает список, а что календарь.
// «Активная» — то же правило, что у списка (list-model.isOpen).
//
// Чистые функции без Vue — проверяются тестами (undated.test.ts).
import type { RecordRow, StatusRow } from '../api';
import { isOpen, type StatusCarrier } from './list-model';
import { t } from '@/i18n';

function hasDate(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return !Number.isNaN(new Date(raw).getTime());
}

export function undatedBadge(
  rows: readonly (StatusCarrier & Pick<RecordRow, 'dueAt'>)[], statuses: readonly StatusRow[],
): { text: string; title: string } | null {
  const undated = rows.filter((r) => !hasDate(r.dueAt));
  const total = undated.length;
  if (total === 0) return null;
  const open = undated.filter((r) => isOpen(r, statuses)).length;
  if (open === total) {
    return { text: t('{v0} без даты', { v0: total }), title: t('Записей без даты: {v0}, все активные.', { v0: total }) };
  }
  return {
    text: t('{v0} без даты · активных {v1}', { v0: total, v1: open }),
    title: t('Записей без даты: {v0}, из них активных {v1}. ', { v0: total, v1: open })
      + t('Список «Активные» и его выгрузка считают только активные; календарь — все.'),
  };
}
