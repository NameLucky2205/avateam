// Комплексные unit-тесты для MCP волны 1 (Milestone #25: #318, #319, #320, #321, #322).
// Работают без БД и диска — все доменные зависимости и хранилище замоканы через vi.hoisted.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  fieldRuleCache: vi.fn(),
  getRecord: vi.fn(),
  createRecord: vi.fn(),
  updateRecordWithoutResult: vi.fn(),
  addComment: vi.fn(),
  addAssignee: vi.fn(),
  isRecordAuditor: vi.fn(),
  assertMayChangeTask: vi.fn(),
  recordReadScopeSql: vi.fn(),
  recordVisibleTo: vi.fn(),
  setStatusClosingChildren: vi.fn(),
  assertMayHandleTicket: vi.fn(),
  assertAssignableUsers: vi.fn(),
  assertBoardAccess: vi.fn(),
  assertColumnAccess: vi.fn(),
  moveRecord: vi.fn(),
  addLink: vi.fn(),
  deleteLink: vi.fn(),
  listLinks: vi.fn(),
  putFile: vi.fn(),
  addUploadedAttachment: vi.fn(),
  assertWikiStaff: vi.fn(),
  assertWikiReadable: vi.fn(),
  assertWikiEditable: vi.fn(),
  wikiVisibleSql: vi.fn(),
  canReadHelpdeskKnowledge: vi.fn(),
  helpdeskTeamAccessSql: vi.fn(),
  getPage: vi.fn(),
  createPage: vi.fn(),
  patchPage: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../user-timezone.js', () => ({ datesTimeZone: async () => 'UTC' }));
vi.mock('../metamodel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../metamodel.js')>();
  return { ...actual, accountId: mocks.accountId, listObjectTypes: vi.fn() };
});
vi.mock('../permissions.js', () => ({ can: mocks.can, fieldRuleCache: mocks.fieldRuleCache }));
vi.mock('../records/scope.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../records/scope.js')>();
  return {
    ...actual,
    recordVisibleTo: mocks.recordVisibleTo,
  };
});
vi.mock('../records.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../records.js')>();
  return {
    ...actual,
    getRecord: mocks.getRecord,
    createRecord: mocks.createRecord,
    updateRecordWithoutResult: mocks.updateRecordWithoutResult,
    addComment: mocks.addComment,
    setStatus: vi.fn(),
    addAssignee: mocks.addAssignee,
    removeAssignee: vi.fn(),
    isRecordAuditor: mocks.isRecordAuditor,
    assertMayChangeTask: mocks.assertMayChangeTask,
    assertMayRemoveMembers: vi.fn(),
    recordReadScopeSql: mocks.recordReadScopeSql,
    recordVisibleTo: mocks.recordVisibleTo,
    listRecords: vi.fn(),
    searchRecordsByFilter: vi.fn(),
    getFunnel: vi.fn(),
  };
});
vi.mock('../records-open-children.js', () => ({ setStatusClosingChildren: mocks.setStatusClosingChildren }));
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: mocks.assertMayHandleTicket }));
vi.mock('../assignee-validation.js', () => ({ assertAssignableUsers: mocks.assertAssignableUsers }));
vi.mock('../dev/boards.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/boards.js')>();
  return {
    ...actual,
    listBoards: vi.fn(),
    boardCards: vi.fn(),
    createBoard: vi.fn(),
    removeCard: vi.fn(),
    assertBoardAccess: mocks.assertBoardAccess,
    assertBoardManage: vi.fn(),
    assertColumnAccess: mocks.assertColumnAccess,
    moveRecord: mocks.moveRecord,
    setEstimate: vi.fn(),
  };
});
vi.mock('../links.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../links.js')>();
  return {
    ...actual,
    LINK_KINDS: ['rel', 'depends', 'blocks'],
    addLink: mocks.addLink,
    deleteLink: mocks.deleteLink,
    listLinks: mocks.listLinks,
  };
});
vi.mock('../files/storage.js', () => ({ putFile: mocks.putFile }));
vi.mock('../files/record-attachments.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../files/record-attachments.js')>();
  return {
    ...actual,
    addUploadedAttachment: mocks.addUploadedAttachment,
  };
});
vi.mock('../dev/wiki-access.js', () => ({
  assertWikiStaff: mocks.assertWikiStaff,
  assertWikiReadable: mocks.assertWikiReadable,
  assertWikiEditable: mocks.assertWikiEditable,
  wikiVisibleSql: mocks.wikiVisibleSql,
}));
vi.mock('../helpdesk/knowledge-access.js', () => ({
  canReadHelpdeskKnowledge: mocks.canReadHelpdeskKnowledge,
  helpdeskTeamAccessSql: mocks.helpdeskTeamAccessSql,
}));
vi.mock('../dev/wiki.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/wiki.js')>();
  return {
    ...actual,
    getPage: mocks.getPage,
    createPage: mocks.createPage,
    patchPage: mocks.patchPage,
  };
});

import { findTool, InvalidToolArgs, type McpTool } from './tools.js';
import { keyToolCatalog, READ_ONLY_KEY_TOOLS, DEFAULT_KEY_TOOLS } from './key-policy.js';
import { DEFAULT_AGENT_RULES, isBugRecordCreation, validateBugCreation } from './agent-rules.js';
import { MCP_ATTACHMENT_MAX_BYTES, validateAttachmentInput } from './attachment-tools.js';
import { parseTriagePriority } from './inbox-tools.js';

const STAFF_MEMBER: Viewer = { userId: 42, role: 'member', isStaff: true };
const EXTERNAL_CLIENT: Viewer = { userId: 99, role: 'member', isStaff: false };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(1);
  mocks.can.mockResolvedValue(true);
  mocks.fieldRuleCache.mockReturnValue(async () => new Map());
  mocks.isRecordAuditor.mockResolvedValue(false);
  mocks.assertMayChangeTask.mockResolvedValue(undefined);
  mocks.assertMayHandleTicket.mockResolvedValue(undefined);
  mocks.assertAssignableUsers.mockResolvedValue(undefined);
  mocks.setStatusClosingChildren.mockResolvedValue(undefined);
  mocks.recordReadScopeSql.mockReturnValue('AND TRUE');
  mocks.recordVisibleTo.mockResolvedValue(true);
  mocks.wikiVisibleSql.mockReturnValue('TRUE');
  mocks.helpdeskTeamAccessSql.mockReturnValue('TRUE');
  mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
  mocks.assertWikiStaff.mockImplementation((v: Viewer) => {
    if (!v.isStaff) throw Object.assign(new Error('Вики доступна только сотрудникам'), { status: 403 });
  });
  mocks.query.mockResolvedValue({ rows: [] });
});

// ─── Регистрация всех 11 инструментов волны 1 и политика ключей ───────────────

describe('регистрация инструментов волны 1 и key-policy', () => {
  const WAVE1_TOOLS = [
    'wiki_search', 'wiki_get', 'wiki_create', 'wiki_update',
    'link_records', 'unlink_records', 'list_links',
    'attach_file', 'list_attachments',
    'list_inbox', 'triage_record',
  ] as const;

  const WAVE1_READ_ONLY = ['wiki_search', 'wiki_get', 'list_links', 'list_attachments', 'list_inbox'] as const;
  const WAVE1_WRITE = ['wiki_create', 'wiki_update', 'link_records', 'unlink_records', 'attach_file', 'triage_record'] as const;

  it.each(WAVE1_TOOLS)('%s зарегистрирован и не принимает лишних полей', (name) => {
    const t = tool(name);
    expect(t.description.length).toBeGreaterThan(20);
    expect(t.inputSchema.additionalProperties).toBe(false);
  });

  it('read-only инструменты входят в READ_ONLY_KEY_TOOLS и DEFAULT_KEY_TOOLS, а write — нет', () => {
    const catalog = new Map(keyToolCatalog().map((e) => [e.name, e]));
    for (const name of WAVE1_READ_ONLY) {
      expect(READ_ONLY_KEY_TOOLS).toContain(name);
      expect(DEFAULT_KEY_TOOLS).toContain(name);
      expect(catalog.get(name)).toMatchObject({ readOnly: true, byDefault: true });
    }
    for (const name of WAVE1_WRITE) {
      expect(READ_ONLY_KEY_TOOLS).not.toContain(name);
      expect(DEFAULT_KEY_TOOLS).not.toContain(name);
      expect(catalog.get(name)).toMatchObject({ readOnly: false, byDefault: false });
    }
  });
});

// ─── #318: Вики-инструменты ──────────────────────────────────────────────────

describe('#318 MCP wiki tools', () => {
  it('wiki_search: внешней учётке возвращает явную ошибку доступа (403), а не пустой результат', async () => {
    await expect(tool('wiki_search').handler({ query: 'регламент' }, EXTERNAL_CLIENT))
      .rejects.toMatchObject({ status: 403, message: 'Вики доступна только сотрудникам' });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('wiki_search: при отсутствии доступа к базе знаний поддержки возвращает 403, а не пустой массив', async () => {
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(false);
    await expect(tool('wiki_search').handler({ query: 'FAQ', space: 'helpdesk' }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 403, message: expect.stringContaining('Нет доступа') });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('wiki_search: при отсутствии доступа к разделу parentId возвращает явную ошибку доступа, а не пустой список', async () => {
    mocks.assertWikiReadable.mockRejectedValue(Object.assign(new Error('Страница не найдена'), { status: 404 }));
    await expect(tool('wiki_search').handler({ query: 'секрет', parentId: 77 }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 404 });
    expect(mocks.assertWikiReadable).toHaveBeenCalledWith(77, STAFF_MEMBER);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('wiki_search: находит доступные страницы с серверным фильтром wikiVisibleSql', async () => {
    mocks.query.mockResolvedValue({
      rows: [{ id: 10, title: 'Регламент релизов', kind: 'page', parentId: 2, space: 'wiki', matchedIn: 'title', updatedAt: '2026-12-01T00:00:00Z' }],
    });
    const res = await tool('wiki_search').handler({ query: 'релиз', limit: 15 }, STAFF_MEMBER);
    expect(res).toEqual({
      space: 'wiki',
      count: 1,
      pages: [{ id: 10, title: 'Регламент релизов', kind: 'page', parentId: 2, space: 'wiki', matchedIn: 'title', updatedAt: '2026-12-01T00:00:00Z' }],
    });
    expect(mocks.wikiVisibleSql).toHaveBeenCalledWith('p.id', '$1', STAFF_MEMBER);
  });

  it('wiki_get: при закрытой или недоступной странице возвращает ошибку, а не null', async () => {
    mocks.assertWikiReadable.mockRejectedValue(Object.assign(new Error('Страница не найдена'), { status: 404 }));
    await expect(tool('wiki_get').handler({ pageId: 55 }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 404 });
    expect(mocks.getPage).not.toHaveBeenCalled();
  });

  it('wiki_get: возвращает содержимое и метаданные доступной страницы', async () => {
    mocks.assertWikiReadable.mockResolvedValue({ createdBy: 42, restricted: false, space: 'wiki' });
    mocks.getPage.mockResolvedValue({ id: 55, title: 'API гайд', blocks: [{ type: 'text', html: '<p>Ок</p>' }], space: 'wiki' });
    const res = await tool('wiki_get').handler({ pageId: 55 }, STAFF_MEMBER);
    expect(res).toMatchObject({ id: 55, title: 'API гайд' });
    expect(mocks.getPage).toHaveBeenCalledWith(55, STAFF_MEMBER, 'wiki');
  });

  it('wiki_create: создаёт страницу через createPage с проверкой прав на родителя', async () => {
    mocks.createPage.mockResolvedValue({ id: 101, title: 'Новая статья', parentId: 12, kind: 'page', space: 'wiki' });
    const res = await tool('wiki_create').handler(
      { title: 'Новая статья', content: '<p>Текст</p>', parentId: 12 },
      STAFF_MEMBER,
    );
    expect(res).toMatchObject({ id: 101, title: 'Новая статья' });
    expect(mocks.createPage).toHaveBeenCalledWith(
      { title: 'Новая статья', blocks: [{ type: 'text', html: '<p>Текст</p>' }], parentId: 12, kind: 'page' },
      STAFF_MEMBER,
    );
  });

  it('wiki_update: требует хотя бы одно поле, проверяет assertWikiEditable и фиксирует updatedBy', async () => {
    await expect(tool('wiki_update').handler({ pageId: 10 }, STAFF_MEMBER))
      .rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.assertWikiEditable.mockRejectedValueOnce(Object.assign(new Error('Править может автор или администратор'), { status: 403 }));
    await expect(tool('wiki_update').handler({ pageId: 10, title: 'Новое' }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 403 });
    expect(mocks.patchPage).not.toHaveBeenCalled();

    mocks.assertWikiEditable.mockResolvedValueOnce({ createdBy: 42, restricted: false, space: 'wiki' });
    mocks.patchPage.mockResolvedValueOnce({ updatedAt: '2026-12-10T10:00:00Z' });
    const res = await tool('wiki_update').handler({ pageId: 10, title: 'Новое', content: '<p>Обновлено</p>' }, STAFF_MEMBER);
    expect(res).toEqual({ ok: true, pageId: 10, updatedAt: '2026-12-10T10:00:00Z', updatedBy: 42 });
    expect(mocks.patchPage).toHaveBeenCalledWith(10, { title: 'Новое', html: '<p>Обновлено</p>' }, STAFF_MEMBER);
  });
});

// ─── #319: Связи записей ─────────────────────────────────────────────────────

describe('#319 MCP link tools', () => {
  it('link_records: запрещает связывать с недоступной целевой записью (404)', async () => {
    mocks.getRecord.mockImplementation(async (id: number) => (id === 10 ? { id: 10, objectTypeKey: 'task' } : null));
    await expect(tool('link_records').handler({ sourceId: 10, targetId: 999, kind: 'rel' }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 404 });
    expect(mocks.addLink).not.toHaveBeenCalled();
  });

  it('link_records: запрещает связывать, если нет права edit на тип или роль наблюдатель', async () => {
    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'deal' });
    mocks.can.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(tool('link_records').handler({ sourceId: 10, targetId: 20, kind: 'blocks' }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 403 });
    expect(mocks.addLink).not.toHaveBeenCalled();

    mocks.can.mockResolvedValue(true);
    mocks.isRecordAuditor.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(tool('link_records').handler({ sourceId: 10, targetId: 20, kind: 'depends' }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 403 });
    expect(mocks.addLink).not.toHaveBeenCalled();
  });

  it('add_task_result: добавляет ссылку, не трогая прежние результаты; повтор ничего не пишет', async () => {
    const file = { kind: 'file', attachmentId: 7, title: 'Макет.fig' };
    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'task', data: { results: [file] } });
    const out = await tool('add_task_result').handler(
      { recordId: 10, url: 'https://figma.com/file/abc', title: 'Макет' }, STAFF_MEMBER) as { added: boolean; results: unknown[] };
    expect(out.added).toBe(true);
    expect(out.results).toEqual([file, { kind: 'link', url: 'https://figma.com/file/abc', title: 'Макет' }]);
    expect(mocks.updateRecordWithoutResult).toHaveBeenCalledWith(10, { data: { results: out.results } }, STAFF_MEMBER.userId);

    mocks.updateRecordWithoutResult.mockClear();
    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'task', data: { results: out.results } });
    const again = await tool('add_task_result').handler({ recordId: 10, url: 'https://figma.com/file/abc' }, STAFF_MEMBER) as { added: boolean };
    expect(again.added).toBe(false);
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
  });

  it('add_task_result: отказывает на не-http ссылке, не-задаче и без права правки', async () => {
    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'task', data: {} });
    await expect(tool('add_task_result').handler({ recordId: 10, url: 'javascript:alert(1)' }, STAFF_MEMBER))
      .rejects.toMatchObject({ invalidParams: true });
    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'deal', data: {} });
    await expect(tool('add_task_result').handler({ recordId: 10, url: 'https://example.com' }, STAFF_MEMBER))
      .rejects.toMatchObject({ invalidParams: true });
    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'task', data: {} });
    mocks.can.mockResolvedValueOnce(false);
    await expect(tool('add_task_result').handler({ recordId: 10, url: 'https://example.com' }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 403 });
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
  });

  it('link_records: поддерживает kind="duplicate" и запрещает self-link', async () => {
    await expect(tool('link_records').handler({ sourceId: 10, targetId: 10, kind: 'duplicate' }, STAFF_MEMBER))
      .rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'task' });
    mocks.addLink.mockResolvedValue([{ id: 5, fromId: 10, toId: 20, kind: 'duplicate' }]);
    const res = await tool('link_records').handler({ sourceId: 10, targetId: 20, kind: 'duplicate' }, STAFF_MEMBER);
    expect(mocks.addLink).toHaveBeenCalledWith(10, 20, 'duplicate', STAFF_MEMBER);
    expect(res).toMatchObject({ ok: true, sourceId: 10, targetId: 20, kind: 'duplicate' });
  });

  it('unlink_records: удаляет по linkId или по sourceId+targetId+kind с проверкой прав на обе записи', async () => {
    await expect(tool('unlink_records').handler({}, STAFF_MEMBER)).rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.query.mockResolvedValueOnce({ rows: [{ fromId: 10, toId: 20 }] });
    mocks.getRecord.mockResolvedValue({ id: 10, objectTypeKey: 'task' });
    mocks.deleteLink.mockResolvedValueOnce([]);
    const byId = await tool('unlink_records').handler({ linkId: 5 }, STAFF_MEMBER);
    expect(mocks.deleteLink).toHaveBeenCalledWith(5, STAFF_MEMBER);
    expect(byId).toMatchObject({ ok: true, removedLinkIds: [5] });

    mocks.listLinks.mockResolvedValueOnce([
      { id: 7, fromId: 10, toId: 20, kind: 'blocks' },
      { id: 8, fromId: 10, toId: 20, kind: 'rel' },
    ]);
    mocks.deleteLink.mockResolvedValueOnce([{ id: 8, fromId: 10, toId: 20, kind: 'rel' }]);
    const byPair = await tool('unlink_records').handler({ sourceId: 10, targetId: 20, kind: 'blocks' }, STAFF_MEMBER);
    expect(mocks.deleteLink).toHaveBeenCalledWith(7, STAFF_MEMBER);
    expect(byPair).toMatchObject({ ok: true, removedLinkIds: [7] });
  });

  it('list_links: проверяет доступ к записи и возвращает связи', async () => {
    mocks.getRecord.mockResolvedValueOnce(null);
    await expect(tool('list_links').handler({ recordId: 404 }, STAFF_MEMBER))
      .rejects.toMatchObject({ status: 404 });

    mocks.getRecord.mockResolvedValueOnce({ id: 10, objectTypeKey: 'task' });
    mocks.listLinks.mockResolvedValueOnce([{ id: 1, fromId: 10, toId: 20, kind: 'rel' }]);
    const res = await tool('list_links').handler({ recordId: 10 }, STAFF_MEMBER);
    expect(res).toEqual({ recordId: 10, links: [{ id: 1, fromId: 10, toId: 20, kind: 'rel' }], count: 1 });
  });
});

// ─── #320: Вложения ──────────────────────────────────────────────────────────

describe('#320 MCP attachment tools', () => {
  const sampleBase64 = Buffer.from('error: timeout at /api/records\n', 'utf8').toString('base64');

  it('validateAttachmentInput: пропускает безопасные типы и отклоняет опасные расширения и MIME', () => {
    const ok = validateAttachmentInput({ filename: 'trace.log', mimeType: 'text/plain; charset=utf-8', contentBase64: sampleBase64 });
    expect(ok.filename).toBe('trace.log');
    expect(ok.mimeType).toBe('text/plain');
    expect(ok.buffer.toString('utf8')).toContain('timeout');

    for (const badFile of ['payload.exe', 'run.sh', 'page.html', 'xss.svg', 'script.js', 'noext']) {
      expect(() => validateAttachmentInput({ filename: badFile, mimeType: 'text/plain', contentBase64: sampleBase64 }))
        .toThrow(/Недопустимый тип файла/);
    }

    for (const badMime of ['text/html', 'image/svg+xml', 'application/javascript', 'application/x-msdownload']) {
      expect(() => validateAttachmentInput({ filename: 'safe.txt', mimeType: badMime, contentBase64: sampleBase64 }))
        .toThrow(/Недопустимый MIME-тип/);
    }
  });

  it('validateAttachmentInput: отклоняет файл больше 5 МБ и битый base64', () => {
    const oversized = Buffer.alloc(MCP_ATTACHMENT_MAX_BYTES + 1, 0x61).toString('base64');
    expect(() => validateAttachmentInput({ filename: 'big.log', mimeType: 'text/plain', contentBase64: oversized }))
      .toThrow(/слишком большой/i);

    expect(() => validateAttachmentInput({ filename: 'bad.txt', mimeType: 'text/plain', contentBase64: 'not!valid!base64' }))
      .toThrow(/base64/i);
  });

  it('validateAttachmentInput: сверяет magic bytes для image/* и отклоняет подмены', () => {
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64');
    const htmlBase64 = Buffer.from('<html><script>alert(1)</script></html>', 'utf8').toString('base64');

    const okPng = validateAttachmentInput({ filename: 'screen.png', mimeType: 'image/png', contentBase64: pngBase64 });
    expect(okPng.mimeType).toBe('image/png');

    expect(() => validateAttachmentInput({ filename: 'fake.png', mimeType: 'image/png', contentBase64: htmlBase64 }))
      .toThrow(/не соответствует заявленному типу изображения/);
    expect(() => validateAttachmentInput({ filename: 'mismatch.jpg', mimeType: 'image/jpeg', contentBase64: pngBase64 }))
      .toThrow(/не соответствует заявленному типу изображения/);
  });

  it('attach_file: проверяет права на редактирование и сохраняет через putFile + addUploadedAttachment', async () => {
    mocks.getRecord.mockResolvedValueOnce({ id: 15, objectTypeKey: 'task', rights: { edit: false } });
    await expect(tool('attach_file').handler(
      { recordId: 15, filename: 'error.log', mimeType: 'text/plain', contentBase64: sampleBase64 },
      STAFF_MEMBER,
    )).rejects.toMatchObject({ status: 403 });
    expect(mocks.putFile).not.toHaveBeenCalled();

    mocks.getRecord.mockResolvedValueOnce({ id: 15, objectTypeKey: 'task', rights: { edit: true } });
    mocks.putFile.mockResolvedValueOnce({ storageKey: 'aa/bb/deadbeef', sha256: 'deadbeef', size: 31 });
    mocks.addUploadedAttachment.mockResolvedValueOnce({ id: 701, filename: 'error.log', mimeType: 'text/plain', sizeBytes: 31 });

    const res = await tool('attach_file').handler(
      { recordId: 15, filename: 'error.log', mimeType: 'text/plain', contentBase64: sampleBase64 },
      STAFF_MEMBER,
    );
    expect(mocks.putFile).toHaveBeenCalledTimes(1);
    expect(mocks.addUploadedAttachment).toHaveBeenCalledWith(expect.objectContaining({
      recordId: 15,
      actorId: 42,
      filename: 'error.log',
      mimeType: 'text/plain',
      storageKey: 'aa/bb/deadbeef',
      sha256: 'deadbeef',
    }));
    expect(res).toMatchObject({ ok: true, recordId: 15, attachment: { id: 701, filename: 'error.log', sha256: 'deadbeef' } });
  });

  it('list_attachments: проверяет доступ к записи и возвращает вложения', async () => {
    mocks.getRecord.mockResolvedValueOnce({ id: 15, objectTypeKey: 'task' });
    mocks.query.mockResolvedValueOnce({
      rows: [{ id: 701, filename: 'error.log', mimeType: 'text/plain', sizeBytes: 31, hasContent: true }],
    });
    const res = await tool('list_attachments').handler({ recordId: 15 }, STAFF_MEMBER);
    expect(res).toMatchObject({ recordId: 15, count: 1 });
  });
});

// ─── #321: Разбор входящих (Inbox triage) ────────────────────────────────────

describe('#321 MCP inbox triage tools', () => {
  it('list_inbox: отбирает открытые записи в scope viewer и перечисляет missingFields', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 501, seq: 12, title: 'Падает экспорт', objectTypeKey: 'task',
        statusKey: 'new', statusName: 'Новая', projectId: 3, projectName: 'CRM',
        priority: null, module: '', assigneeCount: 0, createdAt: '2026-12-10T09:00:00Z',
      }],
    });
    const res = await tool('list_inbox').handler({ projectId: 3 }, STAFF_MEMBER) as {
      items: Array<{ id: number; missingFields: string[] }>; count: number;
    };
    expect(mocks.recordReadScopeSql).toHaveBeenCalled();
    expect(res.count).toBe(1);
    expect(res.items[0]!.missingFields).toEqual(['priority', 'module', 'assignee']);
  });

  it('triage_record: требует непустой reason и duplicateOfId для action=duplicate', async () => {
    await expect(tool('triage_record').handler({ recordId: 501, action: 'accept', reason: '   ' }, STAFF_MEMBER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
    await expect(tool('triage_record').handler({ recordId: 501, action: 'duplicate', reason: 'Уже есть' }, STAFF_MEMBER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
    expect(parseTriagePriority('P0')).toEqual({ priority: 1, severity: 'P0' });
    expect(parseTriagePriority('P2')).toEqual({ priority: 2, severity: 'P2' });
    expect(() => parseTriagePriority('P9')).toThrow(InvalidToolArgs);
  });

  it('triage_record(accept): отклоняет недоступного исполнителя до записи полей', async () => {
    mocks.getRecord.mockResolvedValueOnce({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.assertAssignableUsers.mockRejectedValueOnce(Object.assign(new Error('Недоступный исполнитель'), { status: 400 }));

    await expect(tool('triage_record').handler({
      recordId: 501, action: 'accept', reason: 'Проверка', module: 'Экспорт', assigneeId: 77,
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 400 });

    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.addAssignee).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });

  it('triage_record(accept): обновляет поля, назначает исполнителя, кладёт на доску и публикует комментарий от агента', async () => {
    mocks.getRecord.mockResolvedValueOnce({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.assertColumnAccess.mockResolvedValueOnce(9);
    mocks.query.mockResolvedValueOnce({ rows: [{ maxRank: 4 }] });
    mocks.moveRecord.mockResolvedValueOnce({ statusChanged: false });
    mocks.addComment.mockResolvedValueOnce({ id: 501 });

    const res = await tool('triage_record').handler({
      recordId: 501,
      action: 'accept',
      reason: 'Подтверждено в логах прода',
      priority: 'P1',
      module: 'Экспорт',
      assigneeId: 77,
      boardId: 9,
      columnId: 33,
    }, STAFF_MEMBER);

    expect(mocks.updateRecordWithoutResult).toHaveBeenCalledWith(
      501,
      { data: { priority: 1, severity: 'P1', module: 'Экспорт' } },
      42,
    );
    expect(mocks.addAssignee).toHaveBeenCalledWith(501, 77, 'assignee', 42);
    expect(mocks.moveRecord).toHaveBeenCalledWith(501, 33, 42, 5, undefined, STAFF_MEMBER);
    expect(mocks.addComment).toHaveBeenCalledWith(
      501,
      expect.stringContaining('Подтверждено в логах прода'),
      42,
      { viewer: STAFF_MEMBER },
    );
    expect(res).toMatchObject({ ok: true, action: 'accept', priority: 1, severity: 'P1', columnId: 33, commentPosted: true });
  });

  it('triage_record(duplicate): связывает duplicate, комментирует и отменяет запись', async () => {
    mocks.getRecord.mockResolvedValue({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.addLink.mockResolvedValueOnce([]);
    mocks.addComment.mockResolvedValueOnce({ id: 501 });

    const res = await tool('triage_record').handler({
      recordId: 501,
      action: 'duplicate',
      duplicateOfId: 400,
      reason: 'Та же ошибка в карточке #400',
    }, STAFF_MEMBER);

    expect(mocks.addLink).toHaveBeenCalledWith(501, 400, 'duplicate', STAFF_MEMBER);
    expect(mocks.addComment).toHaveBeenCalledWith(
      501,
      expect.stringContaining('#400'),
      42,
      { viewer: STAFF_MEMBER },
    );
    expect(mocks.updateRecordWithoutResult).toHaveBeenCalledWith(
      501,
      { data: { resolution: 'duplicate', duplicateOfId: 400 } },
      42,
    );
    expect(mocks.setStatusClosingChildren).toHaveBeenCalledWith(501, 'cancelled', STAFF_MEMBER, { resolution: 'duplicate' });
    expect(res).toMatchObject({ ok: true, action: 'duplicate', duplicateOfId: 400, resolution: 'duplicate', linked: true, statusTo: 'cancelled', commentPosted: true });
  });

  it('#635 list_inbox исключает записи из Корзины (r.deleted_at IS NULL)', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await tool('list_inbox').handler({ projectId: 3 }, STAFF_MEMBER);
    const [sql] = mocks.query.mock.calls[0] as [string];
    expect(sql).toContain('AND r.deleted_at IS NULL');
    expect(sql).toContain('AND r.delete_requested_at IS NULL');
  });

  it('#636 triage_record(reject): при 409 из-за открытых подзадач не записывает resolution и не публикует комментарий', async () => {
    mocks.getRecord.mockResolvedValueOnce({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.setStatusClosingChildren.mockRejectedValueOnce(
      Object.assign(new Error('У задачи 1 подзадача не завершена'), { status: 409, code: 'open_children' }),
    );

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'reject',
      reason: 'Не актуально',
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 409, code: 'open_children' });

    expect(mocks.setStatusClosingChildren).toHaveBeenCalledTimes(1);
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });

  it('#636 triage_record(duplicate): при 409 из-за открытых подзадач не создаёт связь duplicate, не пишет resolution и не комментирует', async () => {
    mocks.getRecord.mockResolvedValue({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.setStatusClosingChildren.mockRejectedValueOnce(
      Object.assign(new Error('Правило запрещает закрывать задачу с открытыми подзадачами'), { status: 409, code: 'blocked_children' }),
    );

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'duplicate',
      duplicateOfId: 400,
      reason: 'Дубль #400',
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 409, code: 'blocked_children' });

    expect(mocks.setStatusClosingChildren).toHaveBeenCalledTimes(1);
    expect(mocks.addLink).not.toHaveBeenCalled();
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });

  it('#636 triage_record(duplicate): отклоняет цепочку/цикл дублей до отмены статуса', async () => {
    mocks.getRecord.mockResolvedValue({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.query.mockResolvedValueOnce({ rows: [{ kind: 'dup', a: 400, b: 300 }] });

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'duplicate',
      duplicateOfId: 400,
      reason: 'Дубль #400',
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 400, message: expect.stringContaining('#300') });

    expect(mocks.setStatusClosingChildren).not.toHaveBeenCalled();
    expect(mocks.addLink).not.toHaveBeenCalled();
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });

  it('#636 triage_record(dry_run=true): заранее проверяет открытые подзадачи и политику завершения без изменений', async () => {
    // 1. Открытая подзадача при политике confirm без autoCloseChildren → 409 open_children
    mocks.getRecord.mockResolvedValueOnce({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.query
      .mockResolvedValueOnce({ rows: [{ typeKey: 'task', currentActive: true, targetActive: false, accountId: 1, projectId: 3, data: {} }] })
      .mockResolvedValueOnce({ rows: [] }) // account_settings (default confirm)
      .mockResolvedValueOnce({ rows: [{ id: 502, title: 'Подзадача 1', typeKey: 'task', statusSetId: 1, visible: true }] })
      .mockResolvedValueOnce({ rows: [] }); // primaryBoardCascadeRules

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'reject',
      reason: 'Проверка dry_run',
      dry_run: true,
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 409, code: 'open_children' });

    // 2. Открытая подзадача при политике проекта block в action=duplicate dry_run → 409 blocked_children
    mocks.getRecord.mockResolvedValue({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // assertDuplicateLinkAllowed
      .mockResolvedValueOnce({ rows: [{ typeKey: 'task', currentActive: true, targetActive: false, accountId: 1, projectId: 3, data: {} }] })
      .mockResolvedValueOnce({ rows: [{ value: { projects: { '3': { children: 'block', checklist: 'allow' } } } }] })
      .mockResolvedValueOnce({ rows: [{ id: 502, title: 'Подзадача 1', typeKey: 'task', statusSetId: 1, visible: true }] });

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'duplicate',
      duplicateOfId: 400,
      reason: 'Проверка дубля dry_run',
      dry_run: true,
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 409, code: 'blocked_children' });

    // 3. Открытый чек-лист при политике checklist=block → 409 open_checklist
    mocks.getRecord.mockResolvedValueOnce({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          typeKey: 'task', currentActive: true, targetActive: false, accountId: 1, projectId: 3,
          data: { checklist: [{ text: 'Проверить тесты', done: false }] },
        }],
      })
      .mockResolvedValueOnce({ rows: [{ value: { projects: { '3': { children: 'allow', checklist: 'block' } } } }] });

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'reject',
      reason: 'Чек-лист',
      dry_run: true,
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 409, code: 'open_checklist' });

    // 4. Открытая подзадача, но доска имеет autoCloseChildren=true и подзадача видна и доступна → dry_run проходит
    mocks.getRecord.mockResolvedValueOnce({ id: 501, objectTypeKey: 'task', statusKey: 'new' });
    mocks.query
      .mockResolvedValueOnce({ rows: [{ typeKey: 'task', currentActive: true, targetActive: false, accountId: 1, projectId: 3, data: {} }] })
      .mockResolvedValueOnce({ rows: [] }) // default confirm
      .mockResolvedValueOnce({ rows: [{ id: 502, title: 'Подзадача 1', typeKey: 'task', statusSetId: 1, visible: true }] })
      .mockResolvedValueOnce({ rows: [{ autoCloseParent: false, autoCloseChildren: true }] });

    const allowedDry = await tool('triage_record').handler({
      recordId: 501,
      action: 'reject',
      reason: 'Можно закрыть с подзадачей',
      dry_run: true,
    }, STAFF_MEMBER);
    expect(allowedDry).toMatchObject({ dryRun: true, action: 'reject', willSetStatus: 'cancelled' });

    expect(mocks.setStatusClosingChildren).not.toHaveBeenCalled();
    expect(mocks.addLink).not.toHaveBeenCalled();
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });

  it('triage_record(accept): проверяет право ведения обращения даже без boardId/columnId и до записи/dry_run', async () => {
    mocks.getRecord.mockResolvedValue({ id: 501, objectTypeId: 7, objectTypeKey: 'ticket', statusKey: 'new' });
    mocks.assertMayHandleTicket.mockRejectedValue(
      Object.assign(new Error('Обращение ведёт Анна — попросите передать его вам'), { status: 403 }),
    );

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'accept',
      reason: 'Приоритет без доски',
      priority: 'P1',
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('Анна') });

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'accept',
      reason: 'Dry run без доски',
      priority: 'P1',
      dry_run: true,
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 403 });

    expect(mocks.assertMayHandleTicket).toHaveBeenCalledWith(501, { userId: 42, role: 'member' });
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });

  it('triage_record(accept): отклоняет запись с rights.comment=false до любых мутаций и в dry_run', async () => {
    mocks.getRecord.mockResolvedValue({
      id: 501, objectTypeId: 5, objectTypeKey: 'task', statusKey: 'new', rights: { comment: false },
    });

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'accept',
      reason: 'Комментарий запрещён',
      priority: 1,
      module: 'api',
      assigneeId: 77,
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 403, message: 'Комментирование записи запрещено' });

    await expect(tool('triage_record').handler({
      recordId: 501,
      action: 'accept',
      reason: 'Комментарий запрещён (dry_run)',
      dry_run: true,
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 403, message: 'Комментирование записи запрещено' });

    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.addAssignee).not.toHaveBeenCalled();
    expect(mocks.moveRecord).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });

  it('triage_record: отклоняет внешнюю учётку (isStaff=false) для accept, reject и duplicate до чтения и записи', async () => {
    for (const payload of [
      { recordId: 501, action: 'accept', reason: 'Внешний accept' },
      { recordId: 501, action: 'reject', reason: 'Внешний reject', dry_run: true },
      { recordId: 501, action: 'duplicate', duplicateOfId: 400, reason: 'Внешний duplicate' },
    ]) {
      await expect(tool('triage_record').handler(payload, EXTERNAL_CLIENT))
        .rejects.toMatchObject({ status: 403, message: 'Доступно сотрудникам' });
    }
    expect(mocks.getRecord).not.toHaveBeenCalled();
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.setStatusClosingChildren).not.toHaveBeenCalled();
    expect(mocks.addLink).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });

  it('triage_record(duplicate): не раскрывает id скрытых записей в ошибках и фильтрует deleted_at/account_id в SQL', async () => {
    mocks.getRecord.mockResolvedValue({ id: 501, objectTypeId: 5, objectTypeKey: 'task', statusKey: 'new' });
    mocks.recordVisibleTo.mockResolvedValue(false);

    // 1. Цель уже дубль скрытой записи #999
    mocks.query.mockResolvedValueOnce({ rows: [{ kind: 'dup', a: 400, b: 999 }] });
    await expect(tool('triage_record').handler({
      recordId: 501, action: 'duplicate', duplicateOfId: 400, reason: 'Дубль',
    }, STAFF_MEMBER)).rejects.toSatisfy((err: Error & { status?: number }) => {
      expect(err.status).toBe(400);
      expect(err.message).not.toContain('999');
      expect(err.message).toContain('другой записи');
      return true;
    });
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('rf.deleted_at IS NULL');
    expect(sql).toContain('rt.deleted_at IS NULL');
    expect(sql).toContain('rf.account_id = $1');
    expect(sql).toContain('rt.account_id = $1');
    expect(params[0]).toBe(1);

    // 2. Сама запись уже дубль скрытой записи #888
    mocks.query.mockResolvedValueOnce({ rows: [{ kind: 'dup', a: 501, b: 888 }] });
    await expect(tool('triage_record').handler({
      recordId: 501, action: 'duplicate', duplicateOfId: 400, reason: 'Дубль',
    }, STAFF_MEMBER)).rejects.toSatisfy((err: Error & { status?: number }) => {
      expect(err.status).toBe(400);
      expect(err.message).not.toContain('888');
      expect(err.message).toContain('другой записи');
      return true;
    });

    // 3. Сама запись уже оригинал для скрытого дубля #777
    mocks.query.mockResolvedValueOnce({ rows: [{ kind: 'dup', a: 777, b: 501 }] });
    await expect(tool('triage_record').handler({
      recordId: 501, action: 'duplicate', duplicateOfId: 400, reason: 'Дубль',
    }, STAFF_MEMBER)).rejects.toSatisfy((err: Error & { status?: number }) => {
      expect(err.status).toBe(400);
      expect(err.message).not.toContain('777');
      expect(err.message).toContain('другого дубля');
      return true;
    });

    expect(mocks.setStatusClosingChildren).not.toHaveBeenCalled();
    expect(mocks.addLink).not.toHaveBeenCalled();
  });

  it('triage_record: заранее проверяет fieldRuleCache для priority/module/resolution/duplicateOfId до мутации статуса и связей', async () => {
    mocks.getRecord.mockResolvedValue({ id: 501, objectTypeId: 5, objectTypeKey: 'task', statusKey: 'new' });

    // accept с запрещённым редактированием priority
    mocks.fieldRuleCache.mockReturnValueOnce(async () => new Map([['priority', { canView: true, canEdit: false }]]));
    await expect(tool('triage_record').handler({
      recordId: 501, action: 'accept', reason: 'Запрещённое поле', priority: 1, assigneeId: 77,
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('priority') });

    // reject с запрещённым редактированием resolution
    mocks.fieldRuleCache.mockReturnValueOnce(async () => new Map([['resolution', { canView: true, canEdit: false }]]));
    await expect(tool('triage_record').handler({
      recordId: 501, action: 'reject', reason: 'Отклонить',
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('resolution') });

    // duplicate с запрещённым редактированием duplicateOfId
    mocks.fieldRuleCache.mockReturnValueOnce(async () => new Map([['duplicateOfId', { canView: false, canEdit: false }]]));
    await expect(tool('triage_record').handler({
      recordId: 501, action: 'duplicate', duplicateOfId: 400, reason: 'Дубль',
    }, STAFF_MEMBER)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('duplicateOfId') });

    expect(mocks.setStatusClosingChildren).not.toHaveBeenCalled();
    expect(mocks.addLink).not.toHaveBeenCalled();
    expect(mocks.updateRecordWithoutResult).not.toHaveBeenCalled();
    expect(mocks.addAssignee).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });
});

// ─── #322: Правила оформления багов и серверная валидация create_record ──────

describe('#322 правила баг-репортов и валидация create_record', () => {
  it('DEFAULT_AGENT_RULES содержит все 7 обязательных полей бага, шкалу P0–P3, поиск дублей и QA-шаблон', () => {
    for (const phrase of [
      'Где', 'Шаги воспроизведения', 'Фактический результат', 'Ожидаемый результат',
      'Влияние', 'Доказательство', 'Критерий готовности',
      'P0', 'P1', 'P2', 'P3', 'search_records',
      // QA-шаблон и его заголовки сохранены нетронутыми:
      'Зона:', 'Шаги', 'Ожидалось', 'Фактически', 'Улики', 'Источник',
    ]) {
      expect(DEFAULT_AGENT_RULES).toContain(phrase);
    }
  });

  it('validateBugCreation: отклоняет баг без шагов или ожидаемого результата и пропускает полный баг и не-баги', () => {
    expect(isBugRecordCreation({ objectTypeKey: 'task', data: { tags: ['баг'] } })).toBe(true);
    expect(isBugRecordCreation({ objectTypeKey: 'bug', data: {} })).toBe(true);
    expect(isBugRecordCreation({ objectTypeKey: 'task', data: { _dev: true } })).toBe(false);

    // Без обоих полей
    const bothMissing = validateBugCreation({ objectTypeKey: 'task', data: { tags: ['баг'] } });
    expect(bothMissing.ok).toBe(false);
    if (!bothMissing.ok) {
      expect(bothMissing.missing).toEqual(['steps', 'expected']);
      expect(bothMissing.message).toContain('Шаги воспроизведения');
      expect(bothMissing.message).toContain('Ожидаемый результат');
    }

    // Только шаги — не хватает ожидаемого результата
    const noExpected = validateBugCreation({ objectTypeKey: 'task', data: { isBug: true, steps: '1. Открыть карточку' } });
    expect(noExpected.ok).toBe(false);
    if (!noExpected.ok) expect(noExpected.missing).toEqual(['expected']);

    // Пустые HTML-разделы подряд не обманывают проверку
    const emptyHeadings = validateBugCreation({
      objectTypeKey: 'bug',
      data: { description: '<h3>Шаги</h3><h3>Ожидаемый результат</h3>' },
    });
    expect(emptyHeadings.ok).toBe(false);

    // Заполненный баг через структурированные поля
    expect(validateBugCreation({
      objectTypeKey: 'task',
      data: { tags: ['Карточка', 'баг'], steps: '1. Нажать «Сохранить»', expected: 'Запись сохранена без 500' },
    })).toEqual({ ok: true });

    // Заполненный баг через разделы в description
    expect(validateBugCreation({
      objectTypeKey: 'task',
      data: {
        kind: 'баг',
        description: '<h3>Шаги</h3><p>1. Открыть доску</p><h3>Ожидаемый результат</h3><p>Карточки загружаются</p>',
      },
    })).toEqual({ ok: true });

    // Обычная задача и сделка не блокируются
    expect(validateBugCreation({ objectTypeKey: 'task', data: { _dev: true } })).toEqual({ ok: true });
    expect(validateBugCreation({ objectTypeKey: 'deal', data: { amount: 100000 } })).toEqual({ ok: true });
  });

  it('create_record: отклоняет неполный баг до БД, пропускает полный баг и обычную задачу', async () => {
    await expect(tool('create_record').handler({
      objectTypeKey: 'task',
      title: 'Не работает кнопка',
      data: { tags: ['баг'] },
    }, STAFF_MEMBER)).rejects.toBeInstanceOf(InvalidToolArgs);
    expect(mocks.createRecord).not.toHaveBeenCalled();

    mocks.createRecord.mockResolvedValueOnce({ id: 901, title: 'Кнопка не сохраняет' });
    const createdBug = await tool('create_record').handler({
      objectTypeKey: 'task',
      title: 'Кнопка не сохраняет',
      data: {
        tags: ['Карточка', 'баг'],
        priority: 1,
        steps: '1. Открыть задачу\n2. Нажать Сохранить',
        expected: 'Сохранение возвращает 200',
      },
      assigneeIds: [42],
      dueAt: '2026-12-20T12:00:00Z',
    }, STAFF_MEMBER);
    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
    expect(createdBug).toMatchObject({ id: 901 });

    mocks.createRecord.mockResolvedValueOnce({ id: 902, title: 'Обычная задача' });
    const createdTask = await tool('create_record').handler({
      objectTypeKey: 'task',
      title: 'Обычная задача',
      data: { _dev: true },
    }, STAFF_MEMBER);
    expect(mocks.createRecord).toHaveBeenCalledTimes(2);
    expect(createdTask).toMatchObject({ id: 902 });
  });

  it('#352 create_record применяет шаблон до создания и возвращает только разрешённую карточку', async () => {
    const create = tool('create_record');
    expect(create.inputSchema.properties).toHaveProperty('templateId');
    const args = { templateId: 'bug', objectTypeKey: 'task', title: 'Сбой', dueAt: '2027-01-04', assigneeIds: [42] };
    await expect(create.handler(args, STAFF_MEMBER)).rejects.toThrow();
    await expect(create.handler({ ...args, templateId: 'spec', assigneeIds: [], data: { _dev: true } }, STAFF_MEMBER)).rejects.toThrow('исполнитель');
    await expect(create.handler({ ...args, templateId: 'retro', dueAt: undefined }, STAFF_MEMBER)).rejects.toThrow('срок');
    await expect(create.handler({ ...args, objectTypeKey: 'deal' }, STAFF_MEMBER)).rejects.toBeInstanceOf(InvalidToolArgs);
    await expect(create.handler({ ...args, templateId: 7 }, STAFF_MEMBER)).rejects.toMatchObject({ status: 404 });
    expect(mocks.createRecord).not.toHaveBeenCalled();
    mocks.createRecord.mockResolvedValueOnce({ id: 903, data: {} });
    const result = await create.handler({
      ...args, parentId: 9, severity: 'P1', data: { steps: 'Открыть', expected: 'Форма', actual: 'Пусто', evidence: 'Снимок' },
    }, STAFF_MEMBER);
    expect(mocks.createRecord).toHaveBeenCalledWith(expect.objectContaining({
      parentId: 9, title: 'Сбой', data: expect.objectContaining({ severity: 'P1', isBug: true, actual: 'Пусто' }),
    }), 42);
    expect(result).toMatchObject({ id: 903, formattingTodo: expect.any(Array) });
    expect(JSON.stringify(result)).not.toContain('Снимок');
  });

  it('#331 create_record и update_record: принимают и нормализуют severity, component, environment', async () => {
    const createSchemaProps = tool('create_record').inputSchema.properties as Record<string, unknown>;
    expect(createSchemaProps).toHaveProperty('severity');
    expect(createSchemaProps).toHaveProperty('component');
    expect(createSchemaProps).toHaveProperty('environment');

    const updateSchemaProps = tool('update_record').inputSchema.properties as Record<string, unknown>;
    expect(updateSchemaProps).toHaveProperty('severity');
    expect(updateSchemaProps).toHaveProperty('component');
    expect(updateSchemaProps).toHaveProperty('environment');

    // Невалидная серьёзность отклоняется до БД
    await expect(tool('create_record').handler({
      objectTypeKey: 'task',
      title: 'Тест',
      severity: 'P9',
      data: { _dev: true },
    }, STAFF_MEMBER)).rejects.toBeInstanceOf(InvalidToolArgs);
    expect(mocks.createRecord).not.toHaveBeenCalled();

    // Верхнеуровневые поля сливаются и нормализуются в data
    mocks.createRecord.mockResolvedValueOnce({ id: 903, title: 'Критичный баг' });
    await tool('create_record').handler({
      objectTypeKey: 'task',
      title: 'Критичный баг',
      severity: 'crit',
      component: 'Security',
      environment: 'production',
      data: { _dev: true },
    }, STAFF_MEMBER);
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          _dev: true,
          severity: 'P0',
          component: 'security',
          environment: 'prod',
        }),
      }),
      STAFF_MEMBER.userId,
    );
  });
});
