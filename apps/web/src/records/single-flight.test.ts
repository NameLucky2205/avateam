import { describe, expect, it } from 'vitest';
import { newIdempotencyKey, useSingleFlight } from './single-flight';

describe('отправка формы — одна за раз (GitLab #112)', () => {
  it('двойной клик выполняет создание один раз', async () => {
    let calls = 0;
    let release: () => void = () => {};
    const { busy, run } = useSingleFlight(async () => {
      calls += 1;
      await new Promise<void>((r) => { release = r; });
    });
    const first = run();
    const second = run();
    expect(busy.value).toBe(true);
    release();
    await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(busy.value).toBe(false);
  });

  it('после ошибки форму можно отправить снова', async () => {
    let calls = 0;
    const { busy, run } = useSingleFlight(async () => { calls += 1; if (calls === 1) throw new Error('ИНН'); });
    await expect(run()).rejects.toThrow('ИНН');
    expect(busy.value).toBe(false);
    await run();
    expect(calls).toBe(2);
  });

  it('ключ повтора проходит проверку сервера и не повторяется', () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(a).not.toBe(b);
  });
});
