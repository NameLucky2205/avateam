// Куда открыть связанную запись из карточки раздела.
//
// Своего типа — в карточке рядом с доской/календарём/списком; чужого — в её
// разделе, через App (адрес, меню и «Назад» — от той записи). Правило было
// только у списка (жучки №82, №92), а доска, календарь и Гант открывали
// контрагента прямо в карточке сделки: адрес и раздел оставались от сделки,
// поля — тоже (жучок №198).

export type RelatedRoute = { kind: 'own' } | { kind: 'other'; typeKey: string };

export async function routeRelatedRecord(
  id: number,
  ownTypeKey: string,
  load: (id: number) => Promise<{ objectTypeKey: string }>,
): Promise<RelatedRoute> {
  try {
    const rec = await load(id);
    return rec.objectTypeKey === ownTypeKey ? { kind: 'own' } : { kind: 'other', typeKey: rec.objectTypeKey };
  } catch {
    // Нет доступа или запись удалена — карточка сама покажет причину.
    return { kind: 'own' };
  }
}

/**
 * Переключить карточку на другую запись — по связи («Открыть карточку ↗» у
 * контрагента сделки) или на созданную копию.
 *
 * Сначала говорим наверх, потом грузим. Было наоборот: карточка грузила запись
 * целиком (поля, кнопки, история контрагента — секунды на боевом) и только
 * потом просила App сменить адрес. Всё это время на экране был контрагент, а в
 * адресе — /record/<сделка>: F5 возвращал сделку, «Назад» уводил мимо неё
 * (жучок №212). Теперь адрес, раздел и точка возврата меняются сразу.
 *
 * Если родитель сам переключил карточку (сменил recordId) — она загрузится по
 * этому изменению, второй раз не грузим. Если не переключил (список держит
 * свою карточку, родителю переход не нужен) — грузим здесь, на месте.
 */
export async function switchCardTo(
  id: number,
  deps: {
    notify: (id: number) => void;
    settle: () => Promise<void>;
    switchedByParent: () => boolean;
    load: (id: number) => Promise<void>;
  },
): Promise<void> {
  deps.notify(id);
  await deps.settle();
  if (!deps.switchedByParent()) await deps.load(id);
}
