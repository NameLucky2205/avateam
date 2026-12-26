import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createIntakeBug, intakeBugSchema } from './intake-task.js';
import { finishTaskTemplate, type TemplateRecord } from '../task-template-rules.js';
import type { PoolClient } from 'pg';

const m = vi.hoisted(() => ({ sections: vi.fn(), prepare: vi.fn(), create: vi.fn(), query: vi.fn(), finish: vi.fn(), insert: vi.fn() }));
vi.mock('../sections.js', () => ({
  sectionsOfUser: m.sections,
  sectionAllowed: (sections: string[] | null, key: string) => sections === null || sections.includes(key),
}));
vi.mock('../records.js', () => ({ createRecord: m.create }));
vi.mock('../task-templates.js', () => ({ prepareTaskTemplate: m.prepare }));

const viewer = { userId: 7, role: 'member' as const, isStaff: true };
const input = { steps: 'Открыть', expected: 'Видна форма', dueAt: '2027-01-02' };
const client = { query: m.query } as unknown as PoolClient;

beforeEach(() => {
  vi.clearAllMocks();
  m.sections.mockResolvedValue(null);
  m.insert.mockResolvedValue(45);
  m.prepare.mockResolvedValue({ record: { [finishTaskTemplate]: m.finish } });
  m.create.mockImplementation(async (record: TemplateRecord) => {
    await record[finishTaskTemplate]!(client, 99, null, null);
    return { id: 99 };
  });
});

describe('Задача из репорта', () => {
  it('требует шаги, ожидание и срок и не принимает произвольного исполнителя', () => {
    expect(intakeBugSchema.safeParse({ ...input, steps: '  ' }).success).toBe(false);
    expect(intakeBugSchema.safeParse({ ...input, expected: '' }).success).toBe(false);
    expect(intakeBugSchema.safeParse({ ...input, dueAt: undefined }).success).toBe(false);
    expect(intakeBugSchema.safeParse({ ...input, assigneeId: 1 }).success).toBe(false);
  });

  it('не создаёт задачу от внешнего пользователя и без назначенного ответственного', async () => {
    await expect(createIntakeBug({ ...viewer, isStaff: false }, 1, 8, 'Ошибка', input, m.insert))
      .rejects.toMatchObject({ status: 403 });
    await expect(createIntakeBug(viewer, 1, null, 'Ошибка', input, m.insert)).rejects.toMatchObject({ status: 409 });
    expect(m.create).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });

  it('использует права автора, шаблон бага и одну транзакцию для отчёта, ленты и входящих', async () => {
    await expect(createIntakeBug(viewer, 1, 8, 'Пустое окно', input, m.insert)).resolves.toEqual({ id: 45, taskId: 99 });
    expect(m.prepare).toHaveBeenCalledWith(viewer, 'bug', {
      objectTypeKey: 'task', assigneeIds: [8], title: 'Пустое окно', dueAt: input.dueAt,
      data: { _dev: true, steps: input.steps, expected: input.expected, actual: 'Пустое окно' },
    });
    expect(m.create).toHaveBeenCalledWith(expect.anything(), 7);
    expect(m.finish).toHaveBeenCalledWith(client, 99, null, null);
    expect(m.insert).toHaveBeenCalledWith(client, 99);
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining('dev_intake_state'), [99, 1]);
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining('record_actions'), [
      99, 7, expect.stringContaining('№45'), JSON.stringify({ kind: 'bug_report', reportId: 45 }),
    ]);
  });

  it('не создаёт задачу при закрытом разделе разработки', async () => {
    m.sections.mockResolvedValueOnce(['crm']);
    await expect(createIntakeBug(viewer, 1, 8, 'Ошибка', input, m.insert)).rejects.toMatchObject({ status: 403 });
    expect(m.sections).toHaveBeenCalledWith(viewer.userId);
    expect(m.prepare).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });

  it('передаёт сбой записи в транзакцию, не подтверждая приём репорта', async () => {
    m.insert.mockRejectedValueOnce(new Error('Ошибка сохранения'));
    await expect(createIntakeBug(viewer, 1, 8, 'Ошибка', input, m.insert)).rejects.toThrow('Ошибка сохранения');
    expect(m.query).not.toHaveBeenCalled();
  });
});
