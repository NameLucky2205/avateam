import { describe, expect, it, vi } from 'vitest';
import { RETURN_REASON_REQUIRED_CODE } from '@avateam/shared';
import { isReturnReasonRequiredError, withReturnReasonPrompt } from './return-reason-prompt';
import { returnReasonIds } from './batch-report';

const missingReason = (): Error => Object.assign(
  new Error('При возврате чужой задачи укажите причину'),
  { status: 400, code: RETURN_REASON_REQUIRED_CODE },
);

describe('withReturnReasonPrompt (#404)', () => {
  it('пропускает успешный вызов без открытия диалога', async () => {
    const ask = vi.fn();
    const res = await withReturnReasonPrompt(async () => 'ok', ask);
    expect(res).toBe('ok');
    expect(ask).not.toHaveBeenCalled();
  });

  it('при return_reason_required запрашивает причину и повторяет вызов', async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(missingReason())
      .mockResolvedValueOnce('returned');
    const ask = vi.fn().mockResolvedValue({ returnReason: 'not_working', returnNote: '500 на сохранении' });

    const res = await withReturnReasonPrompt(run, ask);
    expect(res).toBe('returned');
    expect(ask).toHaveBeenCalledOnce();
    expect(run).toHaveBeenLastCalledWith({ returnReason: 'not_working', returnNote: '500 на сохранении' });
  });

  it('возвращает undefined при отмене диалога и пробрасывает другие ошибки', async () => {
    expect(isReturnReasonRequiredError(missingReason())).toBe(true);
    expect(isReturnReasonRequiredError(new Error('нет прав'))).toBe(false);

    const cancelled = await withReturnReasonPrompt(
      async () => { throw missingReason(); },
      async () => null,
    );
    expect(cancelled).toBeUndefined();

    await expect(withReturnReasonPrompt(
      async () => { throw new Error('нет прав'); },
      async () => ({ returnReason: 'no_tests' }),
    )).rejects.toThrow('нет прав');
  });

  it('returnReasonIds отбирает только строки batch с кодом return_reason_required', () => {
    expect(returnReasonIds({
      total: 3,
      ok: 1,
      failed: 2,
      results: [
        { op: 'status', ok: true, id: 1 },
        { op: 'status', ok: false, id: 2, code: RETURN_REASON_REQUIRED_CODE, error: 'Укажите причину' },
        { op: 'status', ok: false, id: 3, code: 'open_children', error: 'Открытые подзадачи' },
      ],
    })).toEqual([2]);
  });
});
