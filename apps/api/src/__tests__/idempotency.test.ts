import { beforeEach, describe, expect, it } from 'vitest';
import { IDEMPOTENCY_TTL_MS, parseIdempotencyKey, resetIdempotencyForTests, runOnce } from '../idempotency.js';

// GitLab #112: двойной клик «Создать» давал две одинаковые записи.
describe('повтор запроса с тем же ключом', () => {
  beforeEach(() => resetIdempotencyForTests());

  it('два одновременных запроса — одна запись', async () => {
    let created = 0;
    const create = async (): Promise<number> => { created += 1; await new Promise((r) => setTimeout(r, 10)); return 60817; };
    const [a, b] = await Promise.all([
      runOnce('1:5:POST /api/records', 'form-abcdef12', '{"title":"x"}', create),
      runOnce('1:5:POST /api/records', 'form-abcdef12', '{"title":"x"}', create),
    ]);
    expect(created).toBe(1);
    expect(a).toEqual({ value: 60817, replayed: false });
    expect(b).toEqual({ value: 60817, replayed: true });
  });

  it('без ключа — каждый запрос выполняется', async () => {
    let created = 0;
    const create = async (): Promise<number> => ++created;
    await runOnce('s', null, 'f', create);
    await runOnce('s', null, 'f', create);
    expect(created).toBe(2);
  });

  it('чужой пользователь с тем же ключом получает свою запись', async () => {
    let created = 0;
    const create = async (): Promise<number> => ++created;
    await runOnce('1:5:POST', 'form-abcdef12', 'f', create);
    const other = await runOnce('1:6:POST', 'form-abcdef12', 'f', create);
    expect(other).toEqual({ value: 2, replayed: false });
  });

  it('тот же ключ с другими данными — 422', async () => {
    await runOnce('s', 'form-abcdef12', '{"title":"a"}', async () => 1);
    await expect(runOnce('s', 'form-abcdef12', '{"title":"b"}', async () => 2))
      .rejects.toMatchObject({ status: 422 });
  });

  it('ошибка первого запроса освобождает ключ', async () => {
    await expect(runOnce('s', 'form-abcdef12', 'f', async () => { throw new Error('ИНН — 10 цифр'); }))
      .rejects.toThrow('ИНН');
    expect(await runOnce('s', 'form-abcdef12', 'f', async () => 7)).toEqual({ value: 7, replayed: false });
  });

  it('ключ забывается через TTL', async () => {
    const t0 = 1_000_000;
    await runOnce('s', 'form-abcdef12', 'f', async () => 1, t0);
    const later = await runOnce('s', 'form-abcdef12', 'f', async () => 2, t0 + IDEMPOTENCY_TTL_MS + 1);
    expect(later).toEqual({ value: 2, replayed: false });
  });

  it('ключ из заголовка проверяется', () => {
    expect(parseIdempotencyKey('form-abcdef12')).toBe('form-abcdef12');
    expect(parseIdempotencyKey(['form-abcdef12'])).toBe('form-abcdef12');
    expect(parseIdempotencyKey('short')).toBeNull();
    expect(parseIdempotencyKey('bad key with spaces')).toBeNull();
    expect(parseIdempotencyKey(undefined)).toBeNull();
  });
});
