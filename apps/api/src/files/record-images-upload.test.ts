import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canManageAttachment } from './record-attachments.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getRecord: vi.fn(),
  isRecordAuditor: vi.fn(),
  can: vi.fn(),
  putFile: vi.fn(),
  exists: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ getRecord: mocks.getRecord }));
vi.mock('../records/assignees.js', () => ({ isRecordAuditor: mocks.isRecordAuditor }));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('./storage.js', () => ({ putFile: mocks.putFile, exists: mocks.exists }));

import { storeRecordImage } from './record-images.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const SHA = 'a'.repeat(64);
const memberA = { userId: 10, role: 'member' as const, isStaff: true };
const memberB = { userId: 20, role: 'member' as const, isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRecord.mockResolvedValue({ id: 55, objectTypeKey: 'task' });
  mocks.isRecordAuditor.mockResolvedValue(false);
  mocks.can.mockResolvedValue(true);
  mocks.putFile.mockResolvedValue({ storageKey: `aa/aa/${SHA}`, sha256: SHA, size: PNG.length });
});

describe('storeRecordImage: автор загрузки (#584) и запрет переименования при повторной вставке (#585)', () => {
  it('сохраняет uploaded_by автора, чтобы участник мог управлять своим вставленным изображением (#584)', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 101, filename: 'схема.png' }] });

    const stored = await storeRecordImage(memberA, 55, PNG, 'схема.png');

    expect(stored).toEqual({
      id: 101,
      key: SHA,
      url: `/api/files/${SHA}`,
      filename: 'схема.png',
      mime: 'image/png',
      size: PNG.length,
    });

    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('uploaded_by');
    expect(sql).toContain('DO NOTHING');
    expect(sql).not.toContain('DO UPDATE');
    expect(params[7]).toBe(memberA.userId);

    // Записанный uploaded_by позволяет автору (member) переименовать/удалить файл, а другому member — нет.
    const saved = { source: 'upload', uploadedBy: Number(params[7]) };
    expect(canManageAttachment(saved, memberA)).toBe(true);
    expect(canManageAttachment(saved, memberB)).toBe(false);
  });

  it('повторная вставка того же изображения другим пользователем не переименовывает существующее вложение (#585)', async () => {
    // 1) INSERT ... ON CONFLICT DO NOTHING возвращает 0 строк (вложение уже существует)
    // 2) SELECT возвращает существующее переименованное вложение
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 101, filename: 'Утверждённая схема.png' }] });

    const reused = await storeRecordImage(memberB, 55, PNG, 'clipboard-new-name.png');

    expect(reused).toEqual({
      id: 101,
      key: SHA,
      url: `/api/files/${SHA}`,
      filename: 'Утверждённая схема.png',
      mime: 'image/png',
      size: PNG.length,
    });
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(String(mocks.query.mock.calls[0]?.[0])).toContain('DO NOTHING');
    expect(String(mocks.query.mock.calls[0]?.[0])).not.toContain('DO UPDATE');
    expect(String(mocks.query.mock.calls[1]?.[0])).toContain('SELECT id, filename');
    expect(String(mocks.query.mock.calls[1]?.[0])).toContain('is_hidden = false');
    expect(String(mocks.query.mock.calls[1]?.[0])).toContain('is_draft = false');
    expect(mocks.query.mock.calls[1]?.[1]).toEqual([1, 55, SHA]);
  });

  it('наблюдатель записи (auditor) получает 403 и не может загрузить изображение, даже если он owner', async () => {
    mocks.isRecordAuditor.mockResolvedValueOnce(true);
    const ownerAuditor = { userId: 1, role: 'owner' as const, isStaff: true };

    await expect(storeRecordImage(ownerAuditor, 55, PNG, 'схема.png'))
      .rejects.toMatchObject({ status: 403, message: 'Роль «наблюдатель» на этой записи — доступно только чтение' });
    expect(mocks.isRecordAuditor).toHaveBeenCalledWith(55, ownerAuditor.userId);
    expect(mocks.putFile).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('не возвращает скрытое или черновиковое вложение при конфликте вставки — отдаёт 409', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await expect(storeRecordImage(memberB, 55, PNG, 'новая.png'))
      .rejects.toMatchObject({ status: 409 });
  });

  it('повторяет вставку, если существующее вложение было удалено между INSERT DO NOTHING и SELECT', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 102, filename: 'новая.png' }] });

    const saved = await storeRecordImage(memberB, 55, PNG, 'новая.png');
    expect(saved.id).toBe(102);
    expect(saved.filename).toBe('новая.png');
    expect(mocks.query).toHaveBeenCalledTimes(3);
  });
});
