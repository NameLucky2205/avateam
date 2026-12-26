import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDocx } from './docx-fixtures.js';

const { query, stored } = vi.hoisted(() => ({ query: vi.fn(), stored: vi.fn() }));
vi.mock('../../../db.js', () => ({
  pool: { query }, tx: (fn: (db: { query: typeof query }) => Promise<unknown>) => fn({ query }),
}));
vi.mock('../../../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../../../records.js', () => ({ getRecord: vi.fn() }));
vi.mock('../../../files/storage.js', () => ({ putFile: stored, readStored: vi.fn() }));
import { createDocxTemplate } from '../store.js';

let activity: boolean;
beforeEach(() => {
  activity = true;
  stored.mockReset().mockResolvedValue({ storageKey: 'synthetic-key', sha256: 'synthetic-hash', size: 123 });
  query.mockReset().mockImplementation(async (sql: string, values?: unknown[]) => {
    if (sql.includes('INSERT INTO document_templates')) {
      const columns = sql.match(/\(([^)]+)\)\s*VALUES/)![1]!.split(',').map((v) => v.trim());
      const placeholders = sql.match(/VALUES\s*\(([^)]+)\)/)![1]!.split(',').map((v) => v.trim());
      const flag = placeholders[columns.indexOf('is_active')];
      activity = flag?.startsWith('$') ? values?.[Number(flag.slice(1)) - 1] as boolean : true;
      return { rows: [{ id: 11 }] };
    }
    if (sql.includes('SELECT COALESCE(MAX(version)')) return { rows: [{ v: 1 }] };
    if (sql.includes('INSERT INTO document_template_versions')) return { rows: [{ id: 12 }] };
    if (sql.includes('FROM document_templates t')) return { rows: [{ id: 11, name: 'Договор', isActive: activity,
      settings: {}, versionId: 12, version: 1, filename: 'Договор.docx', sizeBytes: 123, fields: [], versionCreatedAt: '2026-10-29T00:00:00Z' }] };
    return { rows: [] };
  });
});

describe('активность при первоначальном сохранении DOCX', () => {
  it.each([undefined, true, false])('isActive=%s задаётся в INSERT до публикации шаблона', async (isActive) => {
    const result = await createDocxTemplate({ name: 'Договор', isActive }, await buildDocx({ body: ['{{party.name}}'] }), 'Договор.docx', 7);
    const insert = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO document_templates'))!;
    expect(insert[0]).toContain('settings, is_active, system_key)');
    expect(insert[1]?.[6]).toBe(isActive === undefined ? true : isActive);
    expect(result.isActive).toBe(isActive === undefined ? true : isActive);
    expect(query.mock.calls.filter(([sql]) => /UPDATE document_templates.*is_active/s.test(String(sql)))).toHaveLength(0);
  });

  it('черновик проходит ту же проверку ZIP и полей до любых записей', async () => {
    await expect(createDocxTemplate({ name: 'Черновик', isActive: false }, Buffer.from('invalid ZIP'), 'x.docx', 7)).rejects.toThrow();
    await expect(createDocxTemplate({ name: 'Черновик', isActive: false },
      await buildDocx({ body: ['{{party.innn}}'] }), 'x.docx', 7)).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
    expect(stored).not.toHaveBeenCalled();
  });
});
