// @vitest-environment happy-dom
// Жучок №239: «+ Добавить связь» в карточке задачи только включала выбор
// родителя — у задачи с родителем кнопка не делала ничего видимого.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import DevTaskPanel from './DevTaskPanel.vue';

vi.mock('../api', () => ({ api: {
  record: vi.fn().mockResolvedValue({ id: 60656, title: 'Задача', data: {}, actions: [], assignees: [], statusKey: 'new', placements: [], parentId: 60001, parentTitle: 'Родитель' }),
  recordChildren: vi.fn().mockResolvedValue([]), recordAttachments: vi.fn().mockResolvedValue([]),
  recordChanges: vi.fn().mockResolvedValue([]), recordTokens: vi.fn().mockResolvedValue(null),
  recordGit: vi.fn().mockResolvedValue(null),
  recordLinks: vi.fn().mockResolvedValue([
    { id: 11, fromId: 60656, toId: 60700, kind: 'depends', otherId: 60700, dir: 'out', otherTitle: 'Блокер', otherTypeKey: 'task', otherStatusKey: 'new', otherStatusName: 'Новая' },
  ]),
  users: vi.fn().mockResolvedValue([]), boards: { list: vi.fn().mockResolvedValue([]) },
} }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, role: 'admin' } } }));
vi.mock('../tags', () => ({ tagStyle: () => ({}) }));
vi.mock('../time/TimeSpentCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPageEditor.vue', () => ({ default: {
  emits: ['open-record'],
  template: '<div data-test="fake-page-editor"><button type="button" data-test="fake-editor-open-record" @click="$emit(\'open-record\', 777)">link</button></div>',
} }));
vi.mock('../records/RecordLinks.vue', () => ({ default: {
  props: ['recordId'], emits: ['changed'],
  template: '<div data-test="record-links">связи записи {{ recordId }}<button data-test="fake-links-change" @click="$emit(\'changed\', [])">x</button></div>',
} }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

let app: App; let host: HTMLDivElement;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
afterEach(() => { app?.unmount(); host?.remove(); });

describe('связи в карточке разработки', () => {
  it('«Добавить связь» открывает форму связей и у задачи с родителем', async () => {
    host = document.createElement('div'); document.body.append(host);
    app = createApp(DevTaskPanel, { recordId: 60656 }); app.mount(host); await flush();
    const block = host.querySelector('[data-block="links"]')!;
    expect(block.querySelector('[data-test="record-links"]')).toBeNull();
    const button = [...block.querySelectorAll('button')].find((b) => b.textContent?.includes('Добавить связь'))!;
    button.click(); await nextTick();
    expect(block.querySelector('[data-test="record-links"]')?.textContent).toContain('60656');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toContain('Свернуть');
    button.click(); await nextTick();
    expect(block.querySelector('[data-test="record-links"]')).toBeNull();
  });

  it('связь изменили в форме — счётчик в шапке обновляется без перезагрузки', async () => {
    host = document.createElement('div'); document.body.append(host);
    app = createApp(DevTaskPanel, { recordId: 60656 }); app.mount(host); await flush();
    const pill = host.querySelector<HTMLButtonElement>('[data-test="header-links-pill"]')!;
    expect(pill.textContent?.trim()).toBe('Связи: 1');
    const block = host.querySelector('[data-block="links"]')!;
    [...block.querySelectorAll('button')].find((b) => b.textContent?.includes('Добавить связь'))!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('[data-test="fake-links-change"]')!.click();
    await nextTick();
    expect(pill.textContent?.trim()).toBe('Связи: 0');
  });

  it('Issue #335: показывает пилюлю «Связи: N» в шапке и размещает блок связей выше ленты и времени', async () => {
    host = document.createElement('div'); document.body.append(host);
    app = createApp(DevTaskPanel, { recordId: 60656 }); app.mount(host); await flush();

    const pill = host.querySelector<HTMLButtonElement>('[data-test="header-links-pill"]')!;
    expect(pill).toBeTruthy();
    expect(pill.textContent?.trim()).toBe('Связи: 1');

    const linksBlock = host.querySelector('[data-block="links"]')!;
    const timeBlock = host.querySelector('[data-block="time"]')!;
    const feedBlock = host.querySelector('[data-block="feed"]')!;
    // linksBlock расположен раньше timeBlock и feedBlock в DOM
    expect(Boolean(linksBlock.compareDocumentPosition(timeBlock) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(linksBlock.compareDocumentPosition(feedBlock) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it('пробрасывает @open-record из RecordPageEditor наружу', async () => {
    const opened: number[] = [];
    host = document.createElement('div'); document.body.append(host);
    app = createApp({ render: () => h(DevTaskPanel, { recordId: 60656, onOpenRecord: (id: number) => opened.push(id) }) });
    app.mount(host); await flush();
    host.querySelector<HTMLButtonElement>('[data-test="fake-editor-open-record"]')!.click();
    await nextTick();
    expect(opened).toEqual([777]);
  });
});
