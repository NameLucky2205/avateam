import { describe, expect, it, vi } from 'vitest';
import { isOpenChildrenConflict, withOpenChildrenConsent } from './open-children-consent';

const conflict = (): Error => Object.assign(new Error('У задачи 1 подзадача не завершена («А»).'), { status: 409, code: 'open_children' });

describe('закрытие с открытыми подзадачами (жучок №226)', () => {
  it('узнаёт отказ по коду, а не по тексту', () => {
    expect(isOpenChildrenConflict(conflict())).toBe(true);
    expect(isOpenChildrenConflict(Object.assign(new Error('x'), { code: 'closed_task' }))).toBe(false);
    expect(isOpenChildrenConflict(null)).toBe(false);
  });

  it('без открытых подзадач не спрашивает', async () => {
    const ask = vi.fn((_message: string) => true);
    const run = vi.fn(async (_flag?: boolean) => 'ok');
    expect(await withOpenChildrenConsent(run, ask)).toBe('ok');
    expect(ask).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('согласие — повтор с флагом closeChildren', async () => {
    const run = vi.fn(async (flag?: boolean) => { if (!flag) throw conflict(); return 'closed'; });
    const ask = vi.fn((_message: string) => true);
    expect(await withOpenChildrenConsent(run, ask)).toBe('closed');
    expect(run).toHaveBeenLastCalledWith(true);
    expect(ask.mock.calls[0]?.[0]).toContain('«А»');
  });

  it('отказ человека — ничего не меняем', async () => {
    const run = vi.fn(async (flag?: boolean) => { if (!flag) throw conflict(); return 'closed'; });
    expect(await withOpenChildrenConsent(run, () => false)).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('прочие ошибки пробрасывает', async () => {
    await expect(withOpenChildrenConsent(async () => { throw new Error('нет прав'); }, () => true)).rejects.toThrow('нет прав');
  });
});
