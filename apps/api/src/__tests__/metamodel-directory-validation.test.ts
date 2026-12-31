import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  currentAccountId: vi.fn(() => 1),
}));

vi.mock('../db.js', () => ({
  pool: { query: (...args: unknown[]) => mocks.query(...args) },
  currentAccountId: () => mocks.currentAccountId(),
}));

import { getObjectTypeByKey } from '../metamodel.js';
import { validateRecordData } from '../records/validation.js';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.currentAccountId.mockReturnValue(1);
});

describe('#610 — getObjectTypeByKey + validateRecordData для list/multilist с пустым справочником', () => {
  it('отклоняет произвольные строки при пустом справочнике и пропускает очистку', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'deal', name: 'Сделка', base: 'task', status_set_id: null }] })
      .mockResolvedValueOnce({
        rows: [
          { id: 1, key: 'segment', name: 'Сегмент', type: 'list', options: { directoryId: 7 }, set_name: '', position: 0 },
          { id: 2, key: 'labels', name: 'Метки', type: 'multilist', options: { directoryId: 7 }, set_name: '', position: 1 },
        ],
      })
      // directory_values пуст (справочник создан пустым или удалено последнее значение)
      .mockResolvedValueOnce({ rows: [] });

    const ot = await getObjectTypeByKey('deal');
    expect(ot).not.toBeNull();
    expect(ot!.fields[0]!.options).toEqual({ directoryId: 7, values: [], directoryValues: [] });
    expect(ot!.fields[1]!.options).toEqual({ directoryId: 7, values: [], directoryValues: [] });

    await expect(validateRecordData(1, ot!, { segment: 'выдуманное' })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/Недопустимое.*Сегмент.*справочнике нет значений/),
    });
    await expect(validateRecordData(1, ot!, { labels: ['выдуманное'] })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/Недопустимое.*Метки.*справочнике нет значений/),
    });

    await expect(validateRecordData(1, ot!, { segment: null, labels: [] })).resolves.toEqual({
      segment: null,
      labels: [],
    });
  });

  it('принимает значения непустого справочника и отклоняет посторонние', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 10, key: 'deal', name: 'Сделка', base: 'task', status_set_id: null }] })
      .mockResolvedValueOnce({
        rows: [
          { id: 1, key: 'segment', name: 'Сегмент', type: 'list', options: { directoryId: 7 }, set_name: '', position: 0 },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ directoryId: 7, value: 'B2B', color: '#2563eb' }],
      });

    const ot = await getObjectTypeByKey('deal');
    expect(ot).not.toBeNull();
    await expect(validateRecordData(1, ot!, { segment: 'B2B' })).resolves.toEqual({ segment: 'B2B' });
    await expect(validateRecordData(1, ot!, { segment: 'B2C' })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/Недопустимое/),
    });
  });
});
