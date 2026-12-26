import { describe, expect, it, vi } from 'vitest';
import { assertTaskDeadlines } from './subtask-deadlines.js';

const old = { id: 8, parentId: 7, dueAt: new Date('2030-01-02T03:00:00Z') };

describe('проверка сроков задач', () => {
  it('сохранение прежнего срока и родителя не затрагивает старые записи', async () => {
    const query = vi.fn();
    await assertTaskDeadlines({ query }, 3, { dueAt: '2030-01-02T12:00:00+09:00', parentId: 7 }, old);
    await assertTaskDeadlines({ query }, 3, { parentId: null }, old);
    await assertTaskDeadlines({ query }, 3, { dueAt: null, parentId: 7 }, old);
    await assertTaskDeadlines({ query }, 3, { parentId: 7 });
    expect(query).not.toHaveBeenCalled();
  });

  it('при переносе проверяет прежний срок относительно нового родителя', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ late: true }] });
    await expect(assertTaskDeadlines({ query }, 3, { parentId: 21 }, old))
      .rejects.toMatchObject({ status: 400, code: 'subtask_due_after_parent' });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FOR SHARE OF r NOWAIT'), [21, 3, old.dueAt]);
  });

  it('сдвиг срока проверяет обе стороны, отказ не показывает чужую запись', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ late: false }] })
      .mockResolvedValueOnce({ rows: [{ title: 'чужая запись' }] });
    await expect(assertTaskDeadlines({ query }, 3, { dueAt: '2030-01-01T04:00:00Z' }, old))
      .rejects.toMatchObject({ status: 400, code: 'parent_due_before_subtask', message: expect.not.stringContaining('чужая запись') });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('при блокировке родителя предлагает повторить, другие ошибки не скрывает', async () => {
    const query = vi.fn().mockRejectedValueOnce({ code: '55P03' }).mockRejectedValueOnce(new Error('db failure'));
    const input = { dueAt: '2030-01-01T04:00:00Z', parentId: 7 };
    await expect(assertTaskDeadlines({ query }, 3, input)).rejects.toMatchObject({ status: 409 });
    await expect(assertTaskDeadlines({ query }, 3, input)).rejects.toThrow('db failure');
  });
});
