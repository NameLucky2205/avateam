import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import type { Viewer } from './records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), getRecord: vi.fn(), getRecordPage: vi.fn(),
  recordReadScopeSql: vi.fn(), readStored: vi.fn(),
}));
vi.mock('./db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('./records.js', () => ({
  getRecord: mocks.getRecord, recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./record-page/model.js', () => ({ getRecordPage: mocks.getRecordPage }));
vi.mock('./files/storage.js', () => ({ readStored: mocks.readStored }));
vi.mock('./logger.js', () => ({ log: () => ({ warn: vi.fn() }) }));

import { exportFilename, exportRecord, exportRecordZip } from './record-export.js';

const external: Viewer = { userId: 7, role: 'member', isStaff: false };
const record = { id: 42, seq: 15, title: 'Проверка', assignees: [{ id: 7, name: 'Иван' }] };
const attachment = { id: 3, filename: 'отчёт.txt', mime: 'text/plain', size: 6, storageKey: 'private-key' };
const createdAt = new Date('2026-09-23T00:00:00Z');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getRecord.mockResolvedValue(record);
  mocks.getRecordPage.mockResolvedValue({ content: '<p>Описание</p>', updatedAt: null });
  mocks.recordReadScopeSql.mockImplementation((_viewer: Viewer, params: unknown[]) => {
    params.push(7);
    return 'AND r.author_id = $2';
  });
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM records r')) return { rows: [{ id: 43, seq: 16, title: 'Подзадача', status: 'Новая' }] };
    if (sql.includes('FROM record_actions')) return { rows: [{ id: 9, author: 'Иван', text: 'Готово', createdAt }] };
    if (sql.includes('FROM record_attachments')) return { rows: [attachment] };
    throw new Error(`Unexpected query: ${sql}`);
  });
  mocks.readStored.mockResolvedValue(Buffer.from('Отчёт'));
});

describe('экспорт карточки (#60231)', () => {
  it.each([exportRecord, exportRecordZip])('отказ в чтении запрещает всю выгрузку (%#)', async (exporter) => {
    mocks.getRecord.mockResolvedValue(null);
    expect(await exporter(42, external)).toBeNull();
    expect(mocks.getRecord).toHaveBeenCalledWith(42, external);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.getRecordPage).not.toHaveBeenCalled();
    expect(mocks.readStored).not.toHaveBeenCalled();
  });

  it.each([exportRecord, exportRecordZip])('ошибка описания не превращается в неполную успешную выгрузку (%#)', async (exporter) => {
    mocks.getRecordPage.mockRejectedValue(new Error('page unavailable'));
    await expect(exporter(42, external)).rejects.toThrow('page unavailable');
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it.each([external, { ...external, isStaff: true }, { ...external, role: 'admin' as const, isStaff: true }])(
    'запросы соблюдают видимость вложенных данных: %j', async (viewer) => {
      await exportRecord(42, viewer);
      // Контракт с БД: нельзя выбрать комментарии/подзадачи шире карточки.
      // Саму политику row_scope проверяют интеграционные record-read-access тесты.
      const [subtasksSql, params] = mocks.query.mock.calls[0]!;
      expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(viewer, params);
      expect(subtasksSql).toContain('AND r.author_id = $2');
      expect(subtasksSql).toContain('r.deleted_at IS NULL');
      expect(params).toEqual([42, 7]);
      const [commentsSql] = mocks.query.mock.calls[1]!;
      expect(commentsSql).toContain('a.is_deleted = false');
      expect(commentsSql.includes('a.is_hidden = false')).toBe(!viewer.isStaff);
    }
  );

  it('сохраняет описание, исполнителей, подзадачи и комментарии, убирает ключ хранилища', async () => {
    const result = await exportRecord(42, external);
    expect(result).toMatchObject({
      record, page: { html: '<p>Описание</p>', updatedAt: null }, assignees: record.assignees,
      subtasks: [{ id: 43, title: 'Подзадача' }],
      comments: [{ id: 9, text: 'Готово', createdAt: createdAt.toISOString() }],
      attachments: [{ id: 3, filename: 'отчёт.txt', mime: 'text/plain', size: 6 }],
    });
    expect(JSON.stringify(result)).not.toContain('private-key');
    expect(result!.attachments[0]).not.toHaveProperty('storageKey');
  });

  it('комментарии из Planfix берут автора из payload.author, очищают заготовки и скрывают пустые (#541)', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM records r')) return { rows: [] };
      if (sql.includes('FROM record_actions')) {
        return {
          rows: [
            { id: 101, author: 'Клиент из Planfix', text: 'Очищенный текст комментария', createdAt },
          ],
        };
      }
      if (sql.includes('FROM record_attachments')) return { rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    });

    const jsonResult = await exportRecord(42, { ...external, isStaff: true });
    const [commentsSql] = mocks.query.mock.calls[1]!;

    // Тот же контракт, что у ленты карточки (records/feed.ts):
    expect(commentsSql).toContain('LEFT JOIN users u ON u.id = a.author_id');
    expect(commentsSql).toContain("CASE WHEN a.payload ? '_planfix' THEN NULLIF(btrim(a.payload->>'author'), '') END");
    expect(commentsSql).toContain("WHEN a.payload ? '_planfix' THEN btrim(");
    expect(commentsSql).toContain(String.raw`\{[a-z]+[0-9]*\}`);
    expect(commentsSql).toContain(String.raw`\[[[:space:]]*\][[:space:]]*:?`);
    expect(commentsSql).toContain("COALESCE(a.payload ? '_planfix', false)");
    expect(jsonResult!.comments).toEqual([
      { id: 101, author: 'Клиент из Planfix', text: 'Очищенный текст комментария', createdAt: createdAt.toISOString() },
    ]);

    const zipResult = await exportRecordZip(42, { ...external, isStaff: true });
    const contents = JSON.parse(execFileSync('python3', ['-c', [
      'import sys, io, zipfile, json',
      'z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))',
      'print(json.dumps({n: z.read(n).decode() for n in z.namelist()}))',
    ].join('\n')], { input: zipResult!.data, encoding: 'utf8' })) as Record<string, string>;
    expect(JSON.parse(contents['task.json']!).comments).toEqual([
      { id: 101, author: 'Клиент из Planfix', text: 'Очищенный текст комментария', createdAt: createdAt.toISOString() },
    ]);
  });

  it.each([false, true])('ZIP читается сторонним распаковщиком; отсутствующий файл: %s', async (missing) => {
    if (missing) mocks.readStored.mockRejectedValue(new Error('ENOENT'));
    const result = await exportRecordZip(42, external);
    expect(result!.filename).toBe('15 Проверка.zip');
    const contents = JSON.parse(execFileSync('python3', ['-c', [
      'import sys, io, zipfile, json',
      'z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))',
      'assert z.testzip() is None',
      'print(json.dumps({n: z.read(n).decode() for n in z.namelist()}))',
    ].join('\n')], { input: result!.data, encoding: 'utf8' })) as Record<string, string>;
    expect(JSON.parse(contents['task.json']!).page.html).toBe('<p>Описание</p>');
    if (missing) {
      expect(contents['НЕ_ВОШЛО.txt']).toContain('отчёт.txt');
      expect(contents).not.toHaveProperty('files/3-отчёт.txt');
    } else {
      expect(contents['files/3-отчёт.txt']).toBe('Отчёт');
    }
  });

  it('#540 · exportFilename не рвёт суррогатную пару эмодзи на 80-м символе и всегда валиден для encodeURIComponent', () => {
    // 79 ASCII-символов + эмодзи (2 кодовые единицы UTF-16) — раньше .slice(0, 80) оставлял одинокий high surrogate.
    const titleWithEmojiAtBoundary = `${'a'.repeat(79)}🔥 хвост`;
    const filename = exportFilename({ id: 42, seq: 15, title: titleWithEmojiAtBoundary }, 'zip');
    expect(filename).toBe(`15 ${'a'.repeat(79)}🔥.zip`);
    expect(() => encodeURIComponent(filename)).not.toThrow();

    // Даже если исходная строка уже содержит битый одинокий суррогат, выгрузка не падает с URIError.
    const brokenTitle = `${'b'.repeat(10)}\uD83Dбитый`;
    const safeFilename = exportFilename({ id: 42, seq: 15, title: brokenTitle }, 'json');
    expect(() => encodeURIComponent(safeFilename)).not.toThrow();
    expect(safeFilename).toContain('\uFFFD');

    // Непечатные управляющие символы и BiDi-переопределения вырезаются, а переводы строк сводятся к пробелу.
    const spoofed = exportFilename({ id: 42, seq: 15, title: 'Отчёт\u202Egpj\u0000\nфинал' }, 'zip');
    expect(spoofed).toBe('15 Отчётgpj финал.zip');
  });
});
