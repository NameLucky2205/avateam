// @vitest-environment happy-dom
// Словарь раздела «Разработка» и контекстные подсказки ⓘ (GitLab #420).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App, type VNode } from 'vue';
import {
  DEV_GLOSSARY,
  closeGlossary,
  filterGlossary,
  glossaryActiveKey,
  glossaryOpen,
  glossaryTerm,
  openGlossary,
} from './dev-glossary';

vi.mock('@/components/ui/popover', () => {
  const pass = (tag: string, attrs: Record<string, string> = {}) => ({
    inheritAttrs: false,
    render(this: { $slots: { default?: () => VNode[] }; $attrs: Record<string, unknown> }) {
      return h(tag, { ...attrs, ...this.$attrs }, this.$slots.default?.());
    },
  });
  return {
    Popover: pass('div'),
    PopoverTrigger: pass('span'),
    PopoverContent: pass('div'),
  };
});

vi.mock('@/components/ui/dialog', () => {
  const pass = (tag: string) => ({
    inheritAttrs: false,
    render(this: { $slots: { default?: () => VNode[] }; $attrs: Record<string, unknown> }) {
      return h(tag, this.$attrs, this.$slots.default?.());
    },
  });
  return {
    Dialog: {
      props: { open: Boolean },
      render(this: { open: boolean; $slots: { default?: () => VNode[] } }) {
        return this.open ? h('div', { role: 'dialog' }, this.$slots.default?.()) : null;
      },
    },
    DialogContent: pass('div'),
    DialogHeader: pass('div'),
    DialogTitle: pass('h2'),
    DialogDescription: pass('p'),
  };
});

import DevGlossaryDialog from './DevGlossaryDialog.vue';
import DevTermHint from './DevTermHint.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  closeGlossary();
  glossaryActiveKey.value = null;
});
afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
});

describe('словарь раздела «Разработка» (#420)', () => {
  it('содержит все ключевые термины платформы без дублей и ищет без учёта ё/регистра', () => {
    const keys = DEV_GLOSSARY.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining([
      'product', 'project', 'release', 'milestone', 'sprint', 'flow', 'intake', 'backlog', 'board', 'unplanned',
    ]));
    expect(glossaryTerm('release').term).toBe('Релиз');
    expect(filterGlossary('милстоун').map((t) => t.key)).toContain('milestone');
    expect(filterGlossary('входящие').map((t) => t.key)).toContain('intake');
    expect(filterGlossary('несуществующее-слово')).toEqual([]);
  });

  it('подсказка ⓘ показывает определение термина и открывает словарь на этом термине', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () => h('div', [h(DevTermHint, { term: 'sprint' }), h(DevGlossaryDialog)]),
    });
    app.mount(host);
    await nextTick();

    const trigger = host.querySelector<HTMLButtonElement>('[data-test="term-hint-sprint"]');
    expect(trigger?.getAttribute('aria-label')).toBe('Что значит «Спринт»');
    expect(host.querySelector('[data-test="term-hint-popover-sprint"]')?.textContent).toContain('Отрезок работы команды');
    expect(glossaryOpen.value).toBe(false);

    host.querySelector<HTMLButtonElement>('[data-test="term-hint-open-glossary"]')!.click();
    await nextTick();

    expect(glossaryOpen.value).toBe(true);
    expect(glossaryActiveKey.value).toBe('sprint');
    const activeCard = host.querySelector('[data-test="glossary-term-sprint"]');
    expect(activeCard?.className).toContain('border-primary/50');

    // Поиск внутри открытого словаря фильтрует список
    const search = host.querySelector<HTMLInputElement>('[data-test="glossary-search"]')!;
    search.value = 'вне плана';
    search.dispatchEvent(new Event('input'));
    await nextTick();
    expect(host.querySelector('[data-test="glossary-term-unplanned"]')).not.toBeNull();
    expect(host.querySelector('[data-test="glossary-term-sprint"]')).toBeNull();

    // Программное открытие другого термина сбрасывает поиск
    openGlossary('backlog');
    await nextTick();
    expect(host.querySelector('[data-test="glossary-term-backlog"]')).not.toBeNull();
  });
});
