import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), get: vi.fn(), visible: vi.fn(), store: vi.fn(), gc: vi.fn(),
}));
vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: (fn: (db: { query: typeof mocks.query }) => Promise<unknown>) => fn({ query: mocks.query }),
}));
vi.mock('../records.js', () => ({ getRecord: mocks.get, recordVisibleTo: mocks.visible }));
vi.mock('../permission-context.js', () => ({ runWithActorPermissions: (_id: number, fn: () => unknown) => fn() }));
vi.mock('./storage.js', () => ({ putFile: mocks.store, putVersionFile: mocks.store }));
vi.mock('./gc.js', () => ({ dropUnreferenced: mocks.gc }));
import { getAttachmentVersion, listAttachmentFiles } from './attachment-versions.js';
import { addAttachmentVersion, removeAttachment, renameAttachment } from './record-attachments.js';

const actor = { userId: 7, role: 'member' as const, isStaff: true };
const original = { id: 4, recordId: 10, filename: 'old.txt', source: 'upload', uploadedBy: 7,
  storageKey: 'old', isHidden: false, isDraft: false, version: 1 };
const input = { filename: 'new.txt', mimeType: 'text/plain', body: Buffer.from('new'), baseVersion: 1 };
const result = (...rows: unknown[]) => ({ rows });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockResolvedValue(result());
  mocks.get.mockResolvedValue({ rights: { edit: true } });
  mocks.visible.mockResolvedValue(true);
  mocks.store.mockResolvedValue({ storageKey: 'new', sha256: 'hash' });
});

describe('версии файла', () => {
  it('после ошибки вставки проверяет, не остался ли файл без версии', async () => {
    mocks.query.mockResolvedValueOnce(result(original)).mockResolvedValueOnce(result())
      .mockRejectedValueOnce(new Error('Ошибка вставки'));
    await expect(addAttachmentVersion(10, 4, actor, input)).rejects.toThrow('Ошибка вставки');
    expect(mocks.gc).toHaveBeenCalledWith(['new']);
  });

  it('блокирует исходное вложение и добавляет версию без замены оригинала и прав автора', async () => {
    mocks.query.mockResolvedValueOnce(result({ ...original, isHidden: true }));
    const saved = await addAttachmentVersion(10, 4, { ...actor, userId: 42, role: 'admin' }, input);
    expect(saved).toEqual({ id: 4, version: 2, filename: 'new.txt' });
    const sql = mocks.query.mock.calls.map(([text]) => text).join('\n');
    expect(sql).toContain('FOR UPDATE');
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain('INSERT INTO record_attachment_versions');
    expect(sql).not.toMatch(/DELETE|UPDATE record_attachments SET/);
    expect(mocks.query.mock.calls[2]![1]).toEqual([4, 2, 'new.txt', 'text/plain', 3, 'new', 'hash', 42]);
    expect(mocks.query.mock.calls[3]![1][4]).toBe(true);
  });

  it.each([
    [{ ...original, source: 'email' }, actor, 403],
    [{ ...original, uploadedBy: 55 }, actor, 403],
    [{ ...original, isDraft: true }, actor, 409],
    [{ ...original, isHidden: true }, { ...actor, isStaff: false }, 404],
    [{ ...original, isDraft: true, uploadedBy: 55 }, { ...actor, role: 'admin' as const }, 404],
  ] as const)('запрещает замену до записи в хранилище %#', async (file, viewer, status) => {
    mocks.query.mockResolvedValueOnce(result(file));
    await expect(addAttachmentVersion(10, 4, viewer, input)).rejects.toMatchObject({ status });
    expect(mocks.store).not.toHaveBeenCalled();
  });

  it('отказывает наблюдателю и при конфликте версий', async () => {
    mocks.get.mockResolvedValueOnce({ rights: { edit: false } });
    mocks.query.mockResolvedValueOnce(result(original)).mockResolvedValueOnce(result(original)).mockResolvedValueOnce(result({ version: 2 }));
    await expect(addAttachmentVersion(10, 4, actor, input)).rejects.toMatchObject({ status: 403 });
    await expect(addAttachmentVersion(10, 4, actor, input)).rejects.toMatchObject({ status: 409 });
    expect(mocks.store).not.toHaveBeenCalled();
  });

  it('сохраняет историю под правами записи и исходного вложения без выдачи внутренних путей', async () => {
    const v2 = { ...original, version: 2, storageKey: 'new' };
    mocks.query.mockResolvedValueOnce(result(v2, original));
    const history = await listAttachmentFiles(10, actor, { attachmentId: 4 });
    expect(history.map(row => row.version)).toEqual([2, 1]);
    expect(history[0]).not.toHaveProperty('storageKey');
    expect(history[0]?.canRevise).toBe(true);
    const [sql, args] = mocks.query.mock.calls[0]!;
    expect(sql).toContain('v.account_id=a.account_id AND v.attachment_id=a.id');
    expect(sql).toContain('NOT a.is_draft');
    expect(sql).not.toContain('a.uploaded_by=');
    expect(sql).toContain('a.is_hidden');
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(args).toEqual([true, 10, 4]);
    mocks.get.mockResolvedValueOnce(null);
    await expect(listAttachmentFiles(10, actor, { attachmentId: 4 })).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it('для комментариев без явного выбора читает оригинал, вкладке отдаёт актуальную версию', async () => {
    await listAttachmentFiles(10, actor);
    await listAttachmentFiles(10, actor, { latest: true });
    expect(mocks.query.mock.calls[0]![1]).toEqual([true, 10, 1]);
    expect(mocks.query.mock.calls[1]![0]).toContain('ORDER BY version_no DESC LIMIT 1');
  });

  it('вкладка «Файлы» исключает неотправленные черновики комментариев, но показывает отправленные вложения', async () => {
    const unsentDraft = { ...original, id: 11, filename: 'draft-note.txt', isDraft: true, isHidden: true, uploadedBy: actor.userId };
    const finalizedPublic = { ...original, id: 12, filename: 'sent-public.txt', isDraft: false, isHidden: false, uploadedBy: actor.userId };
    const finalizedInternal = { ...original, id: 13, filename: 'sent-internal.txt', isDraft: false, isHidden: true, uploadedBy: actor.userId };
    mocks.query.mockResolvedValueOnce(result(unsentDraft, finalizedPublic, finalizedInternal));

    const files = await listAttachmentFiles(10, actor, { latest: true });
    const [sql, args] = mocks.query.mock.calls[0]!;
    expect(sql).toContain('NOT a.is_draft');
    expect(sql).not.toContain('a.uploaded_by=');
    expect(args).toEqual([true, 10]);
    expect(files.map(f => f.id)).toEqual([12, 13]);
    expect(files.every(f => f.isDraft === false)).toBe(true);
  });

  it('закрывает скрытую версию и запись в корзине при выдаче байтов', async () => {
    mocks.query.mockResolvedValueOnce(result({ ...original, isHidden: true })).mockResolvedValueOnce(result(original));
    await expect(getAttachmentVersion(4, 2, { ...actor, isStaff: false })).rejects.toMatchObject({ status: 404 });
    expect(mocks.visible).not.toHaveBeenCalled();
    mocks.visible.mockResolvedValueOnce(false);
    await expect(getAttachmentVersion(4, 1, actor, 10)).rejects.toMatchObject({ status: 404 });
    expect(mocks.visible).toHaveBeenCalledWith(10, actor);
    expect(mocks.query.mock.calls[1]![1]).toEqual([7, true, 10, 4, 1]);
  });

  it('отказывает старому клиенту до переименования или удаления файла с новыми версиями', async () => {
    const versions = result({ version: 2, key: 'new', filename: 'v2.txt' });
    mocks.query.mockResolvedValueOnce(result(original)).mockResolvedValueOnce(versions)
      .mockResolvedValueOnce(result(original)).mockResolvedValueOnce(versions);
    await expect(renameAttachment(10, 4, 'new.txt', actor)).rejects.toMatchObject({ status: 409 });
    await expect(removeAttachment(10, 4, actor)).rejects.toMatchObject({ status: 409 });
    expect(mocks.gc).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(4);
  });

  it('переименовывает только текущую версию, при удалении передаёт все ключи на проверку ссылок', async () => {
    mocks.query.mockResolvedValueOnce(result(original)).mockResolvedValueOnce(result({ filename: 'v2.txt', version: 2 }));
    await renameAttachment(10, 4, 'latest.txt', actor, 2);
    expect(mocks.query.mock.calls[2]![0]).toMatch(/UPDATE record_attachment_versions SET filename/);
    mocks.query.mockResolvedValueOnce(result(original)).mockResolvedValueOnce(result({ key: 'new', filename: 'latest.txt', version: 2 }));
    await removeAttachment(10, 4, actor, 2);
    expect(mocks.gc).toHaveBeenCalledWith(['old', 'new']);
  });
});
