import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), getRecord: vi.fn(), gc: vi.fn(), actor: vi.fn() }));
vi.mock('../db.js', () => ({ tx: async (fn: (db: { query: typeof mocks.query }) => unknown) => fn({ query: mocks.query }) }));
vi.mock('../records.js', () => ({ getRecord: mocks.getRecord }));
vi.mock('../permission-context.js', () => ({ runWithActorPermissions: (id: number, fn: () => unknown) => { mocks.actor(id); return fn(); } }));
vi.mock('./gc.js', () => ({ dropUnreferenced: mocks.gc }));
import { removeAttachment, renameAttachment } from './record-attachments.js';

const actor = { userId: 7, role: 'admin' as const, isStaff: true };
const attachment = { id: 4, recordId: 90, filename: 'file.txt', source: 'upload', uploadedBy: 7, storageKey: 'key', isHidden: false, isDraft: false };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockResolvedValue({ rows: [attachment] });
  mocks.getRecord.mockResolvedValue({ rights: { edit: true, comment: true } });
});

describe('права на мутации вложений проверяются в модуле', () => {
  it.each(['rename', 'remove'])('не даёт ограниченному администратору выполнить %s при праве только просмотра', async operation => {
    mocks.getRecord.mockResolvedValue({ rights: { edit: false, comment: false } });
    await expect(operation === 'rename' ? renameAttachment(90, 4, 'new.txt', actor) : removeAttachment(90, 4, actor)).rejects.toMatchObject({ status: 403 });
    expect(mocks.actor).toHaveBeenCalledWith(7);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.gc).not.toHaveBeenCalled();
  });

  it('не даёт внешнему администратору мутировать скрытый файл по угаданному номеру', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...attachment, isHidden: true }] });
    await expect(removeAttachment(90, 4, { ...actor, isStaff: false })).rejects.toMatchObject({ status: 404 });
    expect(mocks.getRecord).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it('оставляет автору обсуждения возможность удалить собственный черновик, но не опубликованный файл', async () => {
    mocks.getRecord.mockResolvedValue({ rights: { edit: false, comment: true } });
    mocks.query.mockResolvedValue({ rows: [{ ...attachment, isDraft: true }] });
    await removeAttachment(90, 4, actor);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).startsWith('DELETE FROM record_attachments'))).toBe(true);
    expect(mocks.gc).toHaveBeenCalledWith(['key']);
    mocks.query.mockClear();
    mocks.query.mockResolvedValue({ rows: [attachment] });
    await expect(removeAttachment(90, 4, actor)).rejects.toMatchObject({ status: 403 });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it('отказывает в доступе к чужому черновику даже администратору', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...attachment, uploadedBy: 99, isDraft: true }] });
    await expect(renameAttachment(90, 4, 'new.txt', actor)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
});
