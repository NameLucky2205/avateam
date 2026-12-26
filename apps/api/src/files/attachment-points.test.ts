import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), get: vi.fn(), version: vi.fn(), actor: vi.fn() }));
vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: (fn: (db: { query: typeof mocks.query }) => Promise<unknown>) => fn({ query: mocks.query }),
}));
vi.mock('./attachment-versions.js', () => ({ getAttachmentVersion: mocks.version }));
vi.mock('../records/read.js', () => ({ getRecord: mocks.get }));
vi.mock('../records/rights.js', () => ({ viewerOfActor: mocks.actor }));
vi.mock('../records/scope.js', () => ({ withRecordActor: (_: number, fn: () => unknown) => fn() }));
vi.mock('../records/assignees.js', () => ({ watcherUserIds: async () => [] }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../events.js', () => ({ emit: vi.fn() }));
vi.mock('../notifications.js', () => ({ notifyMany: vi.fn() }));
vi.mock('../ai/provider.js', () => ({ getAiProvider: vi.fn() }));
vi.mock('../comments/attachments.js', () => ({ commentAttachmentFiles: async () => [] }));
import { addComment } from '../records/comments.js';
import { imagePointSchema, listImageComments } from './attachment-points.js';

const actor = { userId: 7, role: 'member' as const, isStaff: true };
const point = { attachmentId: 23, version: 3, x: 0.125, y: 1 };
const image = { id: 23, recordId: 10, version: 3, isHidden: false, isDraft: false, mimeType: 'image/png' };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockResolvedValue({ rows: [{ title: 'Проверка' }] });
  mocks.get.mockResolvedValue({ rights: { comment: true } });
  mocks.actor.mockResolvedValue(actor);
  mocks.version.mockResolvedValue(image);
});

describe('комментарии в точке на изображении', () => {
  it.each([{ x: -0.01 }, { y: 1.01 }, { x: Infinity }, { x: NaN }, { version: 0 }, { attachmentId: 1.5 }, { html: 'extra' }])(
    'отклоняет недопустимые координаты или идентификаторы %#', patch => {
      expect(imagePointSchema.safeParse({ ...point, ...patch }).success).toBe(false);
    });

  it('пишет в обычную ленту привязку к версии, наследуя внутреннюю видимость', async () => {
    mocks.version.mockResolvedValue({ ...image, isHidden: true });
    await addComment(10, 'Сдвинуть', 7, { imagePoint: point, viewer: actor });
    expect(mocks.version).toHaveBeenCalledWith(23, 3, actor, 10);
    const insert = mocks.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO record_actions'));
    expect(insert?.[1][2]).toBe('Сдвинуть');
    expect(JSON.parse(insert?.[1][3]).imagePoint).toEqual(point);
    expect(insert?.[1][5]).toBe(true);
  });

  it.each([{ id: 24 }, { recordId: 11 }, { isDraft: true }, { mimeType: 'text/html' }, { version: 4 }])(
    'не привязывает к другой записи, версии, черновику или неподдерживаемому файлу %#', async patch => {
      mocks.version.mockResolvedValue({ ...image, ...patch });
      await expect(addComment(10, 'Точка', 7, { imagePoint: point })).rejects.toMatchObject({ status: 404 });
      expect(mocks.query).not.toHaveBeenCalled();
    });

  it('не разрешает комментировать читателю и не передаёт привязку системным событиям', async () => {
    mocks.get.mockResolvedValue({ rights: { comment: false } });
    await expect(addComment(10, 'Точка', 7, { imagePoint: point })).rejects.toMatchObject({ status: 403 });
    await expect(addComment(10, 'Событие', 7, { imagePoint: point, system: true })).rejects.toMatchObject({ status: 400 });
    expect(mocks.version).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('читает только неудалённые комментарии этой версии и фильтрует внутренние', async () => {
    mocks.get.mockResolvedValue({ rights: { comment: false } });
    const data = await listImageComments(10, point, { ...actor, isStaff: false });
    expect(data.canComment).toBe(false);
    const [sql, args] = mocks.query.mock.calls[0]!;
    expect(sql).toContain('NOT a.is_deleted');
    expect(sql).toContain('NOT a.is_hidden');
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(args).toEqual([10, '23', '3', false]);
  });

  it('не читает комментарии скрытого от зрителя файла', async () => {
    mocks.version.mockRejectedValue({ status: 404 });
    await expect(listImageComments(10, point, actor)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
