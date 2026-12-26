import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import type { Viewer } from './records.js';
import { finishTaskTemplate } from './task-template-rules.js';
import { applyTaskTemplate, deleteTaskTemplate, listTaskTemplates, prepareTaskTemplate, saveTaskTemplate } from './task-templates.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), can: vi.fn(), get: vi.fn(), create: vi.fn(), check: vi.fn(), notify: vi.fn(), emit: vi.fn(),
}));
vi.mock('./db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('./metamodel.js', () => ({
  accountId: async () => 1, getObjectTypeByKey: async () => ({ id: 20 }), initialStatus: () => ({ id: 5 }),
}));
vi.mock('./permissions.js', () => ({ can: mocks.can }));
vi.mock('./records.js', () => ({ getRecord: mocks.get, createRecord: mocks.create, checkRecordCreate: mocks.check }));
vi.mock('./user-timezone.js', () => ({ datesTimeZone: async () => 'UTC' }));
vi.mock('./calc.js', () => ({ computeCalcForRecord: async () => ({}) }));
vi.mock('./notifications.js', () => ({ notifyMany: mocks.notify }));
vi.mock('./events.js', () => ({ emit: mocks.emit }));

const actor: Viewer = { userId: 7, role: 'member', isStaff: true };
const task = { objectTypeKey: 'task', assigneeIds: [7], dueAt: '2027-01-03', data: {}, projectId: 40 };
const stored = { title: 'Поставка', children: [{ title: 'Заказ', checklist: ['Связаться с поставщиком'] }] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
  mocks.can.mockResolvedValue(true);
  mocks.get.mockResolvedValue({ objectTypeKey: 'project', teamId: 12 });
  mocks.create.mockResolvedValue({ id: 91 });
});

describe('задача из карточки #31', () => {
  const parent = { objectTypeKey: 'deal', projectId: 40, rights: { edit: true, addChild: true } };
  const input = { parentId: 60, projectId: 40, dueAt: task.dueAt, assigneeIds: [9, 7] };

  it.each(['deal', 'contract'])('проверяет %s и передаёт связь, проект и исполнителей общему созданию', async objectTypeKey => {
    mocks.get.mockResolvedValueOnce({ ...parent, objectTypeKey });
    await applyTaskTemplate(actor, 'spec', input);
    expect(mocks.get).toHaveBeenNthCalledWith(1, 60, actor);
    expect(mocks.get).toHaveBeenNthCalledWith(2, 40, actor);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      objectTypeKey: 'task', teamId: 12, projectId: 40, parentId: 60, assigneeIds: [9, 7],
    }), 7);
    const query = vi.fn().mockResolvedValue({ rowCount: 1 });
    await mocks.create.mock.calls[0]![0][finishTaskTemplate]({ query }, 91, 40, 12);
    expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining('FOR SHARE OF r'), [60, 1, 40]);
  });

  it.each([
    [null, 404], [{ ...parent, deletedAt: '2026-01-01' }, 404], [{ ...parent, objectTypeKey: 'contact' }, 404],
    [{ ...parent, rights: { edit: false, addChild: true } }, 403], [{ ...parent, rights: { edit: true, addChild: false } }, 403],
    [{ ...parent, projectId: 90 }, 409],
  ] as const)('отклоняет недоступную или неподходящую запись %o', async (record, status) => {
    mocks.get.mockResolvedValue(record);
    await expect(applyTaskTemplate(actor, 'spec', input)).rejects.toMatchObject({ status });
    await expect(listTaskTemplates(actor, 40, 60)).rejects.toMatchObject({ status });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('не позволяет убрать скрытый проект из запроса и унаследовать его при записи', async () => {
    mocks.get.mockResolvedValueOnce(parent).mockResolvedValueOnce(null).mockResolvedValueOnce(parent);
    await expect(applyTaskTemplate(actor, 'spec', input)).rejects.toMatchObject({ status: 404 });
    await expect(applyTaskTemplate(actor, 'spec', { ...input, projectId: null })).rejects.toMatchObject({ status: 409 });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('проверяет создание до чтения родителя и подбора шаблонов', async () => {
    mocks.can.mockResolvedValue(false);
    await expect(listTaskTemplates(actor, 40, 60)).rejects.toMatchObject({ status: 403 });
    await expect(applyTaskTemplate({ ...actor, isStaff: false }, 'spec', input)).rejects.toMatchObject({ status: 403 });
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it('при переносе карточки отменяет транзакцию до записи подзадач и ленты шаблона', async () => {
    mocks.get.mockResolvedValueOnce({ ...parent, projectId: null });
    await applyTaskTemplate(actor, 'spec', { ...input, projectId: null });
    const query = vi.fn().mockResolvedValue({ rowCount: 0 });
    await expect(mocks.create.mock.calls[0]![0][finishTaskTemplate]({ query }, 91, null, 12)).rejects.toMatchObject({ status: 409 });
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('область и применение шаблонов #352', () => {
  it('показывает общие шаблоны, а проектные ограничивает видимым выбранным проектом', async () => {
    const list = await listTaskTemplates(actor);
    expect(list.map(item => item.id)).toEqual(['bug', 'spec', 'retro']);
    expect(mocks.query).toHaveBeenLastCalledWith(expect.stringContaining('project_id IS NULL OR project_id=$2'), [1, null]);
    await listTaskTemplates(actor, 40);
    expect(mocks.get).toHaveBeenCalledWith(40, actor);
    expect(mocks.query).toHaveBeenLastCalledWith(expect.any(String), [1, 40]);
  });
  it('закрытый проект не раскрывает шаблоны даже по известному номеру', async () => {
    mocks.get.mockResolvedValue(null);
    await expect(listTaskTemplates(actor, 40)).rejects.toMatchObject({ status: 404 });
    await expect(saveTaskTemplate(actor, 'Заказ', stored, 7, 40)).rejects.toMatchObject({ status: 404 });
    await expect(deleteTaskTemplate(actor, 7, 40)).rejects.toMatchObject({ status: 404 });
    await expect(prepareTaskTemplate(actor, 7, task)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('проверяет область, автора и аккаунт при правке и удалении', async () => {
    await expect(saveTaskTemplate(actor, 'Заказ', stored, 12, 40)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('project_id IS NOT DISTINCT FROM $7'),
      [12, 1, 'Заказ', expect.any(String), 7, false, 40]);
    await expect(deleteTaskTemplate(actor, 12, 40)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('project_id IS NOT DISTINCT FROM $5'),
      [12, 1, 7, false, 40]);
  });
  it('сохраняет шаблон с привязкой к проекту и отклоняет применение из другого', async () => {
    await saveTaskTemplate(actor, 'Заказ', stored, undefined, 40);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO task_templates'),
      [1, 'Заказ', expect.any(String), 7, 40]);
    await expect(prepareTaskTemplate(actor, 12, { ...task, projectId: 99 })).rejects.toMatchObject({ status: 404 });
    expect(mocks.query).toHaveBeenLastCalledWith(expect.stringContaining('project_id IS NULL OR project_id=$3'), [12, 1, 99]);
  });
  it('основную задачу создаёт через createRecord с доступным проектом, командой, исполнителем и сроком', async () => {
    const result = await applyTaskTemplate(actor, 'bug', {
      assigneeIds: [7], projectId: 40, dueAt: task.dueAt, title: 'Нет формы',
      bug: { steps: 'Открыть', expected: 'Форма', actual: 'Пусто', evidence: 'Видео' },
    });
    expect(result).toEqual({ id: 91, created: 1 });
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 40, teamId: 12, title: 'Нет формы', assigneeIds: [7], dueAt: expect.stringContaining('2027-01-03'),
      data: expect.objectContaining({ isBug: true, steps: 'Открыть', evidence: 'Видео', checklist: expect.any(Array) }),
    }), 7);
  });
  it('проверяет подзадачи заранее, а пишет их в транзакции родителя с его проектом и командой', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ body: stored }] });
    const { record, created } = await prepareTaskTemplate(actor, 9, task);
    expect(created).toBe(2);
    expect(mocks.check).toHaveBeenCalledWith(expect.objectContaining({ title: 'Заказ', projectId: 40 }), 7);
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 92 }] });
    await record[finishTaskTemplate]!({ query } as unknown as PoolClient, 91, 40, 12);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO records('),
      [1, 20, 'Заказ', 5, 40, 91, 7, 12, expect.any(String), expect.any(String), null]);
    expect(mocks.emit).toHaveBeenCalledOnce();
  });
  it('не создаёт основную задачу при отказе на подзадаче и не раскрывает шаблоны внешним пользователям', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ body: stored }] });
    mocks.check.mockRejectedValueOnce(new Error('Нет доступа к полю'));
    await expect(applyTaskTemplate(actor, 9, { assigneeIds: [7], dueAt: task.dueAt })).rejects.toThrow('Нет доступа к полю');
    expect(mocks.create).not.toHaveBeenCalled();
    await expect(listTaskTemplates({ ...actor, isStaff: false })).rejects.toMatchObject({ status: 403 });
    await expect(prepareTaskTemplate({ ...actor, isStaff: false }, 'spec', task)).rejects.toMatchObject({ status: 403 });
  });
});
