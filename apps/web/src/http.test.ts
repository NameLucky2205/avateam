import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_DEADLINE, extractFieldErrors, HttpError, req, reqText } from './http';

vi.mock('./auth', () => ({ authHeader: () => ({}), clearAuth: vi.fn() }));

const fetchMock = vi.fn<typeof fetch>();

function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('optional request deadline', () => {
  it('aborts a request which never returns headers and permits a new request', async () => {
    let signal!: AbortSignal;
    fetchMock.mockImplementationOnce((_, init) => {
      signal = init!.signal!;
      return untilAborted(signal);
    });
    const request = req('/mail', undefined, { timeoutMs: 1000, timeoutMessage: 'Повторите загрузку' });
    const rejected = expect(request).rejects.toThrow('Повторите загрузку');
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(['letter'])));
    expect(await req('/mail', undefined, { timeoutMs: 1000 })).toEqual(['letter']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the deadline while reading a response body', async () => {
    let signal!: AbortSignal;
    fetchMock.mockImplementationOnce(async (_, init) => {
      signal = init!.signal!;
      const response = new Response('{}');
      vi.spyOn(response, 'json').mockImplementation(() => untilAborted(signal));
      return response;
    });
    const request = req('/mail', undefined, { timeoutMs: 1000 });
    const rejected = expect(request).rejects.toThrow('Сервер долго не отвечает');
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(signal.aborted).toBe(true);
  });

  it('propagates caller cancellation without presenting it as a timeout', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce((_, init) => untilAborted(init!.signal!));
    const request = req('/mail', { signal: controller.signal }, { timeoutMs: 1000 });
    const rejected = expect(request).rejects.toThrow('superseded');
    controller.abort(new Error('superseded'));
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds the whole read retry, including the retry delay', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));
    const request = req('/mail', undefined, { timeoutMs: 500 });
    const rejected = expect(request).rejects.toThrow('Сервер долго не отвечает');
    await vi.advanceTimersByTimeAsync(500);
    await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not repeat mutations and leaves requests without a deadline unchanged', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    await expect(req('/mail/check', { method: 'POST' }, { timeoutMs: 1000 })).rejects.toThrow('HTTP 503');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(new Response('{"ok":true}'));
    expect(await req('/ordinary')).toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('потолок ожидания по умолчанию (P0: экран не висит вечно)', () => {
  it('запрос без своего предела всё равно завершается — ошибкой, а не вечным скелетоном', async () => {
    let signal!: AbortSignal;
    fetchMock.mockImplementationOnce((_, init) => { signal = init!.signal!; return untilAborted(signal); });
    const rejected = expect(req('/api/overview')).rejects.toThrow('Сервер долго не отвечает');
    await vi.advanceTimersByTimeAsync(DEFAULT_DEADLINE.timeoutMs);
    await rejected;
    expect(signal.aborted).toBe(true);
  });

  it('потолок не короче ожидания nginx: долгий, но доходящий ответ не обрывается', async () => {
    expect(DEFAULT_DEADLINE.timeoutMs).toBeGreaterThan(120_000);
    fetchMock.mockImplementationOnce((_, init) => new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve(new Response('{"ok":true}')), 119_000);
      init!.signal!.addEventListener('abort', () => { clearTimeout(t); reject(init!.signal!.reason); }, { once: true });
    }));
    const pending = req('/api/tags');
    await vi.advanceTimersByTimeAsync(119_000);
    expect(await pending).toEqual({ ok: true });
  });

  it('reqText (выгрузка CSV) тоже ограничен и уважает свой предел', async () => {
    fetchMock.mockImplementationOnce((_, init) => untilAborted(init!.signal!));
    const rejected = expect(reqText('/api/x.csv', undefined, { timeoutMs: 2000, timeoutMessage: 'Выгрузка долго' }))
      .rejects.toThrow('Выгрузка долго');
    await vi.advanceTimersByTimeAsync(2000);
    await rejected;
    fetchMock.mockResolvedValueOnce(new Response('a;b'));
    expect(await reqText('/api/x.csv')).toBe('a;b');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('HttpError: сохранение details и fieldErrors из ответов валидации (#213)', () => {
  it('сохраняет Zod issues в details и извлекает fieldErrors при 400', async () => {
    const issues = [
      { path: ['title'], message: 'Укажите название' },
      { path: ['data', 'inn'], message: 'ИНН — 10 или 12 цифр' },
      { path: ['data', 'inn'], message: 'Вторичная ошибка не перезаписывает первую' },
      { path: [], message: 'Общая ошибка формы' },
    ];
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Ошибка проверки данных', details: issues }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    let caught: unknown;
    try {
      await req('/api/records', { method: 'POST', body: '{}' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).toBeInstanceOf(HttpError);
    const err = caught as HttpError;
    expect(err.message).toBe('Ошибка проверки данных');
    expect(err.status).toBe(400);
    expect(err.details).toEqual(issues);
    expect(err.fieldErrors).toEqual({
      title: 'Укажите название',
      'data.inn': 'ИНН — 10 или 12 цифр',
    });
  });

  it('извлекает fieldErrors из словаря field→message и вложенного объекта при 422', async () => {
    const details = {
      title: 'Название слишком короткое',
      data: { amount: 'Сумма должна быть больше нуля' },
    };
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Некорректные поля', code: 'validation_failed', details }), {
        status: 422,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    let caught: unknown;
    try {
      await req('/api/records', { method: 'POST', body: '{}' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(HttpError);
    const err = caught as HttpError;
    expect(err.status).toBe(422);
    expect(err.code).toBe('validation_failed');
    expect(err.details).toEqual(details);
    expect(err.fieldErrors).toEqual({
      title: 'Название слишком короткое',
      'data.amount': 'Сумма должна быть больше нуля',
    });
  });

  it('поддерживает формат Zod flatten ({ fieldErrors }) и пустые details', () => {
    expect(extractFieldErrors({ fieldErrors: { title: ['Обязательное поле'], 'data.inn': ['Неверный ИНН'] } })).toEqual({
      title: 'Обязательное поле',
      'data.inn': 'Неверный ИНН',
    });
    expect(extractFieldErrors(undefined)).toEqual({});
    expect(extractFieldErrors(null)).toEqual({});
  });

  it('сохраняет status и code для 409 и 401 без поломки err.message', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Задача закрыта', code: 'closed_task' }), { status: 409 }),
    );
    await expect(req('/api/records/1', { method: 'PATCH' })).rejects.toMatchObject({
      message: 'Задача закрыта',
      status: 409,
      code: 'closed_task',
      fieldErrors: {},
    });

    fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }));
    await expect(req('/api/records')).rejects.toMatchObject({
      message: 'Требуется вход',
      status: 401,
    });
  });
});
