import { beforeEach, describe, expect, it, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../db.js', () => ({ bypassQuery: query }));
import { accountKeys, isAccountThrottled, isIpAllowed, isLoginRateLimited } from '../security/login-guard.js';

beforeEach(() => { query.mockReset(); });

describe('защита входа при сбое базы', () => {
  it('не выключает ограничитель попыток при ошибке запроса', async () => {
    query.mockRejectedValue(new Error('connection lost'));
    await expect(isLoginRateLimited('owner', '203.0.113.10')).rejects.toMatchObject({ status: 503 });
  });

  it('не выключает IP-ограничение при ошибке запроса', async () => {
    query.mockRejectedValue(new Error('connection lost'));
    await expect(isIpAllowed(1, '203.0.113.10')).rejects.toMatchObject({ status: 503 });
  });

  it('чужой логин не блокируется попытками с другого адреса', async () => {
    query.mockResolvedValue({ rows: [{ n: 0 }] });
    expect(await isLoginRateLimited('owner', '203.0.113.10')).toBe(false);
    const [sql, values] = query.mock.calls[0]!;
    expect(sql).toContain('AND ip = $2');
    expect(values).toEqual([15, '203.0.113.10']);
    expect(sql).not.toContain('login =');
  });

  it('блокирует десять неудачных попыток с одного адреса', async () => {
    query.mockResolvedValue({ rows: [{ n: 10 }] });
    expect(await isLoginRateLimited('owner', '203.0.113.10')).toBe(true);
  });

  it('пустой allowlist разрешает вход, настроенный — проверяет адрес', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    expect(await isIpAllowed(1, '203.0.113.10')).toBe(true);
    query.mockResolvedValue({ rows: [{ cidr: '203.0.113.0/24' }] });
    expect(await isIpAllowed(1, '203.0.113.10')).toBe(true);
    expect(await isIpAllowed(1, '198.51.100.10')).toBe(false);
  });
});

/**
 * #201: подбор пароля одной учётной записи с многих адресов. Порог по учётке —
 * 20 неудач за 15 минут со всех адресов; сверх него пускаем только с адреса,
 * откуда человек уже успешно входил.
 */
describe('ограничение по учётной записи', () => {
  it('20 неудач с разных адресов закрывают вход с нового адреса', async () => {
    query.mockResolvedValue({ rows: [{ failed: 20, trusted: false }] });
    expect(await isAccountThrottled(['owner'], '198.51.100.77')).toBe(true);
    const [sql, values] = query.mock.calls[0]!;
    expect(sql).toContain('lower(login) = ANY($2::text[])');
    expect(values).toEqual([15, ['owner'], '198.51.100.77', 60]);
  });

  it('с адреса, откуда владелец уже входил, посторонний его не запирает', async () => {
    query.mockResolvedValue({ rows: [{ failed: 500, trusted: true }] });
    expect(await isAccountThrottled(['owner'], '203.0.113.10')).toBe(false);
  });

  it('ниже порога вход не ограничен', async () => {
    query.mockResolvedValue({ rows: [{ failed: 19, trusted: false }] });
    expect(await isAccountThrottled(['owner'], '198.51.100.77')).toBe(false);
  });

  it('сбой базы закрывает вход 503, а не отключает защиту', async () => {
    query.mockRejectedValue(new Error('connection lost'));
    await expect(isAccountThrottled(['owner'], '198.51.100.77')).rejects.toMatchObject({ status: 503 });
  });

  it('ключи учётки — логин, e-mail и введённая строка без регистра, пробелов и повторов', () => {
    expect(accountKeys(' KMS@example.com ', 'kms', 'kms@example.com', null, undefined, '')).toEqual(['kms@example.com', 'kms']);
  });

  it('без ключей запрос не делается', async () => {
    expect(await isAccountThrottled([], '198.51.100.77')).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});
