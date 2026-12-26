import { describe, expect, it, vi } from 'vitest';

vi.mock('../records.js', () => ({
  createRecord: vi.fn(async () => ({ id: 42 })),
  addComment: vi.fn(),
  setStatus: vi.fn(),
}));
vi.mock('../workflows/model.js', () => ({
  createRun: vi.fn(async () => 7),
  finishRun: vi.fn(async () => {}),
}));

import { createRecord } from '../records.js';
import { executeWorkflow } from '../workflows/engine.js';
import type { Workflow } from '../workflows/model.js';

const workflow = (config: Record<string, unknown>): Workflow => ({
  id: 1, name: 'Создать задачу', active: true, createdAt: new Date().toISOString(),
  createdBy: 9, trigger: { type: 'schedule', cron: '1h' },
  steps: [{ id: 'create', type: 'create_record', config }],
});

describe('создание задачи автоматизацией', () => {
  it('передаёт исполнителя, срок и создателя автоматизации для планового запуска', async () => {
    const result = await executeWorkflow(workflow({
      objectTypeKey: 'task', title: 'Проверить', assigneeIds: '12, 34', dueAt: '2026-09-30',
    }), { accountId: 1, triggerEvent: { source: 'schedule' }, actorId: null });
    expect(result.status).toBe('success');
    expect(createRecord).toHaveBeenCalledWith(expect.objectContaining({
      objectTypeKey: 'task', assigneeIds: [12, 34], dueAt: '2026-09-30T23:59:59.999Z',
    }), 9);
  });

  it('пишет понятный отказ при отсутствии обязательных полей задачи', async () => {
    const result = await executeWorkflow(workflow({ objectTypeKey: 'task', title: 'Без срока' }),
      { accountId: 1, triggerEvent: { source: 'schedule' }, actorId: null });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.detail).toContain('исполнитель и срок');
  });
});
