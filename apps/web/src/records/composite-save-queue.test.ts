import { describe, expect, it, vi } from 'vitest';
import { createCompositeSaveQueue } from './composite-save-queue';

describe('createCompositeSaveQueue (#670)', () => {
  it('сливает быстрый ввод двух подполей и отправляет PATCH последовательно без затирания первого', async () => {
    let resolveFirst!: (val: { ok: number }) => void;
    const firstPromise = new Promise<{ ok: number }>((resolve) => { resolveFirst = resolve; });
    const sent: Array<Record<string, unknown>> = [];
    const save = vi.fn((_id: number, _key: string, value: Record<string, unknown>) => {
      sent.push(value);
      if (sent.length === 1) return firstPromise;
      return Promise.resolve({ ok: sent.length });
    });
    const onSettled = vi.fn();
    const onDraftChange = vi.fn();

    const queue = createCompositeSaveQueue({ save, onSettled, onDraftChange });

    const p1 = queue.enqueue(10, 'fullname', { first: '', last: '' }, { first: 'Иван' });
    expect(queue.draftOf(10, 'fullname')).toEqual({ first: 'Иван', last: '' });
    expect(save).toHaveBeenCalledTimes(1);

    // Пока первый запрос в полёте, пользователь вводит второе подполе.
    const p2 = queue.enqueue(10, 'fullname', { first: '', last: '' }, { last: 'Петров' });
    expect(queue.draftOf(10, 'fullname')).toEqual({ first: 'Иван', last: 'Петров' });
    expect(save).toHaveBeenCalledTimes(1);

    resolveFirst({ ok: 1 });
    await Promise.all([p1, p2]);

    expect(save).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([
      { first: 'Иван', last: '' },
      { first: 'Иван', last: 'Петров' },
    ]);
    expect(queue.draftOf(10, 'fullname')).toBeNull();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(10, 'fullname', { ok: 2 });
  });

  it('объединяет несколько правок подполей адреса в один догоняющий запрос', async () => {
    let resolveFirst!: () => void;
    const firstPromise = new Promise<void>((resolve) => { resolveFirst = resolve; });
    const sent: Array<Record<string, unknown>> = [];
    const save = vi.fn((_id: number, _key: string, value: Record<string, unknown>) => {
      sent.push(value);
      return sent.length === 1 ? firstPromise : Promise.resolve();
    });

    const queue = createCompositeSaveQueue({ save });
    const base = { street: '', city: '', region: '', postcode: '', country: '' };

    const p1 = queue.enqueue(42, 'addr', base, { street: 'Тверская, 1' });
    void queue.enqueue(42, 'addr', base, { city: 'Москва' });
    void queue.enqueue(42, 'addr', base, { postcode: '125009' });

    resolveFirst();
    await p1;

    expect(sent).toEqual([
      { street: 'Тверская, 1', city: '', region: '', postcode: '', country: '' },
      { street: 'Тверская, 1', city: 'Москва', region: '', postcode: '125009', country: '' },
    ]);
  });

  it('сбрасывает черновик и вызывает onError при ошибке, если новых правок нет', async () => {
    const err = new Error('Ошибка сервера');
    const onError = vi.fn();
    const onSettled = vi.fn();
    const queue = createCompositeSaveQueue({
      save: vi.fn().mockRejectedValue(err),
      onSettled,
      onError,
    });

    await queue.enqueue(5, 'phone', { number: '', label: '' }, { number: '+79990001122' });

    expect(queue.draftOf(5, 'phone')).toBeNull();
    expect(onSettled).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(5, 'phone', err);
  });

  it('сохраняет результат успешного первого PATCH через onSettled ДО onError, если второй PATCH упал', async () => {
    let resolveFirst!: (val: { id: number; first: string; last: string }) => void;
    const firstPromise = new Promise<{ id: number; first: string; last: string }>((resolve) => {
      resolveFirst = resolve;
    });
    const secondError = new Error('PATCH #2 failed');
    const callOrder: string[] = [];
    let attempt = 0;

    const save = vi.fn((_id: number, _key: string, _value: Record<string, unknown>) => {
      attempt += 1;
      if (attempt === 1) return firstPromise;
      return Promise.reject(secondError);
    });
    const onSettled = vi.fn(() => { callOrder.push('settled'); });
    const onError = vi.fn(() => { callOrder.push('error'); });

    const queue = createCompositeSaveQueue({ save, onSettled, onError });

    const p1 = queue.enqueue(10, 'fullname', { first: '', last: '' }, { first: 'Иван' });
    const p2 = queue.enqueue(10, 'fullname', { first: '', last: '' }, { last: 'Петров' });

    const firstServerState = { id: 10, first: 'Иван', last: '' };
    resolveFirst(firstServerState);
    await Promise.all([p1, p2]);

    expect(save).toHaveBeenCalledTimes(2);
    expect(queue.draftOf(10, 'fullname')).toBeNull();
    expect(callOrder).toEqual(['settled', 'error']);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(10, 'fullname', firstServerState);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(10, 'fullname', secondError);
  });
});
