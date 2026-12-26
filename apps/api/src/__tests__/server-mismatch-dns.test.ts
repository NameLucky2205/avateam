import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type MxRecord = { exchange: string; priority: number };

// DNS подменяем целиком: проверяется не сеть, а то, сколько список ящиков её ждёт.
const resolveMx = vi.fn<(domain: string) => Promise<MxRecord[]>>();
vi.mock('node:dns', () => ({
  promises: { resolveMx, Resolver: class { resolveMx = resolveMx; } },
}));

const HOUR = 60 * 60 * 1000;
const BEGET: MxRecord[] = [{ exchange: 'mx1.beget.com', priority: 10 }];
const YANDEX: MxRecord[] = [{ exchange: 'mx.yandex.net', priority: 10 }];
const silence = (): Promise<MxRecord[]> => new Promise(() => {});

// Кэш MX живёт в модуле — каждому тесту свежий модуль.
async function load() {
  vi.resetModules();
  return (await import('../email/server-mismatch.js')).serverHintFor;
}

beforeEach(() => {
  vi.useFakeTimers();
  resolveMx.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('serverHintFor: подсказка о переезде ящика', () => {
  it('почта домена ушла к другому провайдеру — подсказывает его сервер', async () => {
    const hint = await load();
    resolveMx.mockResolvedValue(BEGET);
    expect(await hint('a@example.com', 'imap.yandex.ru')).toContain('imap.beget.com');
  });

  it('в пределах часа отвечает из кэша и DNS не спрашивает', async () => {
    const hint = await load();
    resolveMx.mockResolvedValue(YANDEX);
    await hint('a@example.com', 'imap.yandex.ru');
    vi.advanceTimersByTime(HOUR - 1000);
    expect(await hint('b@example.com', 'imap.yandex.ru')).toBeNull();
    expect(resolveMx).toHaveBeenCalledTimes(1);
  });
});

// Боевой, 02.11.2026: список ящиков открывался 10,1 и 9,1 с — оба раза первым
// после истёкшего часового кэша, пока DNS не отвечал.
describe('serverHintFor: список ящиков не ждёт DNS', () => {
  it('устаревший ответ отдаётся сразу, свежий подтягивается в фоне', async () => {
    const hint = await load();
    resolveMx.mockResolvedValueOnce(BEGET);
    await hint('a@example.com', 'imap.yandex.ru');
    vi.advanceTimersByTime(HOUR + 1000);

    let answer: (mx: MxRecord[]) => void = () => {};
    resolveMx.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    expect(await hint('a@example.com', 'imap.yandex.ru')).toContain('imap.beget.com');
    expect(resolveMx).toHaveBeenCalledTimes(2);

    answer(YANDEX);
    await vi.advanceTimersByTimeAsync(0);
    expect(await hint('a@example.com', 'imap.yandex.ru')).toBeNull();
  });

  it('пустой кэш ждёт DNS не дольше секунды', async () => {
    const hint = await load();
    resolveMx.mockImplementation(silence);
    const pending = hint('a@example.com', 'imap.yandex.ru');
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toBeNull();
  });

  it('ответ, опоздавший к списку, остаётся в кэше для следующего раза', async () => {
    const hint = await load();
    resolveMx.mockReturnValueOnce(new Promise((resolve) => { setTimeout(() => resolve(BEGET), 3000); }));
    const first = hint('a@example.com', 'imap.yandex.ru');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await first).toBeNull();

    await vi.advanceTimersByTimeAsync(2000);
    expect(await hint('a@example.com', 'imap.yandex.ru')).toContain('imap.beget.com');
    expect(resolveMx).toHaveBeenCalledTimes(1);
  });

  it('пока DNS думает, второй вопрос о том же домене не задаётся', async () => {
    const hint = await load();
    resolveMx.mockImplementation(silence);
    const first = hint('a@example.com', 'imap.yandex.ru');
    const second = hint('b@example.com', 'imap.yandex.ru');
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([first, second]);
    expect(resolveMx).toHaveBeenCalledTimes(1);
  });

  it('сбой DNS не стирает прежний ответ, а переспрос — через 5 минут', async () => {
    const hint = await load();
    resolveMx.mockResolvedValueOnce(BEGET);
    await hint('a@example.com', 'imap.yandex.ru');
    vi.advanceTimersByTime(HOUR + 1000);

    resolveMx.mockRejectedValueOnce(Object.assign(new Error('queryMx ETIMEOUT example.com'), { code: 'ETIMEOUT' }));
    expect(await hint('a@example.com', 'imap.yandex.ru')).toContain('imap.beget.com');
    await vi.advanceTimersByTimeAsync(0);
    expect(await hint('a@example.com', 'imap.yandex.ru')).toContain('imap.beget.com');
    expect(resolveMx).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(5 * 60 * 1000);
    resolveMx.mockResolvedValueOnce(YANDEX);
    await hint('a@example.com', 'imap.yandex.ru');
    expect(resolveMx).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(await hint('a@example.com', 'imap.yandex.ru')).toBeNull();
  });

  it('фоновое предупреждение владельцу дожидается DNS целиком, а не секунду', async () => {
    const hint = await load();
    resolveMx.mockReturnValueOnce(new Promise((resolve) => { setTimeout(() => resolve(BEGET), 3000); }));
    const pending = hint('a@example.com', 'imap.yandex.ru', { patient: true });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await pending).toContain('imap.beget.com');
  });
});
