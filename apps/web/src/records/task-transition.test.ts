import { effectScope } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTaskTransition } from './task-transition';

const { session, confirm, success } = vi.hoisted(() => ({
  session: { value: 'session' }, confirm: vi.fn(), success: vi.fn(),
}));
vi.mock('../auth', () => ({ token: session }));
vi.mock('@/lib/action-help', () => ({ confirmAction: confirm }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success } }));

const failure = (code: string) => Object.assign(new Error('Ошибка перехода'), { code, status: 409 });

function fixture() {
  const scope = effectScope();
  let selected = 7;
  const transition = scope.run(() => useTaskTransition((id) => selected === id)(7))!;
  return { ...transition, stop: () => scope.stop(), change: () => { selected = 8; } };
}

describe('переход родителя в задачнике', () => {
  beforeEach(() => {
    session.value = 'session';
    confirm.mockReset().mockResolvedValue(true);
    success.mockReset();
  });
  it('при автозакрытии не запрашивает согласие или отдельный каскад', async () => {
    const send = vi.fn().mockResolvedValue('ок');
    const transition = fixture();
    await expect(transition.run(send)).resolves.toBe('ок');
    expect(send.mock.calls).toEqual([[undefined]]);
    expect(confirm).not.toHaveBeenCalled();
    transition.stop();
  });
  it('после согласия не сообщает об успехе, если одна из подзадач заблокирована', async () => {
    const send = vi.fn().mockRejectedValueOnce(failure('open_children')).mockRejectedValue(failure('open_checklist'));
    const transition = fixture();
    await expect(transition.run(send)).rejects.toMatchObject({ code: 'open_checklist' });
    expect(send.mock.calls).toEqual([[undefined], [true]]);
    expect(success).not.toHaveBeenCalled();
    transition.stop();
  });
  it.each(['отмена', 'выход', 'другая карточка', 'размонтирование'])('нет повторной записи после диалога — %s', async (action) => {
    const transition = fixture();
    const send = vi.fn().mockRejectedValueOnce(failure('open_children')).mockResolvedValue('ок');
    confirm.mockImplementationOnce(async () => {
      if (action === 'выход') session.value = 'other';
      if (action === 'другая карточка') transition.change();
      if (action === 'размонтирование') transition.stop();
      return action !== 'отмена';
    });
    await expect(transition.run(send)).resolves.toBeUndefined();
    expect(confirm).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(1);
    expect(success).not.toHaveBeenCalled();
    transition.stop();
  });
});
