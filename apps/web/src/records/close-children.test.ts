// Каскад закрытия подзадач (GitLab #116): подзадачи закрываются с пометкой
// «вместе с родителем» и человек видит тост, сколько их закрыто.
import { describe, test, expect, vi, beforeEach } from 'vitest';

const { recordChildren, recordsBatch, objectType, success, error, confirmAction } = vi.hoisted(() => ({
  recordChildren: vi.fn(),
  recordsBatch: vi.fn(),
  objectType: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  confirmAction: vi.fn(),
}));
vi.mock('../api', () => ({ api: { recordChildren, recordsBatch, objectType } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success, error } }));
vi.mock('@/lib/action-help', () => ({ confirmAction }));

const { closeOpenChildrenFirst, cascadeToast } = await import('./close-children');

const PARENT = { id: 60823, objectTypeKey: 'project' };
const child = (id: number, statusActive = true) => ({ id, title: `#${id}`, objectTypeKey: 'task', statusActive });

describe('каскад закрытия подзадач', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirmAction.mockReturnValue(true);
    objectType.mockResolvedValue({ statuses: [{ key: 'done', active: false }] });
  });

  test('для задачи нет отдельного запроса или закрытия до решения сервера', async () => {
    await expect(closeOpenChildrenFirst({ id: 1, objectTypeKey: 'task' }, 'done')).resolves.toBe(true);
    expect(recordChildren).not.toHaveBeenCalled();
    expect(recordsBatch).not.toHaveBeenCalled();
  });

  test('подзадачи закрываются с cascadeFrom родителя, тост называет число', async () => {
    recordChildren.mockResolvedValue([child(60824), child(60825), child(60826, false)]);
    recordsBatch.mockResolvedValue({ results: [{ op: 'status', ok: true }, { op: 'status', ok: true }] });

    await expect(closeOpenChildrenFirst(PARENT, 'done')).resolves.toBe(true);

    expect(recordsBatch).toHaveBeenCalledWith({ status: [
      { id: 60824, statusKey: 'done', closeChildren: true, cascadeFrom: 60823 },
      { id: 60825, statusKey: 'done', closeChildren: true, cascadeFrom: 60823 },
    ] });
    expect(success).toHaveBeenCalledWith('Вместе с записью завершено подзадач: 2', expect.any(Object));
  });

  test('отказ в вопросе — ничего не закрыто и тоста нет', async () => {
    recordChildren.mockResolvedValue([child(60824)]);
    confirmAction.mockReturnValue(false);
    await expect(closeOpenChildrenFirst(PARENT, 'done')).resolves.toBe(false);
    expect(recordsBatch).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
  });

  test('подзадача не закрылась — тоста об успехе нет, родитель остаётся открытым', async () => {
    recordChildren.mockResolvedValue([child(60824)]);
    recordsBatch.mockResolvedValue({ results: [{ op: 'status', ok: false, error: 'Нет прав' }] });
    await expect(closeOpenChildrenFirst(PARENT, 'done')).resolves.toBe(false);
    expect(success).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });

  test('без открытых подзадач — ни вопроса, ни тоста', async () => {
    recordChildren.mockResolvedValue([child(1, false)]);
    await expect(closeOpenChildrenFirst(PARENT, 'done')).resolves.toBe(true);
    expect(confirmAction).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
  });

  test('подпись тоста', () => {
    expect(cascadeToast(3)).toBe('Вместе с записью завершено подзадач: 3');
  });
});
