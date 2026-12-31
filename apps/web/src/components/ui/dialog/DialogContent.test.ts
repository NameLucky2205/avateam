// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { DialogRoot, DialogTitle } from 'reka-ui';
import DialogContent from './DialogContent.vue';
import DialogDescription from './DialogDescription.vue';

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

  it('диалог по умолчанию без class ограничивается min(32rem, calc(100vw-2rem)), не растягиваясь на весь экран', async () => {
    app = createApp({
      render: () => h(DialogRoot, { open: true }, () =>
        h(DialogContent, {}, () => h(DialogTitle, {}, () => 'Окно по умолчанию'))),
    });
    app.mount(document.createElement('div'));
    await nextTick();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.classList.contains('max-w-[min(32rem,calc(100vw-2rem))]')).toBe(true);
    expect(dialog.classList.contains('max-w-[calc(100vw-2rem)]')).toBe(false);
  });

  it('пробрасывает role="alertdialog" и data-атрибуты на элемент диалога', async () => {
    app = createApp({
      render: () => h(DialogRoot, { open: true }, () =>
        h(DialogContent, { role: 'alertdialog', 'data-bug-ignore': '' }, () => h(DialogTitle, {}, () => 'Подтверждение'))),
    });
    app.mount(document.createElement('div'));
    await nextTick();
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.hasAttribute('data-bug-ignore')).toBe(true);
  });
});

describe('Описание диалога (aria-describedby без дублей id)', () => {
  it('рендерит одно скрытое описание по умолчанию или из prop description без предупреждений Reka', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      app = createApp({
        render: () => h(DialogRoot, { open: true }, () =>
          h(DialogContent, { description: 'Настройка параметров' }, () => h(DialogTitle, {}, () => 'Параметры'))),
      });
      app.mount(document.createElement('div'));
      await nextTick();

      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const descId = dialog.getAttribute('aria-describedby');
      expect(descId).toBeTruthy();
      const matches = document.querySelectorAll(`[id="${descId}"]`);
      expect(matches).toHaveLength(1);
      expect(matches[0]?.textContent).toBe('Настройка параметров');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('не дублирует скрытое DialogDescription, если вызывающий экран передал явный <DialogDescription>', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const showExplicit = ref(true);
    try {
      app = createApp({
        render: () => h(DialogRoot, { open: true }, () =>
          h(DialogContent, { description: 'Запасное описание' }, () => [
            h(DialogTitle, {}, () => 'Заголовок'),
            showExplicit.value ? h(DialogDescription, {}, () => 'Явное описание') : null,
          ])),
      });
      app.mount(document.createElement('div'));
      await nextTick();
      await nextTick();

      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const descId = dialog.getAttribute('aria-describedby');
      expect(descId).toBeTruthy();
      let matches = document.querySelectorAll(`[id="${descId}"]`);
      expect(matches).toHaveLength(1);
      expect(matches[0]?.textContent).toBe('Явное описание');
      expect(dialog.querySelector('.sr-only[id]')).toBeNull();

      // При скрытии явного DialogDescription возвращается запасное описание без потери aria-describedby
      showExplicit.value = false;
      await nextTick();
      matches = document.querySelectorAll(`[id="${descId}"]`);
      expect(matches).toHaveLength(1);
      expect(matches[0]?.textContent).toBe('Запасное описание');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
