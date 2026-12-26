import { describe, expect, it, vi } from 'vitest';
import { commentAttachmentFiles, normalizeCommentAttachmentIds } from './attachments.js';
const publicComment = { actorId: 1, isHidden: false };

describe('вложения комментария', () => {
  it('пустой комментарий с файлами не обращается к чужому хранилищу', async () => {
    const query = vi.fn();
    expect(await commentAttachmentFiles({ query }, 1, 20, undefined, publicComment)).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('проверяет количество и номера, удаляет повторы', () => {
    expect(normalizeCommentAttachmentIds([4, 4, 2])).toEqual([4, 2]);
    expect(() => normalizeCommentAttachmentIds([0])).toThrow();
    expect(() => normalizeCommentAttachmentIds([1.2])).toThrow();
    expect(() => normalizeCommentAttachmentIds(Array.from({ length: 21 }, (_, i) => i + 1))).toThrow();
  });

  it('сохраняет порядок и сведения файлов из базы, не из запроса', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [
      { id: 2, filename: 'акт.pdf', mime_type: 'application/pdf', size_bytes: '1024' },
      { id: 4, filename: 'снимок.png', mime_type: 'image/png', size_bytes: 12 },
    ] });
    expect(await commentAttachmentFiles({ query }, 1, 20, [4, 2], publicComment)).toEqual([
      { kind: 'photo', name: 'снимок.png', size: 12, attachmentId: 4 },
      { kind: 'file', name: 'акт.pdf', size: 1024, attachmentId: 2 },
    ]);
    expect(query.mock.calls[0]![1]).toEqual([[4, 2], 20, 1]);
    expect(query.mock.calls[0]![0]).toContain('r.account_id = $3');
    expect(query.mock.calls[0]![0]).toContain('a.record_id = $2');
  });

  it('не привязывает отсутствующий или чужой файл', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await expect(commentAttachmentFiles({ query }, 1, 20, [42], publicComment)).rejects.toMatchObject({ status: 400 });
  });

  it('угаданный номер чужого черновика не публикуется', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 4, uploadedBy: 99, isHidden: true, isDraft: true }] });
    await expect(commentAttachmentFiles({ query }, 1, 20, [4], publicComment)).rejects.toMatchObject({ status: 403 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('свой завершённый внутренний файл нельзя переопубликовать публичным комментарием', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 4, uploadedBy: 1, isHidden: true, isDraft: false }] });
    await expect(commentAttachmentFiles({ query }, 1, 20, [4], publicComment)).rejects.toMatchObject({ status: 403 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('черновик загрузившего наследует внутреннюю видимость комментария в той же транзакции', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: 4, uploadedBy: 1, isHidden: true, isDraft: true,
      filename: 'внутренний.png', mime_type: 'image/png', size_bytes: 12 }] }).mockResolvedValue({ rows: [] });
    expect(await commentAttachmentFiles({ query }, 1, 20, [4], { actorId: 1, isHidden: true })).toHaveLength(1);
    expect(query.mock.calls[1]![1]).toEqual([[4], 20, true, 1]);
    expect(query.mock.calls[2]![1].at(-1)).toBe(true);
  });

  it('проверяет весь набор до публикации хотя бы одного черновика', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 4, uploadedBy: 1, isHidden: true, isDraft: true },
      { id: 5, uploadedBy: 99, isHidden: true, isDraft: true }] });
    await expect(commentAttachmentFiles({ query }, 1, 20, [4, 5], publicComment)).rejects.toMatchObject({ status: 403 });
    expect(query).toHaveBeenCalledTimes(1);
  });
});
