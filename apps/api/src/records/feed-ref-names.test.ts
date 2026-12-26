import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  hiddenFieldKeys: vi.fn(),
  recordVisibleTo: vi.fn(),
  recordReadScopeSql: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
}));

vi.mock('../permissions.js', () => ({
  hiddenFieldKeys: mocks.hiddenFieldKeys,
  redactFeedActions: (actions: unknown[]) => [...actions],
  visibleFieldChanges: (changes: unknown[]) => [...changes],
}));

vi.mock('./scope.js', () => ({
  recordVisibleTo: mocks.recordVisibleTo,
  recordReadScopeSql: mocks.recordReadScopeSql,
}));

vi.mock('../record-history-board.js', () => ({
  boardHistoryText: () => '',
  isBoardHistoryKind: () => false,
  loadBoardNames: async () => new Map(),
}));

import { enrichFieldChangeActions, enrichFieldChangeGroups, listRecordActionsBefore } from './feed.js';
import { recordHistory } from './history.js';
import type { Viewer } from './scope.js';

const ADMIN: Viewer = { userId: 1, role: 'admin', isStaff: true };
const MEMBER: Viewer = { userId: 2, role: 'member', isStaff: true };
const CLIENT: Viewer = { userId: 3, role: 'member', isStaff: false };

beforeEach(() => {
  mocks.query.mockReset();
  mocks.hiddenFieldKeys.mockReset().mockResolvedValue(new Set());
  mocks.recordVisibleTo.mockReset().mockResolvedValue(true);
  mocks.recordReadScopeSql.mockReset().mockImplementation((viewer: Viewer, params: unknown[]) => {
    params.push(viewer.userId);
    return `AND /*scope:${viewer.role}:${viewer.isStaff}*/ r.author_id = $${params.length}`;
  });
});

describe('#6: человеческие имена полей-ссылок в ленте и истории', () => {
  it('подменяет сырые id встроенных и пользовательских полей-ссылок на имена без мутации входа', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM fields')) {
        return {
          rows: [
            { key: 'polzovateli', type: 'employee' },
            { key: 'participants', type: 'users' },
            { key: 'linked_deal', type: 'relation' },
            { key: 'category', type: 'directory' },
            { key: 'priority', type: 'number' },
          ],
        };
      }
      if (sql.includes('FROM users')) {
        return {
          rows: [
            { id: 81, name: 'Сергей', login: 'ivan' },
            { id: 82, name: null, login: 'anna' },
          ],
        };
      }
      if (sql.includes('FROM records')) {
        return {
          rows: [
            { id: 60785, title: 'Портал Продукта' },
            { id: 70001, title: 'Сделка №1' },
          ],
        };
      }
      if (sql.includes('FROM teams')) {
        return { rows: [{ id: 5, name: 'Разработка' }] };
      }
      if (sql.includes('FROM directory_values')) {
        return { rows: [{ id: 12, value: 'Поддержка' }] };
      }
      return { rows: [] };
    });

    const original = [
      {
        id: 100,
        type: 'field_change',
        payload: {
          changes: [
            { key: 'polzovateli', label: 'Пользователи', old: null, new: 81 },
            { key: 'participants', label: 'Участники', old: [81], new: [81, 82] },
            { key: 'projectId', label: 'Проект', old: null, new: 60785 },
            { key: 'teamId', label: 'Команда', old: null, new: 5 },
            { key: 'linked_deal', label: 'Сделка', old: null, new: '70001' },
            { key: 'category', label: 'Категория', old: null, new: 12 },
            { key: 'priority', label: 'Приоритет', old: 2, new: 1 },
          ],
        },
      },
      { id: 101, type: 'comment', text: 'Обычный комментарий', payload: {} },
    ];

    const result = await enrichFieldChangeActions(60903, original, 1);

    const changes = (result[0]!.payload as { changes: Array<{ key: string; old: unknown; new: unknown }> }).changes;
    expect(changes).toEqual([
      { key: 'polzovateli', label: 'Пользователи', old: null, new: 'Сергей' },
      { key: 'participants', label: 'Участники', old: 'Сергей', new: 'Сергей, anna' },
      { key: 'projectId', label: 'Проект', old: null, new: 'Портал Продукта' },
      { key: 'teamId', label: 'Команда', old: null, new: 'Разработка' },
      { key: 'linked_deal', label: 'Сделка', old: null, new: 'Сделка №1' },
      { key: 'category', label: 'Категория', old: null, new: 'Поддержка' },
      { key: 'priority', label: 'Приоритет', old: 2, new: 1 },
    ]);
    expect(result[1]).toEqual(original[1]);
    // Иммутабельность: исходный массив не изменился.
    expect((original[0]!.payload as { changes: Array<{ new: unknown }> }).changes[0]!.new).toBe(81);
    expect((original[0]!.payload as { changes: Array<{ new: unknown }> }).changes[2]!.new).toBe(60785);
  });

  it('не делает запросов к БД, когда среди изменений нет числовых id', async () => {
    const groups = [[{ key: 'title', label: 'Название', old: 'Было', new: 'Стало' }]];
    const result = await enrichFieldChangeGroups(60903, groups, 1);
    expect(result).toEqual(groups);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('оставляет исходный id, если сущность удалена или не найдена', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    const groups = [[{ key: 'projectId', label: 'Проект', old: null, new: 99999 }]];
    const result = await enrichFieldChangeGroups(60903, groups, 1);
    expect(result[0]![0]!.new).toBe(99999);
  });

  it('recordHistory возвращает имена для исторических правок projectId и employee-полей', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM record_actions')) {
        return {
          rows: [
            {
              id: 501,
              type: 'field_change',
              payload: {
                changes: [
                  { key: 'polzovateli', label: 'Пользователи', old: null, new: 81 },
                  { key: 'projectId', label: 'Проект', old: null, new: 60785 },
                ],
              },
              text: null,
              authorId: 1,
              createdAt: '2026-10-20T10:00:00Z',
              authorName: 'Иван Соколов',
            },
          ],
        };
      }
      if (sql.includes('SELECT object_type_id')) {
        return { rows: [{ otId: 1 }] };
      }
      if (sql.includes('FROM fields')) {
        return { rows: [{ key: 'polzovateli', type: 'employee' }] };
      }
      if (sql.includes('FROM users')) {
        return { rows: [{ id: 81, name: 'Сергей', login: 'ivan' }] };
      }
      if (sql.includes('FROM records')) {
        return { rows: [{ id: 60785, title: 'Портал Продукта' }] };
      }
      return { rows: [] };
    });

    const entries = await recordHistory(60903, ADMIN);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.changes).toEqual([
      { key: 'polzovateli', label: 'Пользователи', old: null, new: 'Сергей' },
      { key: 'projectId', label: 'Проект', old: null, new: 'Портал Продукта' },
    ]);
  });

  it('#356: администратор видит название связанного проекта, а ограниченный участник/клиент без прав — нет (остаётся исходный id)', async () => {
    const SECRET_PROJECT_ID = 60785;
    const PUBLIC_RECORD_ID = 70001;

    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM record_actions')) {
        return {
          rows: [
            {
              id: 502,
              type: 'field_change',
              payload: {
                changes: [
                  { key: 'projectId', label: 'Проект', old: null, new: SECRET_PROJECT_ID },
                  { key: 'counterpartyId', label: 'Контрагент', old: null, new: PUBLIC_RECORD_ID },
                ],
              },
              text: null,
              authorId: 1,
              createdAt: '2026-10-20T10:00:00Z',
              authorName: 'Иван Соколов',
            },
          ],
        };
      }
      if (sql.includes('SELECT min(id)')) {
        return { rows: [{ minid: 502 }] };
      }
      if (sql.includes('FROM records r')) {
        // Проверяем, что при переданном viewer SQL фильтрует записи через recordReadScopeSql и deleted_at IS NULL.
        expect(sql).toContain('r.deleted_at IS NULL');
        const viewerId = params?.[1];
        if (viewerId === ADMIN.userId) {
          return {
            rows: [
              { id: SECRET_PROJECT_ID, title: 'Секретный проект' },
              { id: PUBLIC_RECORD_ID, title: 'Публичный контрагент' },
            ],
          };
        }
        // Ограниченный member или портальный client не видят SECRET_PROJECT_ID.
        return {
          rows: [{ id: PUBLIC_RECORD_ID, title: 'Публичный контрагент' }],
        };
      }
      return { rows: [] };
    });

    // 1. Администратор видит оба названия в recordHistory и listRecordActionsBefore.
    const adminHistory = await recordHistory(60903, ADMIN);
    expect(adminHistory[0]!.changes).toEqual([
      { key: 'projectId', label: 'Проект', old: null, new: 'Секретный проект' },
      { key: 'counterpartyId', label: 'Контрагент', old: null, new: 'Публичный контрагент' },
    ]);

    const adminFeed = await listRecordActionsBefore(60903, 999, 10, ADMIN);
    expect((adminFeed.actions[0]!.payload as { changes: unknown[] }).changes).toEqual([
      { key: 'projectId', label: 'Проект', old: null, new: 'Секретный проект' },
      { key: 'counterpartyId', label: 'Контрагент', old: null, new: 'Публичный контрагент' },
    ]);

    // 2. Ограниченный member НЕ получает название секретного проекта (остаётся исходный id).
    const memberHistory = await recordHistory(60903, MEMBER);
    expect(memberHistory[0]!.changes).toEqual([
      { key: 'projectId', label: 'Проект', old: null, new: SECRET_PROJECT_ID },
      { key: 'counterpartyId', label: 'Контрагент', old: null, new: 'Публичный контрагент' },
    ]);

    const memberFeed = await listRecordActionsBefore(60903, 999, 10, MEMBER);
    expect((memberFeed.actions[0]!.payload as { changes: unknown[] }).changes).toEqual([
      { key: 'projectId', label: 'Проект', old: null, new: SECRET_PROJECT_ID },
      { key: 'counterpartyId', label: 'Контрагент', old: null, new: 'Публичный контрагент' },
    ]);

    // 3. Портальный клиент (isStaff: false) также НЕ получает название секретного проекта.
    const clientHistory = await recordHistory(60903, CLIENT);
    expect(clientHistory[0]!.changes).toEqual([
      { key: 'projectId', label: 'Проект', old: null, new: SECRET_PROJECT_ID },
      { key: 'counterpartyId', label: 'Контрагент', old: null, new: 'Публичный контрагент' },
    ]);

    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(ADMIN, expect.any(Array));
    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(MEMBER, expect.any(Array));
    expect(mocks.recordReadScopeSql).toHaveBeenCalledWith(CLIENT, expect.any(Array));
  });
});
