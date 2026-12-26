// #315. Приоритет приходит из меток GitLab при создании от имени участника.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInputOf, prepareRecordCreate } from './validation.js';
import { emit } from '../events.js';
import { getObjectTypeByKey, type ObjectType } from '../metamodel.js';
import { assertCanEditFields, can } from '../permissions.js';

vi.mock('../metamodel.js', async (original) => ({
  ...await original<typeof import('../metamodel.js')>(), getObjectTypeByKey: vi.fn(),
}));
vi.mock('./rights.js', async (original) => ({
  ...await original<typeof import('./rights.js')>(), roleOfActor: async () => 'member',
}));
vi.mock('../permissions.js', async (original) => ({
  ...await original<typeof import('../permissions.js')>(), can: vi.fn(), assertCanEditFields: vi.fn(),
}));

const task = {
  objectTypeKey: 'task', title: 'Проверка', assigneeIds: [],
  data: { _dev: true, _gitlabIssue: { iid: 7 }, priority: 1, severity: 'P1' },
};
const options = { _hiddenBy: '0186_task_priority_duplicates', hidden: true, values: ['P0', 'P1', 'P2', 'P3', 'Важно'] };
const meta = (opts = options): ObjectType => ({
  id: 8, key: 'task', name: 'Задача', base: 'task', status_set_id: null, statuses: [],
  fields: [{ id: 1, key: 'severity', type: 'list', name: 'Важность', position: 0, set_name: '', options: opts }],
});

beforeEach(() => {
  vi.mocked(getObjectTypeByKey).mockResolvedValue(meta());
  vi.mocked(can).mockResolvedValue(true);
  vi.mocked(assertCanEditFields).mockImplementation(async (_ot, role, keys) => {
    if (role === 'member' && keys.some(k => ['severity', 'private'].includes(k))) {
      throw Object.assign(new Error('Нет доступа к полю'), { status: 403 });
    }
  });
});

describe('События загрузки из GitLab', () => {
  it('пишет в аудит оба события и доставляет воркеру только обычное', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 21 }] });
    const client = { query } as unknown as Parameters<typeof emit>[0];
    const event = { accountId: 1, aggregateType: 'record', aggregateId: 10, type: 'record.created', actorId: 9 } as const;
    expect(await emit(client, event, 'audit-only')).toBe(21);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toContain('INSERT INTO domain_events');
    await emit(client, event);
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[1]?.[0]).toContain('INSERT INTO domain_events');
    expect(query.mock.calls[2]?.[0]).toContain('INSERT INTO outbox');
  });
});

describe('Создание задачи из GitLab', () => {
  it('служебная учётка не становится исполнителем, автор-человек — становится', async () => {
    expect((await createInputOf(task, 9, { authorIsAssignee: false })).assigneeIds).toEqual([]);
    expect((await createInputOf(task, 9)).assigneeIds).toEqual([9]);
  });
  it.each(['P0', 'P1', 'P2', 'P3'])('сохраняет системный код %s, проверяя остальные поля участника', async severity => {
    const input = { ...task, data: { ...task.data, severity } };
    const { userData } = await prepareRecordCreate(1, input, 9, 'gitlab');
    expect(userData).toEqual(input.data);
    expect(assertCanEditFields).toHaveBeenLastCalledWith(8, 'member', ['_dev', '_gitlabIssue', 'priority']);
  });
  it('подмена служебных ключей в JSON не даёт прав пользователю', async () => {
    const input = { ...task, origin: 'gitlab', data: { ...task.data, origin: 'gitlab' } };
    await expect(prepareRecordCreate(1, input, 9)).rejects.toMatchObject({ status: 403 });
  });
  it('сохраняет запрет других полей и создания типа', async () => {
    const input = { ...task, data: { ...task.data, private: 'закрыто' } };
    await expect(prepareRecordCreate(1, input, 9, 'gitlab')).rejects.toMatchObject({ status: 403 });
    vi.mocked(can).mockResolvedValue(false);
    await expect(prepareRecordCreate(1, task, 9, 'gitlab')).rejects.toMatchObject({ status: 403 });
  });
  it('проверяет справочник и не разрешает редактирование старых значений', async () => {
    const input = (severity: string) => ({ ...task, data: { ...task.data, severity } });
    await expect(prepareRecordCreate(1, input('P8'), 9, 'gitlab')).rejects.toMatchObject({ status: 400 });
    await expect(prepareRecordCreate(1, input('Важно'), 9, 'gitlab')).rejects.toMatchObject({ status: 403 });
  });
  it.each([{ ...options, hidden: false }, { ...options, _hiddenBy: 'custom' }])(
    'обычный справочник остаётся защищённым', async opts => {
      vi.mocked(getObjectTypeByKey).mockResolvedValue(meta(opts));
      await expect(prepareRecordCreate(1, task, 9, 'gitlab')).rejects.toMatchObject({ status: 403 });
    },
  );
});
