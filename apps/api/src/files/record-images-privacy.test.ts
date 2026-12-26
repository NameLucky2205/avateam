import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), getRecord: vi.fn(), exists: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ getRecord: mocks.getRecord }));
vi.mock('./storage.js', () => ({ putFile: vi.fn(), exists: mocks.exists }));
import { resolveImageForViewer } from './record-images.js';
const key = 'a'.repeat(64);
const client = { userId: 2, role: 'member' as const, isStaff: false };
const privateFile = { recordId: 10, filename: 'секрет.png', mimeType: 'image/png', storageKey: 'aa/secret',
  isHidden: true, isDraft: false, uploadedBy: 1 };
beforeEach(() => { vi.clearAllMocks(); mocks.getRecord.mockResolvedValue({ id: 10 }); mocks.exists.mockResolvedValue(true); });
describe('SHA-адрес соблюдает видимость файла комментария', () => {
  it('доступная запись не открывает клиенту внутренний файл', async () => {
    mocks.query.mockResolvedValue({ rows: [privateFile] });
    expect(await resolveImageForViewer(client, key)).toBeNull();
    expect(mocks.getRecord).not.toHaveBeenCalled();
  });
  it('чужой черновик не открывается даже другому сотруднику', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...privateFile, isDraft: true }] });
    expect(await resolveImageForViewer({ ...client, isStaff: true }, key)).toBeNull();
  });
  it('общедоступная копия тех же байтов остаётся доступной по своим правам', async () => {
    mocks.query.mockResolvedValue({ rows: [privateFile, { ...privateFile, recordId: 20, isHidden: false }] });
    expect(await resolveImageForViewer(client, key)).toMatchObject({ filename: 'секрет.png' });
    expect(mocks.getRecord).toHaveBeenCalledWith(20, client);
  });
  it('HTML и SVG не отдаются inline через /api/files/:key', async () => {
    mocks.query.mockResolvedValue({
      rows: [
        { ...privateFile, isHidden: false, filename: 'xss.html', mimeType: 'text/html' },
        { ...privateFile, isHidden: false, filename: 'xss.svg', mimeType: 'image/svg+xml' },
      ],
    });
    expect(await resolveImageForViewer(client, key)).toBeNull();
    expect(String(mocks.query.mock.calls[0]?.[0])).toContain("mime_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')");
  });
});
