import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';

const mocks = vi.hoisted(() => ({ getRecord: vi.fn(), append: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: vi.fn() } }));
vi.mock('../records.js', () => ({ getRecord: mocks.getRecord }));
vi.mock('./contact-link.js', () => ({ appendMailToContactFeed: mocks.append }));
import { assertMailRecord, attachRecordFiles, linkSentToRecord } from './record-mail.js';

const staff = { userId: 5, role: 'member' as const, isStaff: true };

/** Клиент транзакции: файлы записи отдаёт по record_id и списку id, вставки запоминает. */
function client(files: Array<{ id: number; record: number; size: number; name?: string; isHidden?: boolean; isDraft?: boolean }>) {
  const inserts: unknown[][] = [];
  const query = vi.fn(async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM record_attachments')) {
      const [recordId, ids] = params as [number, number[]];
      const rows = files.filter((f) => f.record === recordId && ids.includes(f.id))
        .map((f) => ({ id: f.id, filename: f.name ?? `файл-${f.id}.docx`, mimeType: 'application/docx', sizeBytes: String(f.size), storageKey: `k${f.id}`, sha256: `h${f.id}`, isHidden: f.isHidden, isDraft: f.isDraft }));
      return { rows, rowCount: rows.length };
    }
    inserts.push(params);
    return { rows: [], rowCount: 1 };
  });
  return { c: { query } as unknown as pg.PoolClient, inserts };
}

beforeEach(() => vi.clearAllMocks());

describe('письмо из окна дела (GitLab #127)', () => {
  it('внутренний файл или черновик не превращается во внешнее вложение по угаданному номеру', async () => {
    for (const flags of [{ isHidden: true }, { isDraft: true }]) {
      const { c, inserts } = client([{ id: 70, record: 60851, size: 20, ...flags }]);
      await expect(attachRecordFiles(c, 60851, 4600, [70])).rejects.toMatchObject({ status: 404 });
      expect(inserts).toEqual([]);
    }
  });
  it('сформированный договор уходит вложением письма', async () => {
    const { c, inserts } = client([{ id: 70, record: 60851, size: 20_000, name: 'Договор № 120-26.docx' }]);
    await attachRecordFiles(c, 60851, 4600, [70, 70]);
    expect(inserts).toEqual([[4600, 'Договор № 120-26.docx', 'application/docx', 20_000, 'k70', 'h70']]);
  });

  it('файл чужой записи не прикладывается — отказ до отправки', async () => {
    const { c, inserts } = client([{ id: 71, record: 999, size: 10 }]);
    await expect(attachRecordFiles(c, 60851, 4600, [71])).rejects.toMatchObject({ status: 404 });
    expect(inserts).toEqual([]);
  });

  it('слишком большой файл — понятный отказ с его именем', async () => {
    const { c } = client([{ id: 72, record: 60851, size: 200 * 1024 * 1024, name: 'скан.pdf' }]);
    await expect(attachRecordFiles(c, 60851, 4600, [72])).rejects.toMatchObject({ status: 413, message: expect.stringContaining('скан.pdf') });
  });

  it('без файлов — ни одного запроса', async () => {
    const { c } = client([]);
    await attachRecordFiles(c, 60851, 4600, []);
    expect((c.query as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it('привязать к записи вправе сотрудник, который её видит', async () => {
    mocks.getRecord.mockResolvedValueOnce({ id: 60851 });
    await expect(assertMailRecord(staff, 60851)).resolves.toBeUndefined();
    mocks.getRecord.mockResolvedValueOnce(null);
    await expect(assertMailRecord(staff, 60851)).rejects.toMatchObject({ status: 404 });
    await expect(assertMailRecord({ ...staff, isStaff: false }, 60851)).rejects.toMatchObject({ status: 403 });
  });

  it('письмо пишется в ленту записи исходящим', async () => {
    await linkSentToRecord(60851, 4600, { subject: 'Договор', text: 'Направляем', fromName: 'Мы', fromEmail: 'we@example.ru' });
    expect(mocks.append).toHaveBeenCalledWith(60851, 4600, { subject: 'Договор', text: 'Направляем', fromName: 'Мы', fromEmail: 'we@example.ru', direction: 'out' });
  });
});
