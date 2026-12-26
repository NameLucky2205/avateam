/**
 * Названия полей для подписей отчётов — по типу записи. Ключ «amount» есть и
 * у сделки («Сумма сделки»), и у договора («Сумма договора»); общая карта по
 * ключу брала название того типа, что загрузился последним, и отчёт по
 * сделкам подписывался «сумма «Сумма договора»» (жучок №141).
 */
export type FieldNames = Map<string, string>;

export function fieldNameMap(types: ReadonlyArray<{ key: string; fields?: ReadonlyArray<{ key: string; name: string }> } | null>): FieldNames {
  const names: FieldNames = new Map();
  for (const t of types) {
    if (!t) continue;
    for (const f of t.fields ?? []) {
      names.set(`${t.key}:${f.key}`, f.name);
      // Отчёт «по всем типам»: подпись первого типа, где поле есть.
      if (!names.has(`*:${f.key}`)) names.set(`*:${f.key}`, f.name);
    }
  }
  return names;
}

/** Подпись поля в отчёте по типу typeKey (null — по всем типам); не нашли — сам ключ. */
export function fieldNameOf(names: FieldNames, typeKey: string | null | undefined, key: string): string {
  return names.get(`${typeKey ?? '*'}:${key}`) ?? names.get(`*:${key}`) ?? key;
}
