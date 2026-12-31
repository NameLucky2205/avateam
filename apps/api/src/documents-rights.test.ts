import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Права на документы записи.
 *
 * Было: формирование и удаление документа проверяли только видимость записи.
 * DELETE /api/documents/:id лежит вне /api/records/:id, и гейт наблюдателя в
 * server.ts его не видит: удалить документ мог любой, кто видит запись, —
 * включая наблюдателя. Стало: формирование — право правки типа и не
 * наблюдатель; удаление — owner/admin или право удаления типа, не наблюдатель.
 */
vi.mock('./db.js', () => ({ pool: { query: vi.fn() } }));
vi.mock('./metamodel.js', () => ({ accountId: vi.fn(async () => 1) }));
vi.mock('./records.js', () => ({ getRecord: vi.fn(), recordVisibleTo: vi.fn(), isRecordAuditor: vi.fn() }));
vi.mock('./permissions.js', () => ({ can: vi.fn() }));

const { pool } = await import('./db.js');
const { getRecord, recordVisibleTo, isRecordAuditor } = await import('./records.js');
const { can } = await import('./permissions.js');
const { deleteDocument, generateDocument } = await import('./documents.js');

const member = { userId: 5, role: 'member' as const, isStaff: true };
const admin = { userId: 6, role: 'admin' as const, isStaff: true };
const sql = () => vi.mocked(pool.query).mock.calls.map(([text]) => String(text));
const statusOf = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);

beforeEach(() => {
  vi.mocked(pool.query).mockReset().mockImplementation((async (text: string) => {
    if (text.includes('FROM documents WHERE id')) return { rows: [{ recordId: 42 }] };
    if (text.includes('FROM records r JOIN object_types')) return { rows: [{ key: 'deal' }] };
    if (text.includes('FROM document_templates')) return { rows: [{ name: 'Счёт', body: 'Сделка {{title}}', format: 'text' }] };
    if (text.startsWith('INSERT INTO documents')) return { rows: [{ id: 9 }] };
    return { rows: [{ id: 9, recordId: 42 }] };
  }) as never);
  vi.mocked(getRecord).mockReset().mockResolvedValue({ id: 42, title: 'Поставка', objectTypeKey: 'deal' });
  vi.mocked(recordVisibleTo).mockReset().mockResolvedValue(true);
  vi.mocked(isRecordAuditor).mockReset().mockResolvedValue(false);
  vi.mocked(can).mockReset().mockResolvedValue(true);
});

describe('формирование документа', () => {
  it('без права правки типа — 403, документ не создаётся', async () => {
    vi.mocked(can).mockImplementation(async (_t, _r, action) => action !== 'edit');
    expect(await statusOf(generateDocument(42, 3, member.userId, member))).toBe(403);
    expect(sql().some((q) => q.startsWith('INSERT INTO documents'))).toBe(false);
  });

  it('наблюдатель записи не формирует документ', async () => {
    vi.mocked(isRecordAuditor).mockResolvedValue(true);
    expect(await statusOf(generateDocument(42, 3, member.userId, member))).toBe(403);
    expect(sql().some((q) => q.startsWith('INSERT INTO documents'))).toBe(false);
  });

  it('с правом правки — документ создаётся, а SQL проверяет активность и тип записи (#586)', async () => {
    await expect(generateDocument(42, 3, member.userId, member)).resolves.toBeTruthy();
    expect(vi.mocked(can)).toHaveBeenCalledWith('deal', 'member', 'edit');
    expect(sql().some((q) => q.startsWith('INSERT INTO documents'))).toBe(true);
    const tplQuery = sql().find((q) => q.includes('FROM document_templates')) ?? '';
    expect(tplQuery).toContain('t.is_active = true');
    expect(tplQuery).toContain('t.object_type_id IS NULL OR ot.key=$3');
  });

  it('выключенный шаблон (is_active = false) отклоняется с 400 (#586)', async () => {
    let tplCalls = 0;
    vi.mocked(pool.query).mockImplementation((async (text: string) => {
      if (text.includes('FROM document_templates')) {
        tplCalls += 1;
        if (tplCalls === 1) return { rows: [] };
        return { rows: [{ format: 'markdown', isActive: false, objectTypeKey: 'deal' }] };
      }
      return { rows: [] };
    }) as never);

    await expect(generateDocument(42, 3, member.userId, member)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('выключен'),
    });
    expect(sql().some((q) => q.startsWith('INSERT INTO documents'))).toBe(false);
  });

  it('шаблон другого типа записи отклоняется с 400 (#586)', async () => {
    let tplCalls = 0;
    vi.mocked(pool.query).mockImplementation((async (text: string) => {
      if (text.includes('FROM document_templates')) {
        tplCalls += 1;
        if (tplCalls === 1) return { rows: [] };
        return { rows: [{ format: 'html', isActive: true, objectTypeKey: 'task' }] };
      }
      return { rows: [] };
    }) as never);

    await expect(generateDocument(42, 3, member.userId, member)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('другого типа'),
    });
    expect(sql().some((q) => q.startsWith('INSERT INTO documents'))).toBe(false);
  });

  it('шаблон Word (.docx) отклоняется с 400, отсутствующий — с 404 (#586)', async () => {
    let tplCalls = 0;
    vi.mocked(pool.query).mockImplementation((async (text: string) => {
      if (text.includes('FROM document_templates')) {
        tplCalls += 1;
        if (tplCalls === 1) return { rows: [] };
        return { rows: [{ format: 'docx', isActive: true, objectTypeKey: 'deal' }] };
      }
      return { rows: [] };
    }) as never);
    expect(await statusOf(generateDocument(42, 3, member.userId, member))).toBe(400);

    vi.mocked(pool.query).mockImplementation((async () => ({ rows: [] })) as never);
    expect(await statusOf(generateDocument(42, 999, member.userId, member))).toBe(404);
    expect(sql().some((q) => q.startsWith('INSERT INTO documents'))).toBe(false);
  });
});

describe('удаление документа', () => {
  it('сотрудник без права удаления типа — 403, документ цел', async () => {
    vi.mocked(can).mockImplementation(async (_t, _r, action) => action !== 'delete');
    expect(await statusOf(deleteDocument(9, member))).toBe(403);
    expect(sql().some((q) => q.startsWith('DELETE FROM documents'))).toBe(false);
  });

  it('наблюдатель не удаляет, даже администратор', async () => {
    vi.mocked(isRecordAuditor).mockResolvedValue(true);
    expect(await statusOf(deleteDocument(9, admin))).toBe(403);
    expect(sql().some((q) => q.startsWith('DELETE FROM documents'))).toBe(false);
  });

  it('невидимая запись — 404', async () => {
    vi.mocked(recordVisibleTo).mockResolvedValue(false);
    expect(await statusOf(deleteDocument(9, member))).toBe(404);
  });

  it('администратор удаляет; сотрудник — с правом удаления типа', async () => {
    vi.mocked(can).mockResolvedValue(false);
    await expect(deleteDocument(9, admin)).resolves.toBeUndefined();
    vi.mocked(can).mockImplementation(async (_t, _r, action) => action === 'delete');
    await expect(deleteDocument(9, member)).resolves.toBeUndefined();
    expect(vi.mocked(can)).toHaveBeenCalledWith('deal', 'member', 'delete');
    expect(sql().filter((q) => q.startsWith('DELETE FROM documents'))).toHaveLength(2);
  });

  it('редакция нового генератора (.docx) неизменяема — 409 edition_immutable', async () => {
    vi.mocked(pool.query).mockImplementationOnce((async () => ({
      rows: [{ recordId: 42, edition: 1, templateVersionId: null }],
    })) as never);
    await expect(deleteDocument(9, admin)).rejects.toMatchObject({ status: 409, code: 'edition_immutable' });

    vi.mocked(pool.query).mockImplementationOnce((async () => ({
      rows: [{ recordId: 42, edition: null, templateVersionId: 7 }],
    })) as never);
    await expect(deleteDocument(9, admin)).rejects.toMatchObject({ status: 409, code: 'edition_immutable' });
    expect(sql().some((q) => q.startsWith('DELETE FROM documents'))).toBe(false);
  });
});
