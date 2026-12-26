/**
 * Раздел настроек «Шаблоны документов» и две его части (жучок №202).
 *
 * Было два пункта рядом — «Шаблоны договоров (Word)» и «Шаблоны документов», —
 * и непонятно, какой из них нужен: человек загружал не туда, а в карточке
 * сделки видел «шаблонов документов нет». Механизмы действительно разные, и
 * объединять их — продуктовое решение; здесь у них один вход и подпись, что
 * из какой части получается. Часть живёт в адресе (`tpl=`), прежний адрес
 * `s=contract-templates` открывает часть «Договоры Word».
 */
import { i18n } from '@/i18n';

export type TemplatePart = 'word' | 'print';

export const TEMPLATE_PARTS: ReadonlyArray<{ key: TemplatePart; label: string; what: string }> = [
  { key: 'word', label: i18n('Договоры Word'),
    what: i18n('Файл .docx от юриста с полями {{…}}: договор формируется во вкладке «Документы» договора и сделки — с номером, датой, суммой прописью и редакциями, а подписанный экземпляр клиента сверяется с ним.') },
  { key: 'print', label: i18n('Печатные формы'),
    what: i18n('Текст с полями записи — КП, акт, письмо: формируется во вкладке «Документы» записи своего типа. Счёт на оплату выставляется в 1С и приходит в ERP загрузкой — его шаблон здесь не нужен.') },
];

/** Прежние ключи подразделов, которые теперь — части раздела «Шаблоны документов». */
const ALIASES: Readonly<Record<string, TemplatePart>> = { 'contract-templates': 'word' };
const PARTS = new Set<string>(TEMPLATE_PARTS.map(part => part.key));

/** Подраздел и часть из адреса: s= и tpl=. Часть бывает только у «Шаблонов документов». */
export function settingsScreenOf(screen: string | null, part: string | null): { screen: string | null; part: TemplatePart | null } {
  const alias = screen && Object.hasOwn(ALIASES, screen) ? ALIASES[screen] : undefined;
  if (alias) return { screen: 'documents', part: alias };
  if (screen !== 'documents') return { screen, part: null };
  return { screen, part: part && PARTS.has(part) ? (part as TemplatePart) : null };
}

/** Часть по умолчанию — договоры Word: из окна сделки зовут добавить шаблон договора. */
export function templatePartOf(raw: string | null): TemplatePart {
  return raw && PARTS.has(raw) ? (raw as TemplatePart) : 'word';
}
