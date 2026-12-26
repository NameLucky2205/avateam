import type { MailScope } from './model.js';

/**
 * Условие принадлежности письма выбранному ящику (без ведущего AND; пустая
 * строка = фильтра нет). Кроме прямой привязки imap_account_id учитываем адрес:
 * письма, принятые/отправленные до появления привязки, иначе выпали бы из
 * списка навсегда, а при переподключении ящика привязка обнуляется (FK SET NULL).
 */
export function scopeCond(params: unknown[], scope: MailScope, alias = 'm'): string {
  if (scope.kind === 'all') return '';

  if (scope.kind === 'unassigned') {
    // «Без ящика» = нет привязки И ни один из адресов сотрудника не подходит.
    // Без второго условия письмо считалось бы дважды: и в ящике, и здесь.
    if (scope.emails.length === 0) return `${alias}.imap_account_id IS NULL`;
    params.push(scope.emails);
    const listIdx = params.length;
    return `(${alias}.imap_account_id IS NULL AND NOT ${addressMatch(alias, `$${listIdx}`)})`;
  }

  params.push(scope.id);
  const idIdx = params.length;
  params.push([scope.email]);
  const listIdx = params.length;
  return `(${alias}.imap_account_id = $${idIdx}
           OR (${alias}.imap_account_id IS NULL AND ${addressMatch(alias, `$${listIdx}`)}))`;
}

/**
 * Совпадение письма с набором адресов ящиков: снимок источника, отправитель у
 * исходящих, любой из получателей у входящих. Вынесено отдельно, чтобы предикаты
 * «ящик» и «без ящика» не разъезжались — они обязаны быть строго дополняющими.
 */
function addressMatch(alias: string, listParam: string): string {
  // COALESCE обязателен: у письма без source_address сравнение даёт NULL, а NOT NULL
  // — снова NULL, и письмо выпало бы из «Без ящика», то есть исчезло бы совсем.
  return `COALESCE(
    lower(${alias}.source_address) = ANY(${listParam})
    OR (${alias}.direction = 'out' AND lower(${alias}.from_email) = ANY(${listParam}))
    OR (${alias}.direction = 'in' AND (
         EXISTS (SELECT 1 FROM jsonb_array_elements(${alias}.to_addrs) t WHERE lower(t->>'email') = ANY(${listParam}))
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(${alias}.cc_addrs) c WHERE lower(c->>'email') = ANY(${listParam}))
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(${alias}.bcc_addrs) b WHERE lower(b->>'email') = ANY(${listParam}))
    ))
  , FALSE)`;
}

