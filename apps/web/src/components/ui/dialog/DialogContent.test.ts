// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { DialogRoot, DialogTitle } from 'reka-ui';
import DialogContent from './DialogContent.vue';

let app: App | undefined;
afterEach(() => app?.unmount());

describe('Движение диалога', () => {
  it('без CSS-анимации диалог закрывается, не дожидаясь animationend', async () => {
    const open = ref(true);
    app = createApp({
      render: () => h(DialogRoot, {
        open: open.value,
        'onUpdate:open': (value: boolean) => { open.value = value; },
      }, () => h(DialogContent, {}, () => h(DialogTitle, {}, () => 'Проверка'))),
    });
    app.mount(document.createElement('div'));
    await nextTick();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Проверка');
    for (const token of ['data-[state=open]:motion-enter', 'data-[state=closed]:motion-exit',
      'motion-safe:data-[state=open]:animate-in', 'motion-safe:data-[state=closed]:animate-out']) {
      expect(dialog.classList.contains(token)).toBe(true);
    }
    dialog.querySelector('button')!.click();
    await nextTick();
    expect(open.value).toBe(false);
    // Reka после закрытия асинхронно снимает ограничение фокуса.
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });
});

describe('Ширина диалога', () => {
  // happy-dom не считает раскладку; сама ширина измерена в браузере. Тест держит
  // причину: без minmax(0,…) сетка растёт по самому широкому содержимому.
  it('колонка не шире окна, и класс вызывающего экрана это не отменяет', async () => {
    app = createApp({
      render: () => h(DialogRoot, { open: true }, () =>
        h(DialogContent, { class: 'sm:max-w-md' }, () => h(DialogTitle, {}, () => 'Новая страница'))),
    });
    app.mount(document.createElement('div'));
    await nextTick();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.classList.contains('grid-cols-[minmax(0,1fr)]')).toBe(true);
    expect(dialog.classList.contains('sm:max-w-md')).toBe(true);
  });
});
