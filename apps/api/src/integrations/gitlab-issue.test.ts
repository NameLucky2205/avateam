// Синхронизация GitLab issue → задача ERP (GitLab #313, #315).
import { describe, expect, it, vi } from 'vitest';
import {
  closeGitLabIssueForRecord,
  detectTaskPageEditedInErp,
  gitLabWriteAccess,
  hashIssuePageHtml,
  reopenGitLabIssueForRecord,
  renderIssuePageHtml,
  ERP_ORIGIN_MARKER,
  ERP_SYNC_USERNAME,
  isErpSyncOrigin,
  normalizeIssueEvent,
  parseGitLabArea,
  parseGitLabPriority,
  parseGitLabSeverity,
  syncGitLabIssue,
  type ExistingIssueLink,
  type GitlabIssueEvent,
  type SyncGitLabIssueDeps,
} from './gitlab-issue.js';
import { sanitizePageHtml } from '../record-page/model.js';

interface FakeRecord {
  id: number;
  dueAt?: string | null;
  title: string;
  statusKey: string;
  data: Record<string, unknown>;
  pageHtml: string;
  pageEditedInErp: boolean;
  deleted: boolean;
}

function createFakeStore() {
  let seq = 100;
  const records = new Map<number, FakeRecord>();
  const links = new Map<string, { recordId: number; issueId: number | null; webUrl: string | null; sourceTag: string | null }>();
  const duplicates: Array<{ fromId: number; toId: number }> = [];
  const statusCalls: Array<{ id: number; statusKey: string; silent?: boolean }> = [];
  const comments: Array<{ recordId: number; text: string; actorId: number }> = [];
  const intakeStates = new Map<number, { state: string; waitAuthorReply: boolean }>();
  const dutyAssigned: Array<{ recordId: number; projectId: number | null | undefined; userId: number }> = [];
  let nextDutyUserId: number | null = null;

  const keyOf = (acc: number, repoPath: string, iid: number) => `${acc}:${repoPath}#${iid}`;

  const deps: SyncGitLabIssueDeps = {
    accountId: vi.fn(async () => 1),
    accountTimezone: vi.fn(async () => 'Asia/Yakutsk'),
    resolveActor: vi.fn(async (_u, _e, silent) => (silent ? 99 : 42)),
    findIssueLink: vi.fn(async (acc, repoPath, iid): Promise<ExistingIssueLink | null> => {
      const link = links.get(keyOf(acc, repoPath, iid));
      if (!link) return null;
      const rec = records.get(link.recordId);
      if (!rec) return null;
      return {
        recordId: rec.id,
        dueAt: rec.dueAt ?? null,
        deleted: rec.deleted,
        statusKey: rec.statusKey,
        title: rec.title,
        data: { ...rec.data },
      };
    }),
    insertIssueLink: vi.fn(async (acc, link) => {
      const k = keyOf(acc, link.repoPath, link.issueIid);
      const existing = links.get(k);
      if (existing) return { inserted: false, winnerRecordId: existing.recordId };
      links.set(k, {
        recordId: link.recordId,
        issueId: link.issueId,
        webUrl: link.webUrl,
        sourceTag: link.sourceTag,
      });
      return { inserted: true, winnerRecordId: link.recordId };
    }),
    rebindIssueLink: vi.fn(async (acc, link) => {
      links.set(keyOf(acc, link.repoPath, link.issueIid), {
        recordId: link.recordId,
        issueId: link.issueId,
        webUrl: link.webUrl,
        sourceTag: link.sourceTag,
      });
    }),
    touchIssueLink: vi.fn(async (acc, repoPath, iid, patch) => {
      const existing = links.get(keyOf(acc, repoPath, iid));
      if (existing) {
        existing.issueId = patch.issueId ?? existing.issueId;
        existing.webUrl = patch.webUrl ?? existing.webUrl;
      }
    }),
    softDeleteOrphanRecord: vi.fn(async (_acc, recordId) => {
      const rec = records.get(recordId);
      if (rec) rec.deleted = true;
    }),
    createTaskRecord: vi.fn(async (input) => {
      seq += 1;
      records.set(seq, {
        id: seq,
        dueAt: input.dueAt ?? null,
        title: input.title,
        statusKey: input.statusKey,
        data: { ...input.data },
        pageHtml: '',
        pageEditedInErp: false,
        deleted: false,
      });
      return { id: seq };
    }),
    updateTaskRecord: vi.fn(async (id, patch) => {
      const rec = records.get(id);
      if (!rec) throw new Error(`missing record ${id}`);
      if (patch.title !== undefined) rec.title = patch.title;
      if (patch.dueAt !== undefined) rec.dueAt = patch.dueAt;
      if (patch.data !== undefined) rec.data = { ...rec.data, ...patch.data };
    }),
    setTaskStatus: vi.fn(async (id, statusKey, _actorId, opts) => {
      const rec = records.get(id);
      if (!rec) throw new Error(`missing record ${id}`);
      rec.statusKey = statusKey;
      statusCalls.push({ id, statusKey, silent: opts.silent });
    }),
    saveTaskPage: vi.fn(async (recordId, html) => {
      const rec = records.get(recordId);
      if (rec) rec.pageHtml = html;
    }),
    isTaskPageEditedInErp: vi.fn(async (recordId) => records.get(recordId)?.pageEditedInErp === true),
    addTaskComment: vi.fn(async (recordId, text, actorId) => {
      comments.push({ recordId, text, actorId });
    }),
    linkDuplicate: vi.fn(async (fromId, toId) => {
      duplicates.push({ fromId, toId });
      return { created: true };
    }),
    resolveOriginal: vi.fn(async (recordId) => recordId),
    ensureIntakeOpen: vi.fn(async (_acc, recordId) => {
      if (!intakeStates.has(recordId)) {
        intakeStates.set(recordId, { state: 'open', waitAuthorReply: false });
      }
    }),
    assignNextDuty: vi.fn(async (_acc, recordId, projectId) => {
      if (nextDutyUserId == null) return null;
      dutyAssigned.push({ recordId, projectId, userId: nextDutyUserId });
      return nextDutyUserId;
    }),
    wakeSnoozedOnAuthorReply: vi.fn(async (_acc, recordId) => {
      const cur = intakeStates.get(recordId);
      if (cur && cur.state === 'snoozed' && cur.waitAuthorReply) {
        intakeStates.set(recordId, { state: 'open', waitAuthorReply: false });
        return true;
      }
      return false;
    }),
  };

  return {
    deps,
    records,
    links,
    duplicates,
    statusCalls,
    comments,
    intakeStates,
    dutyAssigned,
    setNextDutyUserId: (id: number | null) => { nextDutyUserId = id; },
  };
}

describe('parseGitLabPriority и защита от петель', () => {
  it('мапит Приоритет::P0–P3 и P0–P3, при отсутствии метки возвращает null', () => {
    expect(parseGitLabPriority(['Приоритет::P0'])).toEqual({ priority: 1, label: 'P0' });
    expect(parseGitLabPriority(['Приоритет::P1'])).toEqual({ priority: 1, label: 'P1' });
    expect(parseGitLabPriority(['Приоритет::P2'])).toEqual({ priority: 2, label: 'P2' });
    expect(parseGitLabPriority(['Приоритет::P3'])).toEqual({ priority: 3, label: 'P3' });
    expect(parseGitLabPriority(['p2'])).toEqual({ priority: 2, label: 'P2' });
    expect(parseGitLabPriority(['P3', 'Приоритет::P1'])).toEqual({ priority: 1, label: 'P1' });
    expect(parseGitLabPriority(['Модуль::Задачи', 'Баг'])).toBeNull();
    expect(parseGitLabPriority([])).toBeNull();
  });

  it('распознаёт события от erp-sync и маркеры ERP-происхождения', () => {
    expect(isErpSyncOrigin({ authorUsername: ERP_SYNC_USERNAME })).toBe(true);
    expect(isErpSyncOrigin({ authorUsername: 'ERP-Sync' })).toBe(true);
    expect(isErpSyncOrigin({ authorUsername: 'alex', description: `Текст\n${ERP_ORIGIN_MARKER}` })).toBe(true);
    expect(isErpSyncOrigin({ authorUsername: 'alex', description: '<!-- erp-sync id=5 -->' })).toBe(true);
    expect(isErpSyncOrigin({ authorUsername: 'alex', title: '[erp-sync] Задача' })).toBe(true);
    expect(isErpSyncOrigin({ authorUsername: 'alex', title: 'Обычный баг', description: 'Шаги' })).toBe(false);
  });

  it('normalizeIssueEvent разбирает стандартное событие вебхука GitLab', () => {
    const ev: GitlabIssueEvent = {
      object_kind: 'issue',
      user: { username: 'qa-bot', email: 'qa@example.com' },
      project: { path_with_namespace: 'Avateam/Avateam', web_url: 'https://git.example.com/avateam/avateam' },
      object_attributes: {
        id: 9001,
        iid: 313,
        title: 'Вебхук issue',
        description: 'Описание',
        state: 'opened',
        action: 'open',
        url: 'https://git.example.com/avateam/avateam/-/issues/313',
      },
      labels: [{ title: 'Приоритет::P1' }, { title: 'Баг' }],
    };
    const normalized = normalizeIssueEvent(ev);
    expect(normalized).toMatchObject({
      repoPath: 'avateam/avateam',
      iid: 313,
      issueId: 9001,
      title: 'Вебхук issue',
      action: 'open',
      authorUsername: 'qa-bot',
    });
    expect(normalized?.labels).toHaveLength(2);
  });
});

describe('syncGitLabIssue (#313)', () => {
  it('переносит и снимает срок только по явной правке, сохраняет локальную дату при конфликте', async () => {
    const { deps, records } = createFakeStore();
    const ev: GitlabIssueEvent = {
      object_kind: 'issue', project: { path_with_namespace: 'team/test' }, user: { id: 8 },
      object_attributes: { iid: 10, title: 'Пилот', action: 'open', author_id: 7, due_date: '2030-12-20' },
    };
    const sync = (event: GitlabIssueEvent) => syncGitLabIssue(normalizeIssueEvent(event)!, {}, deps);
    await sync(ev);
    const rec = records.get(101)!;
    expect(rec.dueAt).toBe('2030-12-20T14:59:00.000Z');
    const update = { ...ev, object_attributes: { ...ev.object_attributes, action: 'update', due_date: '2030-12-24' } };
    await sync(update);
    expect(rec.dueAt).toBe('2030-12-20T14:59:00.000Z');
    let revision = 0;
    const move = (previous: string | null, current: string | null, version = ++revision) =>
      sync({ ...update, object_attributes: { ...update.object_attributes, updated_at: `2030-01-01 11:00:0${version} UTC` },
        changes: { due_date: { previous, current } } });
    await move('2030-12-20', '2030-12-24');
    expect(rec.dueAt).toBe('2030-12-24T14:59:00.000Z');
    await move('2030-12-24', null);
    expect(rec.dueAt).toBeNull();
    await move('2030-12-20', '2030-12-24', 1);
    expect(rec.dueAt).toBeNull();
    await move(null, '2030-12-25');
    rec.dueAt = '2030-12-25T09:00:00.000Z';
    await move('2030-12-25', '2030-12-26');
    expect(rec.dueAt).toBe('2030-12-25T09:00:00.000Z');
    expect(rec.data._gitlabIssue).toMatchObject({ deadline: { date: '2030-12-26', conflict: true } });
    await move('2030-12-26', '2030-02-31');
    await sync(update);
    expect(rec.data._gitlabIssue).toMatchObject({ deadline: { date: '2030-12-26', conflict: true } });
  });

  it('при доставке Б→В раньше А→Б применяет более свежее событие и затем В→Г', async () => {
    const { deps, records } = createFakeStore();
    const input = { repoPath: 'team/test', iid: 42, title: 'Порядок', action: 'open', dueDate: '2030-12-20',
      updatedAt: '2030-01-01T10:00:00Z' };
    await syncGitLabIssue(input, {}, deps);
    const rec = records.get(101)!;
    const move = (previousDueDate: string, dueDate: string, updatedAt: string) =>
      syncGitLabIssue({ ...input, action: 'update', dueDateChanged: true, previousDueDate, dueDate, updatedAt }, {}, deps);
    await move('2030-12-21', '2030-12-22', '2030-01-01T12:00:00Z');
    await move('2030-12-20', '2030-12-21', '2030-01-01T11:00:00Z');
    expect(rec.dueAt).toBe('2030-12-22T14:59:00.000Z');
    await move('2030-12-22', '2030-12-23', '2030-01-01T13:00:00Z');
    expect(rec.dueAt).toBe('2030-12-23T14:59:00.000Z');
    expect(rec.data._gitlabIssue).toMatchObject({ deadline: { date: '2030-12-23', conflict: false } });
  });

  it('при разрыве цепочки без времени оставляет срок до сверки и не выдаёт запоздалое событие за актуальное', async () => {
    const { deps, records } = createFakeStore();
    const input = { repoPath: 'team/test', iid: 43, title: 'Разрыв', action: 'open', dueDate: '2030-12-20' };
    await syncGitLabIssue(input, {}, deps);
    for (const [previousDueDate, dueDate] of [
      ['2030-12-21', '2030-12-22'], ['2030-12-20', '2030-12-21'], ['2030-12-22', '2030-12-23'],
    ] as const) {
      await syncGitLabIssue({ ...input, action: 'update', dueDateChanged: true, previousDueDate, dueDate }, {}, deps);
      expect(records.get(101)?.dueAt).toBe('2030-12-20T14:59:00.000Z');
      expect(records.get(101)?.data._gitlabIssue).toMatchObject({ deadline: { needsReview: true, conflict: true } });
    }
  });

  it('сохраняет локальную правку между чтением и записью, не маскирует другие ошибки', async () => {
    const { deps, records } = createFakeStore();
    const input = { repoPath: 'team/test', iid: 44, title: 'Сверка', action: 'open', dueDate: '2030-12-20' };
    await syncGitLabIssue(input, {}, deps);
    const rec = records.get(101)!;
    vi.mocked(deps.updateTaskRecord).mockImplementationOnce(async () => {
      rec.dueAt = '2030-12-23T09:00:00.000Z';
      throw Object.assign(new Error('Срок изменился'), { code: 'record_due_changed' });
    });
    const update = { ...input, action: 'update', dueDateChanged: true, dueDate: '2030-12-24' };
    await syncGitLabIssue(update, {}, deps);
    expect(rec.dueAt).toBe('2030-12-23T09:00:00.000Z');
    expect(rec.data._gitlabIssue).toMatchObject({ deadline: { date: update.dueDate, conflict: true } });
    vi.mocked(deps.updateTaskRecord).mockRejectedValueOnce(new Error('Сбой БД'));
    await expect(syncGitLabIssue(update, {}, deps)).rejects.toThrow('Сбой БД');
  });

  it('open создаёт задачу в ERP без приоритета, если метка приоритета отсутствует', async () => {
    const { deps, records } = createFakeStore();
    const res = await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 313,
        issueId: 5001,
        title: 'Починить выгрузку',
        description: 'Шаги воспроизведения',
        state: 'opened',
        action: 'open',
        webUrl: 'https://git.example.com/avateam/avateam/-/issues/313',
        labels: ['Баг', 'Модуль::Задачи'],
        authorUsername: 'alex',
      },
      {},
      deps,
    );

    expect(res).toMatchObject({ outcome: 'created', created: true, recordId: 101, statusTo: 'new', priority: null });
    const rec = records.get(101)!;
    expect(deps.createTaskRecord).toHaveBeenCalledWith(expect.anything(), expect.any(Number), false);
    expect(rec.title).toBe('Починить выгрузку');
    expect(rec.statusKey).toBe('new');
    expect(rec.data._dev).toBe(true);
    expect('priority' in rec.data).toBe(false);
    expect(rec.pageHtml).toContain('avateam/avateam#313');
    expect(rec.pageHtml).toContain('Шаги воспроизведения');
  });

  it('повторная доставка open идемпотентна — создаётся ровно одна запись', async () => {
    const { deps, records } = createFakeStore();
    const input = {
      repoPath: 'avateam/avateam',
      iid: 401,
      title: 'Дублированная доставка',
      description: 'Текст',
      state: 'opened',
      action: 'open' as const,
      labels: ['Приоритет::P2'],
    };

    const first = await syncGitLabIssue(input, {}, deps);
    const second = await syncGitLabIssue(input, {}, deps);

    expect(first).toMatchObject({ outcome: 'created', created: true, recordId: 101, priority: 2 });
    expect(second).toMatchObject({ outcome: 'updated', created: false, recordId: 101, priority: 2 });
    expect(records.size).toBe(1);
    expect(records.get(101)?.data.priority).toBe(2);
  });

  it('конкурентная гонка двух open дедуплицируется по git_issue_links', async () => {
    const { deps, records } = createFakeStore();
    // Имитируем ситуацию, когда другая доставка вставила связку между findIssueLink и insertIssueLink.
    vi.mocked(deps.insertIssueLink).mockResolvedValueOnce({ inserted: false, winnerRecordId: 777 });

    const res = await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 402, title: 'Гонка', action: 'open', state: 'opened' },
      {},
      deps,
    );
    expect(res).toMatchObject({ outcome: 'updated', reason: 'race_dedup', created: false, recordId: 777 });
    expect(records.get(101)?.deleted).toBe(true);
  });

  it('update обновляет заголовок, описание и приоритет, не ломая рабочий статус ERP', async () => {
    const { deps, records, statusCalls } = createFakeStore();
    await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 500, title: 'Черновик', description: 'v1', action: 'open', state: 'opened' },
      {},
      deps,
    );
    // В ERP задачу уже взяли в работу и вручную выставили приоритет.
    records.get(101)!.statusKey = 'in_progress';
    records.get(101)!.data.priority = 1;

    // Обновление без метки приоритета НЕ стирает ручной приоритет и НЕ меняет статус.
    const upd1 = await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 500,
        title: 'Уточнённый заголовок',
        description: 'v2',
        action: 'update',
        state: 'opened',
        labels: ['Баг'],
        titleChanged: true,
        descriptionChanged: true,
      },
      {},
      deps,
    );
    expect(upd1).toMatchObject({ outcome: 'updated', recordId: 101, statusTo: null, priority: null });
    expect(records.get(101)?.title).toBe('Уточнённый заголовок');
    expect(records.get(101)?.statusKey).toBe('in_progress');
    expect(records.get(101)?.data.priority).toBe(1);
    expect(records.get(101)?.pageHtml).toContain('v2');
    expect(statusCalls).toHaveLength(0);

    // Обновление с явной меткой Приоритет::P3 обновляет приоритет.
    const upd2 = await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 500, title: 'Уточнённый заголовок', action: 'update', state: 'opened', labels: ['Приоритет::P3'] },
      {},
      deps,
    );
    expect(upd2.priority).toBe(3);
    expect(records.get(101)?.data.priority).toBe(3);
  });

  it('close переводит задачу в done, а reopen возвращает в new', async () => {
    const { deps, records, statusCalls } = createFakeStore();
    await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 600, title: 'Жизненный цикл', action: 'open', state: 'opened' },
      {},
      deps,
    );

    const closed = await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 600, title: 'Жизненный цикл', action: 'close', state: 'closed' },
      {},
      deps,
    );
    expect(closed).toMatchObject({ outcome: 'updated', recordId: 101, statusTo: 'done' });
    expect(records.get(101)?.statusKey).toBe('done');

    const reopened = await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 600, title: 'Жизненный цикл', action: 'reopen', state: 'opened' },
      {},
      deps,
    );
    expect(reopened).toMatchObject({ outcome: 'updated', recordId: 101, statusTo: 'new' });
    expect(records.get(101)?.statusKey).toBe('new');
    expect(statusCalls).toEqual([
      { id: 101, statusKey: 'done', silent: false },
      { id: 101, statusKey: 'new', silent: false },
    ]);
  });

  it('пропускает события от erp-sync и описания с маркером ERP-происхождения (loop guard)', async () => {
    const { deps, records } = createFakeStore();
    const fromBot = await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 700, title: 'Эхо', action: 'open', state: 'opened', authorUsername: 'erp-sync' },
      {},
      deps,
    );
    const fromMarker = await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 701,
        title: 'Из ERP',
        description: `Создано в ERP\n${ERP_ORIGIN_MARKER}`,
        action: 'open',
        state: 'opened',
        authorUsername: 'dev',
      },
      {},
      deps,
    );

    expect(fromBot).toMatchObject({ outcome: 'ignored', reason: 'loop_guard', recordId: null, created: false });
    expect(fromMarker).toMatchObject({ outcome: 'ignored', reason: 'loop_guard', recordId: null, created: false });
    expect(records.size).toBe(0);
    expect(deps.createTaskRecord).not.toHaveBeenCalled();
  });

  it('поддерживает silent, sourceTag и связывание дублем для backfill (#315)', async () => {
    const { deps, records, links, duplicates } = createFakeStore();
    const res = await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 800, title: 'Старый баг', state: 'opened' },
      { silent: true, sourceTag: 'backfill-2026-12-10', duplicateOfRecordId: 55 },
      deps,
    );

    expect(res).toMatchObject({ outcome: 'created', recordId: 101, duplicateOf: 55 });
    expect(deps.resolveActor).toHaveBeenCalledWith(undefined, undefined, true);
    expect(deps.createTaskRecord).toHaveBeenCalledWith(expect.anything(), expect.any(Number), true);
    expect(records.get(101)?.data._sourceTag).toBe('backfill-2026-12-10');
    expect(links.get('1:avateam/avateam#800')?.sourceTag).toBe('backfill-2026-12-10');
    expect(duplicates).toEqual([{ fromId: 101, toId: 55 }]);
  });
});

describe('защита правок ERP при update из GitLab (#325)', () => {
  const baseEvent = (overrides: Partial<GitlabIssueEvent> = {}): GitlabIssueEvent => ({
    object_kind: 'issue',
    user: { username: 'dev', email: 'dev@example.com' },
    project: { path_with_namespace: 'avateam/avateam', web_url: 'https://git.example.com/avateam/avateam' },
    object_attributes: {
      id: 9325,
      iid: 325,
      title: 'Исходный заголовок GitLab',
      description: 'Исходное описание GitLab',
      state: 'opened',
      action: 'update',
      url: 'https://git.example.com/avateam/avateam/-/issues/325',
    },
    labels: [{ title: 'Приоритет::P2' }],
    ...overrides,
  });

  it('update с changes: { labels } не меняет заголовок ERP и не вызывает saveTaskPage', async () => {
    const { deps, records } = createFakeStore();
    await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 325,
        title: 'Исходный заголовок GitLab',
        description: 'Исходное описание GitLab',
        webUrl: 'https://git.example.com/avateam/avateam/-/issues/325',
        action: 'open',
        state: 'opened',
      },
      {},
      deps,
    );
    // В ERP отредактировали заголовок и страницу задачи.
    records.get(101)!.title = 'Переименовано в ERP';
    records.get(101)!.pageHtml = '<p>Правка в ERP</p>';
    vi.mocked(deps.saveTaskPage).mockClear();
    vi.mocked(deps.updateTaskRecord).mockClear();

    const normalized = normalizeIssueEvent(
      baseEvent({
        changes: { labels: { previous: [], current: [{ title: 'Приоритет::P2' }] } },
      }),
    )!;
    expect(normalized.titleChanged).toBe(false);
    expect(normalized.descriptionChanged).toBe(false);

    await syncGitLabIssue(normalized, {}, deps);

    expect(records.get(101)?.title).toBe('Переименовано в ERP');
    expect(records.get(101)?.pageHtml).toBe('<p>Правка в ERP</p>');
    expect(records.get(101)?.data.priority).toBe(2);
    expect(deps.saveTaskPage).not.toHaveBeenCalled();
    expect(vi.mocked(deps.updateTaskRecord).mock.calls[0]?.[1]).not.toHaveProperty('title');
  });

  it('update с changes: { title } обновляет заголовок и не трогает страницу', async () => {
    const { deps, records } = createFakeStore();
    await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 325,
        title: 'Старый заголовок',
        description: 'v1',
        action: 'open',
        state: 'opened',
      },
      {},
      deps,
    );
    vi.mocked(deps.saveTaskPage).mockClear();

    const normalized = normalizeIssueEvent(
      baseEvent({
        object_attributes: {
          ...baseEvent().object_attributes,
          title: 'Новый заголовок из GitLab',
        },
        changes: { title: { previous: 'Старый заголовок', current: 'Новый заголовок из GitLab' } },
      }),
    )!;
    expect(normalized.titleChanged).toBe(true);
    expect(normalized.descriptionChanged).toBe(false);

    await syncGitLabIssue(normalized, {}, deps);

    expect(records.get(101)?.title).toBe('Новый заголовок из GitLab');
    expect(deps.saveTaskPage).not.toHaveBeenCalled();
  });

  it('update с changes: { description } обновляет страницу, если её не правили в ERP', async () => {
    const { deps, records, comments } = createFakeStore();
    await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 325,
        title: 'Заголовок',
        description: 'v1',
        webUrl: 'https://git.example.com/avateam/avateam/-/issues/325',
        action: 'open',
        state: 'opened',
      },
      {},
      deps,
    );
    records.get(101)!.title = 'Заголовок ERP';
    vi.mocked(deps.saveTaskPage).mockClear();

    const normalized = normalizeIssueEvent(
      baseEvent({
        object_attributes: {
          ...baseEvent().object_attributes,
          description: 'Новое описание из GitLab',
        },
        changes: { description: { previous: 'v1', current: 'Новое описание из GitLab' } },
      }),
    )!;
    expect(normalized.titleChanged).toBe(false);
    expect(normalized.descriptionChanged).toBe(true);

    await syncGitLabIssue(normalized, {}, deps);

    expect(records.get(101)?.title).toBe('Заголовок ERP');
    expect(deps.saveTaskPage).toHaveBeenCalledTimes(1);
    expect(records.get(101)?.pageHtml).toContain('Новое описание из GitLab');
    expect(comments).toHaveLength(0);
  });

  it('update с changes: { description } не перетирает отредактированную в ERP страницу, а пишет комментарий в ленту', async () => {
    const { deps, records, comments } = createFakeStore();
    const issueUrl = 'https://git.example.com/avateam/avateam/-/issues/325';
    await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 325,
        title: 'Заголовок',
        description: 'v1',
        webUrl: issueUrl,
        action: 'open',
        state: 'opened',
      },
      {},
      deps,
    );
    records.get(101)!.pageHtml = '<p>Ручное описание в ERP</p>';
    records.get(101)!.pageEditedInErp = true;
    vi.mocked(deps.saveTaskPage).mockClear();

    const normalized = normalizeIssueEvent(
      baseEvent({
        object_attributes: {
          ...baseEvent().object_attributes,
          description: 'Обновлённое описание в GitLab',
        },
        changes: { description: { previous: 'v1', current: 'Обновлённое описание в GitLab' } },
      }),
    )!;

    await syncGitLabIssue(normalized, {}, deps);

    expect(deps.saveTaskPage).not.toHaveBeenCalled();
    expect(records.get(101)?.pageHtml).toBe('<p>Ручное описание в ERP</p>');
    expect(comments).toEqual([
      {
        recordId: 101,
        text: `Описание issue в GitLab изменено — проверьте отличия: ${issueUrl}`,
        actorId: 42,
      },
    ]);
  });
});

describe('маппинг severity::/area::, intake, дежурный и закрытие GitLab issue (#354, #157)', () => {
  it('parseGitLabSeverity разбирает severity::*, severity::P0–P3 и Приоритет::P0–P3 (выбирает самую высокую критичность)', () => {
    expect(parseGitLabSeverity(['severity::critical'])).toEqual({
      severity: 'critical',
      priority: 1,
      label: 'severity::critical',
    });
    expect(parseGitLabSeverity(['severity::high'])).toEqual({
      severity: 'high',
      priority: 1,
      label: 'severity::high',
    });
    expect(parseGitLabSeverity(['severity::medium'])).toEqual({
      severity: 'medium',
      priority: 2,
      label: 'severity::medium',
    });
    expect(parseGitLabSeverity(['severity::low'])).toEqual({
      severity: 'low',
      priority: 3,
      label: 'severity::low',
    });
    expect(parseGitLabSeverity(['severity::P1'])).toEqual({
      severity: 'high',
      priority: 1,
      label: 'severity::P1',
    });
    expect(parseGitLabSeverity(['Приоритет::P3', 'severity::high'])).toEqual({
      severity: 'high',
      priority: 1,
      label: 'severity::high',
    });
    expect(parseGitLabSeverity(['Баг', 'area::api'])).toBeNull();
  });

  it('parseGitLabArea разбирает area::*, Область::* и Модуль::* (area приоритетнее Модуль)', () => {
    expect(parseGitLabArea(['area::billing'])).toBe('billing');
    expect(parseGitLabArea(['Область::Почта'])).toBe('Почта');
    expect(parseGitLabArea(['Модуль::Задачи'])).toBe('Задачи');
    expect(parseGitLabArea(['Модуль::Задачи', 'area::intake'])).toBe('intake');
    expect(parseGitLabArea(['Баг'])).toBeNull();
  });

  it('при создании issue записывает severity/priority/area/module, открывает intake и назначает дежурного (если не silent)', async () => {
    const { deps, records, intakeStates, dutyAssigned, setNextDutyUserId } = createFakeStore();
    setNextDutyUserId(77);

    const res = await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 910,
        title: 'Сбой оплаты',
        action: 'open',
        state: 'opened',
        labels: ['severity::critical', 'area::billing'],
      },
      { projectId: 12 },
      deps,
    );

    expect(res).toMatchObject({
      outcome: 'created',
      recordId: 101,
      priority: 1,
      severity: 'critical',
      area: 'billing',
      assignedDutyUserId: 77,
    });
    expect(records.get(101)?.data).toMatchObject({
      priority: 1,
      severity: 'P0',
      area: 'billing',
      module: 'billing',
    });
    expect(intakeStates.get(101)).toEqual({ state: 'open', waitAuthorReply: false });
    expect(dutyAssigned).toEqual([{ recordId: 101, projectId: 12, userId: 77 }]);
  });

  it.each([
    ['critical', 'P0'], ['high', 'P1'], ['medium', 'P2'], ['low', 'P3'],
  ])('хранит %s как %s при импорте и закрытии, сохраняет значение без метки', async (level, code) => {
    const { deps, records } = createFakeStore();
    const issue = { repoPath: 'avateam/avateam', iid: 915, title: 'Важность', labels: [`severity::${level}`] };
    const created = await syncGitLabIssue({ ...issue, state: 'opened' }, { silent: true }, deps);
    expect(created.severity).toBe(level);
    const record = records.get(101)!;
    expect(record.data.severity).toBe(code);
    record.data.severity = 'Высокая';
    await syncGitLabIssue({ ...issue, action: 'update', labels: [] }, {}, deps);
    expect(records.get(101)?.data.severity).toBe('Высокая');
    await syncGitLabIssue({ ...issue, action: 'close', state: 'closed' }, {}, deps);
    expect(records.get(101)?.data.severity).toBe(code);
    expect(records.get(101)?.statusKey).toBe('done');
  });

  it('в режиме silent (backfill) не создаёт intake-запись и не назначает дежурного', async () => {
    const { deps, intakeStates, dutyAssigned, setNextDutyUserId } = createFakeStore();
    setNextDutyUserId(77);

    await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 911, title: 'Архивный баг', action: 'open', state: 'opened' },
      { silent: true },
      deps,
    );

    expect(intakeStates.size).toBe(0);
    expect(dutyAssigned).toHaveLength(0);
  });

  it('снимает ожидание ответа только при уточнении описания или переоткрытии автором', async () => {
    const { deps, intakeStates } = createFakeStore();
    await syncGitLabIssue(
      { repoPath: 'avateam/avateam', iid: 912, title: 'Уточнение', action: 'open', state: 'opened' },
      {},
      deps,
    );
    intakeStates.set(101, { state: 'snoozed', waitAuthorReply: true });

    const ev: GitlabIssueEvent = {
      object_kind: 'issue', project: { path_with_namespace: 'avateam/avateam' }, user: { id: 8 },
      object_attributes: { iid: 912, title: 'Уточнение', action: 'update', author_id: 7 },
      changes: { description: { current: 'Уточнение' } },
    };
    expect((await syncGitLabIssue(normalizeIssueEvent(ev)!, {}, deps)).wokeFromSnooze).toBe(false);
    expect((await syncGitLabIssue(normalizeIssueEvent({ ...ev, user: { id: 7 }, changes: {} })!, {}, deps)).wokeFromSnooze).toBe(false);

    const upd = await syncGitLabIssue(
      {
        repoPath: 'avateam/avateam',
        iid: 912,
        title: 'Уточнение',
        action: 'update',
        state: 'opened',
        authorUsername: 'client-user',
        byIssueAuthor: true,
        descriptionChanged: true,
      },
      {},
      deps,
    );

    expect(upd.wokeFromSnooze).toBe(true);
    expect(intakeStates.get(101)).toEqual({ state: 'open', waitAuthorReply: false });
  });

  it('closeGitLabIssueForRecord: постит комментарий с маркером и закрывает issue; без токена или при сбое не падает и не светит токен', async () => {
    const noLink = await closeGitLabIssueForRecord(500, 'Дубль', {
      accountId: async () => 1,
      findLinkAndBaseUrl: async () => null,
      getToken: () => ['glpat', 'secret-value'].join('-'),
      fetchImpl: vi.fn(),
    });
    expect(noLink.synced).toBe(false);

    const noToken = await closeGitLabIssueForRecord(500, 'Не актуально', {
      accountId: async () => 1,
      findLinkAndBaseUrl: async () => ({ repoPath: 'avateam/avateam', issueIid: 354, baseUrl: 'https://git.example.com' }),
      getToken: () => '',
      fetchImpl: vi.fn(),
    });
    expect(noToken.synced).toBe(false);
    expect(noToken.note).toContain('GITLAB_TOKEN');

    const fetchOk = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 201 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const ok = await closeGitLabIssueForRecord(500, 'Не входит в план', {
      accountId: async () => 1,
      findLinkAndBaseUrl: async () => ({ repoPath: 'avateam/avateam', issueIid: 354, baseUrl: 'https://git.example.com' }),
      getToken: () => ['glpat', 'TOPSECRET-999'].join('-'),
      fetchImpl: fetchOk,
    });
    expect(ok.synced).toBe(true);
    expect(fetchOk).toHaveBeenCalledTimes(2);
    expect(String(fetchOk.mock.calls[0]?.[0])).toContain('/api/v4/projects/avateam%2Favateam/issues/354/notes');
    expect(String(fetchOk.mock.calls[0]?.[1]?.body)).toContain(ERP_ORIGIN_MARKER);
    expect(String(fetchOk.mock.calls[1]?.[0])).toContain('/api/v4/projects/avateam%2Favateam/issues/354');
    expect(String(fetchOk.mock.calls[1]?.[1]?.body)).toContain('"state_event":"close"');

    const secret = ['glpat', 'TOPSECRET-999'].join('-');
    const fetchFail = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error(`boom with ${secret}`));
    const failed = await closeGitLabIssueForRecord(500, 'Причина', {
      accountId: async () => 1,
      findLinkAndBaseUrl: async () => ({ repoPath: 'avateam/avateam', issueIid: 354, baseUrl: 'https://git.example.com' }),
      getToken: () => secret,
      fetchImpl: fetchFail,
    });
    expect(failed.synced).toBe(false);
    expect(failed.note).not.toContain(secret);
    expect(failed.note).toContain('[REDACTED]');
  });

  it('reopenGitLabIssueForRecord: открывает issue заново; доступ на запись виден до попытки (#381)', async () => {
    const fetchOk = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 201 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const ok = await reopenGitLabIssueForRecord(500, {
      accountId: async () => 1,
      findLinkAndBaseUrl: async () => ({ repoPath: 'avateam/avateam', issueIid: 354, baseUrl: 'https://git.example.com' }),
      getToken: () => 'test-token',
      fetchImpl: fetchOk,
    });
    expect(ok.synced).toBe(true);
    expect(String(fetchOk.mock.calls[0]?.[1]?.body)).toContain('Возвращено в разбор');
    expect(String(fetchOk.mock.calls[1]?.[1]?.body)).toContain('"state_event":"reopen"');

    expect(gitLabWriteAccess(() => 'test-token')).toEqual({ available: true, reason: null });
    expect(gitLabWriteAccess(() => '  ')).toEqual({ available: false, reason: expect.stringContaining('не настроен') });
  });
});

describe('определение ручной правки описания в ERP (#583)', () => {
  it('hashIssuePageHtml идемпотентен относительно sanitizePageHtml', () => {
    const html = renderIssuePageHtml({
      repoPath: 'avateam/avateam',
      iid: 583,
      description: 'Строка 1 & "кавычки"\nСтрока 2\n\nНовый абзац',
      webUrl: 'https://git.example.com/avateam/avateam/-/issues/583',
      labels: ['Баг', 'Приоритет::P2'],
    });
    expect(hashIssuePageHtml(html)).toBe(hashIssuePageHtml(sanitizePageHtml(html)));
  });

  it('detectTaskPageEditedInErp точно различает ручную правку ERP, синхронизацию другим автором и старые записи', () => {
    const syncedHtml = sanitizePageHtml(renderIssuePageHtml({ repoPath: 'team/app', iid: 1, description: 'v1' }));
    const syncedHash = hashIssuePageHtml(syncedHtml);

    // 1. Нет страницы или updatedAt -> не правлено.
    expect(detectTaskPageEditedInErp(null)).toBe(false);
    expect(detectTaskPageEditedInErp({
      content: syncedHtml, updatedAt: null, linkCreatedAt: new Date(), pageSyncedHash: syncedHash, hasErpPageEdit: false,
    })).toBe(false);

    // 2. Явная правка в ERP (hasErpPageEdit = true) защищает описание независимо от дат и автора.
    expect(detectTaskPageEditedInErp({
      content: syncedHtml,
      updatedAt: new Date('2026-12-01T10:00:00Z'),
      linkCreatedAt: new Date('2026-12-01T10:00:00Z'),
      pageSyncedHash: syncedHash,
      hasErpPageEdit: true,
    })).toBe(true);

    // 3. Содержимое отличается от pageSyncedHash -> правлено в ERP.
    expect(detectTaskPageEditedInErp({
      content: '<p>Ручная правка в ERP</p>',
      updatedAt: new Date('2026-12-01T10:05:00Z'),
      linkCreatedAt: new Date('2026-12-01T10:00:00Z'),
      pageSyncedHash: syncedHash,
      hasErpPageEdit: false,
    })).toBe(true);

    // 4. Содержимое совпадает с pageSyncedHash и нет ERP-правок -> можно синхронизировать даже от другого автора GitLab.
    expect(detectTaskPageEditedInErp({
      content: syncedHtml,
      updatedAt: new Date('2026-12-01T12:00:00Z'),
      linkCreatedAt: new Date('2026-12-01T10:00:00Z'),
      pageSyncedHash: syncedHash,
      hasErpPageEdit: false,
    })).toBe(false);

    // 5. Старая запись без pageSyncedHash: не трогалась после импорта -> false; менялась позже -> true (защита от перезаписи после touchIssueLink).
    expect(detectTaskPageEditedInErp({
      content: syncedHtml,
      updatedAt: new Date('2026-12-01T10:00:00.500Z'),
      linkCreatedAt: new Date('2026-12-01T10:00:00.000Z'),
      pageSyncedHash: null,
      hasErpPageEdit: false,
    })).toBe(false);
    expect(detectTaskPageEditedInErp({
      content: '<p>Старая правка в ERP</p>',
      updatedAt: new Date('2026-12-01T10:05:00.000Z'),
      linkCreatedAt: new Date('2026-12-01T10:00:00.000Z'),
      pageSyncedHash: null,
      hasErpPageEdit: false,
    })).toBe(true);
  });

  it('сохраняет правку ERP после промежуточного вебхука меток (touchIssueLink) и пропускает правки описания от разных авторов GitLab', async () => {
    const store = createFakeStore();
    const pageMeta = new Map<number, { updatedAt: Date; linkCreatedAt: Date; linkUpdatedAt: Date; hasErpPageEdit: boolean }>();

    // Реальная проверка detectTaskPageEditedInErp поверх фейкового хранилища с учётом touchIssueLink и смены автора.
    const deps: SyncGitLabIssueDeps = {
      ...store.deps,
      resolveActor: vi.fn(async (username) => (username === 'alice' ? 10 : username === 'bob' ? 20 : 30)),
      saveTaskPage: vi.fn(async (recordId, html) => {
        const rec = store.records.get(recordId)!;
        rec.pageHtml = sanitizePageHtml(html);
        const curIssue = (rec.data._gitlabIssue ?? {}) as Record<string, unknown>;
        rec.data = { ...rec.data, _gitlabIssue: { ...curIssue, pageSyncedHash: hashIssuePageHtml(html) } };
        const now = new Date();
        const prev = pageMeta.get(recordId);
        pageMeta.set(recordId, {
          updatedAt: now,
          linkCreatedAt: prev?.linkCreatedAt ?? now,
          linkUpdatedAt: prev?.linkUpdatedAt ?? now,
          hasErpPageEdit: prev?.hasErpPageEdit ?? false,
        });
      }),
      touchIssueLink: vi.fn(async (acc, repoPath, iid, patch) => {
        await store.deps.touchIssueLink(acc, repoPath, iid, patch);
        const existing = store.links.get(`${acc}:${repoPath}#${iid}`);
        if (existing) {
          const m = pageMeta.get(existing.recordId);
          // Имитируем, что touchIssueLink сдвинул linkUpdatedAt далеко вперёд относительно правки страницы.
          if (m) m.linkUpdatedAt = new Date(Date.now() + 60_000);
        }
      }),
      isTaskPageEditedInErp: vi.fn(async (recordId) => {
        const rec = store.records.get(recordId);
        const m = pageMeta.get(recordId);
        const issue = rec?.data._gitlabIssue as { pageSyncedHash?: string } | undefined;
        return detectTaskPageEditedInErp({
          content: rec?.pageHtml ?? null,
          updatedAt: m?.updatedAt ?? null,
          linkCreatedAt: m?.linkCreatedAt ?? null,
          pageSyncedHash: issue?.pageSyncedHash ?? null,
          hasErpPageEdit: m?.hasErpPageEdit ?? false,
        });
      }),
    };

    // Сценарий A: Alice создаёт issue в GitLab → Bob и Charlie правят описание в GitLab (разные авторы!) → ERP синхронизирует оба раза.
    const created = await syncGitLabIssue({
      repoPath: 'avateam/avateam',
      iid: 583,
      title: 'Синхронизация',
      description: 'Версия 1',
      action: 'open',
      state: 'opened',
      authorUsername: 'alice',
      labels: ['Баг'],
    }, {}, deps);
    const id = created.recordId!;
    const firstHash = (store.records.get(id)?.data._gitlabIssue as { pageSyncedHash?: string })?.pageSyncedHash;
    expect(firstHash).toBeTruthy();

    // Промежуточная смена меток НЕ сбрасывает pageSyncedHash.
    await syncGitLabIssue({
      repoPath: 'avateam/avateam',
      iid: 583,
      title: 'Синхронизация',
      description: 'Версия 1',
      action: 'update',
      state: 'opened',
      authorUsername: 'bob',
      labels: ['Баг', 'Приоритет::P2'],
      descriptionChanged: false,
    }, {}, deps);
    expect((store.records.get(id)?.data._gitlabIssue as { pageSyncedHash?: string })?.pageSyncedHash).toBe(firstHash);

    // Второй участник (Bob) правит описание в GitLab — должно синхронизироваться, а не блокироваться!
    await syncGitLabIssue({
      repoPath: 'avateam/avateam',
      iid: 583,
      title: 'Синхронизация',
      description: 'Версия 2 от Bob',
      action: 'update',
      state: 'opened',
      authorUsername: 'bob',
      labels: ['Баг', 'Приоритет::P2'],
      descriptionChanged: true,
    }, {}, deps);
    expect(store.records.get(id)?.pageHtml).toContain('Версия 2 от Bob');
    expect(store.comments).toHaveLength(0);

    // Третий участник (Charlie) правит описание в GitLab — тоже синхронизируется!
    await syncGitLabIssue({
      repoPath: 'avateam/avateam',
      iid: 583,
      title: 'Синхронизация',
      description: 'Версия 3 от Charlie',
      action: 'update',
      state: 'opened',
      authorUsername: 'charlie',
      labels: ['Баг', 'Приоритет::P2'],
      descriptionChanged: true,
    }, {}, deps);
    expect(store.records.get(id)?.pageHtml).toContain('Версия 3 от Charlie');
    expect(store.comments).toHaveLength(0);

    // Сценарий B: Alice правит описание вручную в ERP → вебхук смены метки двигает linkUpdatedAt →
    // Alice (тот же автор!) правит описание в GitLab → правки ERP НЕ перезаписываются, пишется комментарий.
    store.records.get(id)!.pageHtml = sanitizePageHtml('<p>Важные заметки из ERP</p>');
    pageMeta.get(id)!.hasErpPageEdit = true;
    pageMeta.get(id)!.updatedAt = new Date();

    await syncGitLabIssue({
      repoPath: 'avateam/avateam',
      iid: 583,
      title: 'Синхронизация',
      description: 'Версия 3 от Charlie',
      action: 'update',
      state: 'opened',
      authorUsername: 'alice',
      labels: ['Баг', 'Приоритет::P1'],
      descriptionChanged: false,
    }, {}, deps);

    await syncGitLabIssue({
      repoPath: 'avateam/avateam',
      iid: 583,
      title: 'Синхронизация',
      description: 'Версия 4 от Alice из GitLab',
      webUrl: 'https://git.example.com/avateam/avateam/-/issues/583',
      action: 'update',
      state: 'opened',
      authorUsername: 'alice',
      labels: ['Баг', 'Приоритет::P1'],
      descriptionChanged: true,
    }, {}, deps);

    expect(store.records.get(id)?.pageHtml).toBe('<p>Важные заметки из ERP</p>');
    expect(store.comments).toEqual([
      {
        recordId: id,
        text: 'Описание issue в GitLab изменено — проверьте отличия: https://git.example.com/avateam/avateam/-/issues/583',
        actorId: 10,
      },
    ]);
  });

  it('сбой saveTaskPage не опережает pageSyncedHash, и повторный вебхук успешно синхронизирует описание', async () => {
    const store = createFakeStore();
    const pageMeta = new Map<number, { updatedAt: Date; linkCreatedAt: Date; hasErpPageEdit: boolean }>();
    let failNextSave = false;

    const deps: SyncGitLabIssueDeps = {
      ...store.deps,
      saveTaskPage: vi.fn(async (recordId, html) => {
        if (failNextSave) {
          failNextSave = false;
          throw new Error('transient db timeout');
        }
        const rec = store.records.get(recordId)!;
        rec.pageHtml = sanitizePageHtml(html);
        const curIssue = (rec.data._gitlabIssue ?? {}) as Record<string, unknown>;
        rec.data = { ...rec.data, _gitlabIssue: { ...curIssue, pageSyncedHash: hashIssuePageHtml(html) } };
        const now = new Date();
        const prev = pageMeta.get(recordId);
        pageMeta.set(recordId, { updatedAt: now, linkCreatedAt: prev?.linkCreatedAt ?? now, hasErpPageEdit: false });
      }),
      isTaskPageEditedInErp: vi.fn(async (recordId) => {
        const rec = store.records.get(recordId);
        const m = pageMeta.get(recordId);
        const issue = rec?.data._gitlabIssue as { pageSyncedHash?: string } | undefined;
        return detectTaskPageEditedInErp({
          content: rec?.pageHtml ?? null,
          updatedAt: m?.updatedAt ?? null,
          linkCreatedAt: m?.linkCreatedAt ?? null,
          pageSyncedHash: issue?.pageSyncedHash ?? null,
          hasErpPageEdit: m?.hasErpPageEdit ?? false,
        });
      }),
    };

    const created = await syncGitLabIssue({
      repoPath: 'avateam/avateam', iid: 584, title: 'Retry sync', description: 'Версия 1', action: 'open', state: 'opened',
    }, {}, deps);
    const id = created.recordId!;
    const v1Hash = (store.records.get(id)?.data._gitlabIssue as { pageSyncedHash?: string })?.pageSyncedHash;

    failNextSave = true;
    await expect(syncGitLabIssue({
      repoPath: 'avateam/avateam', iid: 584, title: 'Retry sync', description: 'Версия 2',
      action: 'update', state: 'opened', descriptionChanged: true,
    }, {}, deps)).rejects.toThrow('transient db timeout');

    // После сбоя saveTaskPage прежний pageSyncedHash сохранился — ретрай не принимает страницу за правку в ERP.
    expect((store.records.get(id)?.data._gitlabIssue as { pageSyncedHash?: string })?.pageSyncedHash).toBe(v1Hash);

    await syncGitLabIssue({
      repoPath: 'avateam/avateam', iid: 584, title: 'Retry sync', description: 'Версия 2',
      action: 'update', state: 'opened', descriptionChanged: true,
    }, {}, deps);
    expect(store.records.get(id)?.pageHtml).toContain('Версия 2');
    expect(store.comments).toHaveLength(0);
  });
});
