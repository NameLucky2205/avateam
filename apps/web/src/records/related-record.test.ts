import { describe, expect, it, vi } from 'vitest';
import { routeRelatedRecord, switchCardTo } from './related-record';

/**
 * Переход к связанной записи из карточки (жучок №198): из сделки на доске
 * «Открыть карточку ↗» контрагента оставлял адрес и раздел сделки, а
 * контрагент показывался с полями сделки. Своя запись — в своей карточке,
 * чужого типа — уходит в свой раздел.
 */
describe('routeRelatedRecord', () => {
  it('запись своего типа остаётся в карточке раздела', async () => {
    const load = vi.fn().mockResolvedValue({ objectTypeKey: 'deal' });
    expect(await routeRelatedRecord(5, 'deal', load)).toEqual({ kind: 'own' });
  });

  it('запись другого типа уходит в свой раздел с ключом типа', async () => {
    const load = vi.fn().mockResolvedValue({ objectTypeKey: 'counterparty' });
    expect(await routeRelatedRecord(9350, 'deal', load)).toEqual({ kind: 'other', typeKey: 'counterparty' });
  });

  it('нет доступа или запись удалена — показываем в карточке, она объяснит причину', async () => {
    const load = vi.fn().mockRejectedValue(new Error('Запись не найдена'));
    expect(await routeRelatedRecord(1, 'deal', load)).toEqual({ kind: 'own' });
  });
});

describe('switchCardTo', () => {
  it('сначала сообщает наверх (адрес меняется сразу), потом грузит', async () => {
    const calls: string[] = [];
    await switchCardTo(60731, {
      notify: (id) => calls.push(`notify ${id}`),
      settle: async () => { calls.push('settle'); },
      switchedByParent: () => false,
      load: async (id) => { calls.push(`load ${id}`); },
    });
    expect(calls).toEqual(['notify 60731', 'settle', 'load 60731']);
  });

  it('родитель сам переключил карточку — второй загрузки нет', async () => {
    const load = vi.fn();
    await switchCardTo(60731, { notify: () => {}, settle: async () => {}, switchedByParent: () => true, load });
    expect(load).not.toHaveBeenCalled();
  });
});
