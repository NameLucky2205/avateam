// Поиск в списке записей — условие для сервера.
//
// Ищем по тому, что человек ВИДИТ в колонке «Название». У договоров там не
// title, а вид договора из данных (см. saleTitle), поэтому «Dallas Lock» и
// «Договор КЭП» не находились вовсе: искали по одному полю, показывали другое.
// Плюс поля, по которым ищут контакт: глобальный поиск их учитывает, а поиск
// раздела — нет, и контакт по его же адресу не находился.
//
// Номер записи виден в колонке «№», но поиск «60740» отвечал «Записей нет»:
// искался только текст (жучок №186). Число ищем и как номер записи, и как
// номер на доске (seq) — под ним задачу знает команда «Разработки».

import type { FilterGroup, FilterItem } from '../api';

const TITLE_SOURCES = ['title', 'data.kind', 'data.subject'] as const;
const CONTACT_SOURCES = ['data.email', 'data.phone', 'data.telegram', 'data.inn', 'data.legal_name', 'data.emails'] as const;
// Номер документа из карточки («№ договора»): «120/26» давал «Записей нет» (GitLab #126).
const NUMBER_SOURCES = ['data.number'] as const;

/** «60740» или «#60740»; длиннее 15 цифр — уже не номер записи. */
const RECORD_NUMBER = /^#?(\d{1,15})$/;

export function listSearchGroup(raw: string): FilterGroup | null {
  const q = raw.trim();
  if (!q) return null;
  const items: FilterItem[] = [...TITLE_SOURCES, ...NUMBER_SOURCES, ...CONTACT_SOURCES]
    .map((field) => ({ field, op: 'contains' as const, value: q }));
  const num = RECORD_NUMBER.exec(q);
  if (num) {
    const n = Number(num[1]);
    items.unshift({ field: 'id', op: 'eq', value: n }, { field: 'seq', op: 'eq', value: n });
  }
  return { logic: 'OR', items };
}
