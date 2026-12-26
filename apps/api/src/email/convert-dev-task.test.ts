import { beforeEach, describe, expect, it, vi } from 'vitest';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';

const state = vi.hoisted(() => ({
  sections: ['dev', 'mail'] as string[] | null,
  allowed: new Set<string>(['task:create']),
  createdInput: null as CreationRecord | null,
  txQueries: [] as Array<{ sql: string; params: unknown[] }>,
}));

const client = {
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    state.txQueries.push({ sql, params });
    if (sql.includes('INSERT INTO record_actions')) return { rows: [{ id: 55 }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }),
};

vi.mock('../sections.js', () => ({
  sectionsOfUser: async () => state.sections,
  sectionAllowed: (sections: string[] | null, section: string) => sections === null || sections.includes(section),
}));
vi.mock('../permissions.js', () => ({
  can: async (type: string, _role: string, action: string) => state.allowed.has(`${type}:${action}`),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../user-timezone.js', () => ({ userTimezone: async () => 'Europe/Moscow' }));
vi.mock('./model.js', () => ({
  getMessage: async () => ({ id: 5, subject: '500 ошибка в API', bodyText: 'Stack trace...' }),
}));
vi.mock('../records.js', () => ({
  createRecord: async (input: CreationRecord) => {
    state.createdInput = input;
    await input[finishRecordCreation]?.(client as never, 901);
    return { id: 901 };
  },
  recordVisibleTo: async () => true,
}));
vi.mock('../db.js', () => ({
  tx: async (fn: (c: typeof client) => unknown) => fn(client),
  pool: { query: async () => ({ rows: [] }) },
}));

const { convertMessage } = await import('./convert.js');

const viewer = { userId: 3, role: 'member', isStaff: true };

beforeEach(() => {
  state.sections = ['dev', 'mail'];
  state.allowed = new Set(['task:create']);
  state.createdInput = null;
  state.txQueries.length = 0;
  client.query.mockClear();
});

describe('email convert target=dev_task', () => {
  it('creates a _dev task with optional dueAt/assigneeIds and inserts open dev_intake_state row', async () => {
    const res = await convertMessage(viewer, 5, {
      target: 'dev_task',
      title: '500 ошибка в API',
      contactName: '',
      withContact: false,
    });
    expect(res).toMatchObject({ recordId: 901, objectTypeKey: 'task', contactId: null });
    expect(state.createdInput).toMatchObject({
      objectTypeKey: 'task',
      data: { _dev: true },
      assigneeIds: [],
      dueAt: undefined,
    });
    expect(state.txQueries.some((q) =>
      q.sql.includes('INSERT INTO dev_intake_state') && q.params[0] === 901 && q.params[1] === 1,
    )).toBe(true);
  });

  it('rejects dev_task with 403 when dev section is closed to the user', async () => {
    state.sections = ['mail', 'support'];
    await expect(convertMessage(viewer, 5, {
      target: 'dev_task',
      title: 'Alert',
      contactName: '',
      withContact: false,
    })).rejects.toMatchObject({ status: 403 });
    expect(state.createdInput).toBeNull();
  });

  it('rejects dev_task with 403 when user cannot create tasks', async () => {
    state.allowed = new Set();
    await expect(convertMessage(viewer, 5, {
      target: 'dev_task',
      title: 'Alert',
      contactName: '',
      withContact: false,
    })).rejects.toMatchObject({ status: 403 });
    expect(state.createdInput).toBeNull();
  });
});
