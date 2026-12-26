import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partialLoad } from './partial-load';

describe('partialLoad — необязательные части экрана', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('удачная часть отдаёт своё значение, и сообщения нет', async () => {
    const load = partialLoad();
    await expect(load.part(Promise.resolve([1, 2]), [], 'подзадачи')).resolves.toEqual([1, 2]);
    expect(load.failed).toEqual([]);
    expect(load.message()).toBeNull();
  });

  it('упавшая часть отдаёт запасное значение и попадает в сообщение по имени', async () => {
    const load = partialLoad();
    const [children, files] = await Promise.all([
      load.part(Promise.reject(new Error('502')), [] as number[], 'подзадачи'),
      load.part(Promise.reject(new Error('timeout')), [] as string[], 'файлы'),
    ]);
    expect(children).toEqual([]);
    expect(files).toEqual([]);
    expect(load.failed).toEqual(['подзадачи', 'файлы']);
    expect(load.message()).toBe('Не загрузилось: подзадачи, файлы. Остальное на экране — обновите страницу, чтобы повторить.');
    // Подробности — в консоль: их забирает жучок вместе с багрепортом.
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  it('одна и та же часть дважды в сообщении не повторяется', async () => {
    const load = partialLoad();
    await load.part(Promise.reject(new Error('x')), null, 'команды');
    await load.part(Promise.reject(new Error('y')), null, 'команды');
    expect(load.failed).toEqual(['команды']);
  });

  it('снаружи список упавших не правится', async () => {
    const load = partialLoad();
    await load.part(Promise.reject(new Error('x')), null, 'шаблоны');
    const seen = load.failed as string[];
    expect(() => seen.push('чужое')).toThrow();
    expect(load.failed).toEqual(['шаблоны']);
  });
});
