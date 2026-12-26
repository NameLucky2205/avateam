import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTRACT_KINDS } from '@avateam/shared';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../../../db.js', () => ({
  pool: { query },
  tx: (fn: (db: { query: typeof query }) => Promise<unknown>) => fn({ query }),
}));
vi.mock('../../../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../../../records.js', () => ({ getRecord: vi.fn() }));
vi.mock('../../../files/storage.js', () => ({ putFile: vi.fn(), readStored: vi.fn() }));

import { getDocxTemplate, listDocxTemplates, updateTemplateSettings } from '../store.js';
import { DEFAULT_NUMBER_RULE } from '../numbering.js';

function row(id: number, name: string, systemKey: string | null, settings: unknown) {
  return {
    id,
    name,
    objectTypeKey: 'contract',
    contractKind: systemKey === 'partner' ? 'Партнёрский договор' : systemKey === 'nda' ? 'NDA' : 'Услуги',
    isActive: true,
    settings,
    systemKey,
    versionId: id * 10,
    version: 1,
    filename: `${name}.docx`,
    sizeBytes: 1024,
    fields: [],
    versionCreatedAt: '2026-10-29T00:00:00Z',
  };
}

beforeEach(() => {
  query.mockReset();
});

describe('встроенные правила нумерации шаблонов partner и nda (#411)', () => {
  it('listDocxTemplates и getDocxTemplate строго read-only и не пишут в БД при пустом правиле', async () => {
    const dbRows = [
      row(1, CONTRACT_KINDS.partner.templateName, 'partner', {}),
      row(2, CONTRACT_KINDS.nda.templateName, 'nda', { series: '', numberRule: '' }),
      row(3, 'Пользовательский договор', null, { series: '', numberRule: DEFAULT_NUMBER_RULE }),
      row(4, 'Кастомный partner', 'partner', { series: 'П', numberRule: '{серия}-{seq:2}/{yy}' }),
    ];
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('WHERE t.id = $1')) {
        return { rows: dbRows.filter((r) => r.id === params?.[0]) };
      }
      if (sql.includes('FROM document_templates t')) return { rows: dbRows };
      return { rows: [] };
    });

    const listed1 = await listDocxTemplates();
    const listed2 = await listDocxTemplates();
    expect(listed1).toEqual(listed2);
    expect(listed1.find((t) => t.id === 1)?.settings).toEqual({ series: '', numberRule: '{seq:2}/{mm}-{yy}/РФ' });
    expect(listed1.find((t) => t.id === 2)?.settings).toEqual({ series: '', numberRule: '{seq:2}-{mm}/{yyyy}' });
    expect(listed1.find((t) => t.id === 3)?.settings).toEqual({ series: '', numberRule: DEFAULT_NUMBER_RULE });
    expect(listed1.find((t) => t.id === 4)?.settings).toEqual({ series: 'П', numberRule: '{серия}-{seq:2}/{yy}' });

    const single1 = await getDocxTemplate(2);
    const single2 = await getDocxTemplate(2);
    expect(single1?.settings).toEqual({ series: '', numberRule: '{seq:2}-{mm}/{yyyy}' });
    expect(single2?.settings).toEqual({ series: '', numberRule: '{seq:2}-{mm}/{yyyy}' });

    const writes = query.mock.calls.filter(([sql]) => /^\s*(?:UPDATE|INSERT|DELETE)\b/i.test(String(sql)));
    expect(writes).toHaveLength(0);
  });

  it('явно сохранённое админом DEFAULT_NUMBER_RULE на встроенном шаблоне не перезаписывается последующими GET', async () => {
    let savedSettings: unknown = { series: '', numberRule: CONTRACT_KINDS.partner.numberRule };
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('UPDATE document_templates')) {
        savedSettings = JSON.parse(String(params?.[4]));
        return { rows: [] };
      }
      if (sql.includes('FROM document_templates t')) {
        return { rows: [row(1, CONTRACT_KINDS.partner.templateName, 'partner', savedSettings)] };
      }
      return { rows: [] };
    });

    const updated = await updateTemplateSettings(1, { settings: { series: '', numberRule: DEFAULT_NUMBER_RULE } });
    expect(updated.settings).toEqual({ series: '', numberRule: DEFAULT_NUMBER_RULE });

    query.mockClear();
    const fetched = await getDocxTemplate(1);
    const listed = await listDocxTemplates();
    expect(fetched?.settings).toEqual({ series: '', numberRule: DEFAULT_NUMBER_RULE });
    expect(listed[0]?.settings).toEqual({ series: '', numberRule: DEFAULT_NUMBER_RULE });
    const writesAfterRead = query.mock.calls.filter(([sql]) => /^\s*(?:UPDATE|INSERT|DELETE)\b/i.test(String(sql)));
    expect(writesAfterRead).toHaveLength(0);
  });
});
