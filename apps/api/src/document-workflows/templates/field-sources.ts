// Откуда значение поля договора — словами и ссылкой, куда идти заполнять.
//
// Было (GitLab #120, #122, #123, 19.10.2026): колонка «Откуда» и подсказка у
// пустого поля говорили общими словами. Реквизиты нашей стороны подписаны
// «Настройки → … → Наша сторона», а там нет ни одного поля реквизитов — только
// выбор карточки; «Условия оплаты» — «Карточка договора», а поле живёт в деле
// Документооборота. Перейти к нужному месту из окна было нельзя.
// Стало: у поля — конкретная карточка (с названием и номером) или настройка,
// и ссылка туда; текст подсказки «Не заполнено: …» собирается из этих же слов.

import { CASE_TERMS_SOURCE, TEMPLATES_SETTINGS, templateFieldByKey, templateFieldSource } from '@avateam/shared';
import type { FieldValues } from './field-values.js';

/** Куда вести человека: карточка записи, дело Документооборота или настройки шаблонов. */
export type SourceLink =
  | { readonly kind: 'record'; readonly id: number }
  | { readonly kind: 'case'; readonly id: number }
  | { readonly kind: 'settings' };

export interface SourceContext {
  /** Запись, по которой формируют (договор или сделка). */
  readonly recordId: number;
  readonly counterpartyId: number | null;
  readonly contactId: number | null;
  /** Наша организация из настроек; null — не выбрана. */
  readonly ourParty: { readonly id: number; readonly title: string | null } | null;
}

export interface FieldSource { readonly source: string; readonly link: SourceLink | null }

/** Поля, которые задаются в настройках шаблонов (город, НДС, правило номера). */
const SETTINGS_FIELDS = new Set(['doc.city', 'contract.vat_text', 'doc.number']);

function ourSource(ctx: SourceContext): FieldSource {
  if (!ctx.ourParty) {
    return { source: `${TEMPLATES_SETTINGS} → Наша сторона: выберите карточку нашей организации`, link: { kind: 'settings' } };
  }
  const name = ctx.ourParty.title ? `«${ctx.ourParty.title}» ` : '';
  return { source: `Карточка нашей организации ${name}(#${ctx.ourParty.id})`, link: { kind: 'record', id: ctx.ourParty.id } };
}

function partySource(ctx: SourceContext): FieldSource {
  if (!ctx.counterpartyId) return { source: 'Карточка договора → Контрагент: выберите контрагента', link: { kind: 'record', id: ctx.recordId } };
  return { source: `Карточка контрагента (#${ctx.counterpartyId})`, link: { kind: 'record', id: ctx.counterpartyId } };
}

/** Откуда значение поля шаблона для этой записи. */
export function fieldSourceOf(key: string, ctx: SourceContext): FieldSource {
  if (key === 'contract.payment_terms') {
    return { source: CASE_TERMS_SOURCE.replace('дело', `дело #${ctx.recordId}`), link: { kind: 'case', id: ctx.recordId } };
  }
  if (SETTINGS_FIELDS.has(key)) return { source: templateFieldSource(key), link: { kind: 'settings' } };
  const group = templateFieldByKey(key)?.group;
  if (group === 'our') return ourSource(ctx);
  if (group === 'party') return partySource(ctx);
  if (group === 'contract' || group === 'manager') return { source: templateFieldSource(key), link: { kind: 'record', id: ctx.recordId } };
  if (group === 'contact' && ctx.contactId) return { source: templateFieldSource(key), link: { kind: 'record', id: ctx.contactId } };
  return { source: templateFieldSource(key), link: null };
}

const same = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Подписант, совпадающий с названием организации, — почти наверняка ошибка в
 * карточке: в преамбуле выйдет «в лице ООО «Ромашка»» (GitLab #120, #124 — так
 * и было у QA-контрагента). Формированию не мешает, но предупреждаем.
 */
export function signerWarnings(values: FieldValues, usedKeys: ReadonlySet<string>): string[] {
  const sides = [
    { group: 'party', whose: 'контрагента', where: 'карточке контрагента' },
    { group: 'our', whose: 'нашей организации', where: 'карточке нашей организации' },
  ] as const;
  return sides.flatMap(({ group, whose, where }) => {
    // Подписант без {{…signer}} в шаблоне в договор не попадёт — и предупреждать не о чем.
    if (!usedKeys.has(`${group}.signer`)) return [];
    const signer = values.get(`${group}.signer`);
    if (!same(signer, values.get(`${group}.name`)) && !same(signer, values.get(`${group}.legal_name`))) return [];
    return [`«Подписант ${whose}» совпадает с названием организации — в договоре выйдет «в лице ${signer}». `
      + `Укажите в ${where} должность и ФИО: «генерального директора Иванова Ивана Ивановича, действующего на основании Устава».`];
  });
}
