// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { CalendarSuggestion } from '../api';
import CalendarInbox from './CalendarInbox.vue';

const { suggestion } = vi.hoisted(() => ({ suggestion: vi.fn() }));
vi.mock('../api', () => ({ api: { calendar: { suggestion } } }));

const title = 'Обсудить коммерческие условия сотрудничества с партнёром';
const item: CalendarSuggestion = {
  id: 'mail:77', source: 'mail', sourceId: 77, sourceTitle: 'Приглашение ООО «Альфа Безопасность»', recordId: null,
  preview: 'Начало текста, который не помещается в узкую панель.', title,
  startAt: '2026-10-07T07:00:00Z', endAt: '2026-10-07T08:00:00Z', allDay: false,
  location: null, joinUrl: 'https://telemost.yandex.ru/j/123', platformName: 'Телемост', fromIcs: true,
  sourceTimeZone: 'Europe/Moscow',
};
let app: App;
let host: HTMLDivElement;
let accept: ReturnType<typeof vi.fn>;
const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
function button(text: string): HTMLButtonElement {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent?.includes(text))!;
}

beforeEach(() => {
  suggestion.mockReset().mockResolvedValue({ ...item, details: 'Полное приглашение.\nОбсудим коммерческие условия сотрудничества.\nКонтактные данные и план встречи.' });
  accept = vi.fn();
  host = document.createElement('div'); document.body.append(host);
  app = createApp(CalendarInbox, { items: [item], loading: false, error: '', truncated: false, busyId: null, timeZone: 'Asia/Yakutsk', onAccept: accept });
  app.mount(host);
});
afterEach(() => { app.unmount(); host.remove(); });

describe('длинное приглашение можно прочитать до добавления в календарь', () => {
  it('фокус показывает полный заголовок и время без запроса полного письма', async () => {
    const trigger = host.querySelector<HTMLButtonElement>('[data-suggestion-details="mail:77"]')!;
    trigger.focus(); await flush();
    const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tooltip.textContent).toContain(title);
    expect(tooltip.textContent).toContain('16:00');
    expect(tooltip.textContent).toContain('17:00');
    expect(tooltip.textContent).toContain(item.sourceTitle);
    expect(suggestion).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it('подробнее открывает полный текст, а добавление происходит только явной кнопкой', async () => {
    button('Подробнее').click(); await flush();
    const reader = document.querySelector<HTMLElement>('[data-suggestion-reader]')!;
    expect(reader.textContent).toContain(title);
    expect(reader.querySelector('[data-suggestion-body]')!.textContent).toContain('Контактные данные и план встречи.');
    expect(reader.textContent).toContain('Asia/Yakutsk');
    expect(reader.textContent).toContain('Europe/Moscow');
    expect(reader.querySelector<HTMLAnchorElement>('a')!.href).toBe(item.joinUrl);
    expect(suggestion).toHaveBeenCalledWith('mail:77');
    expect(accept).not.toHaveBeenCalled();
    button('Добавить в календарь').click(); await flush();
    expect(accept).toHaveBeenCalledTimes(1);
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ id: item.id, details: expect.stringContaining('Контактные данные') }));
  });

  it('сбой полного текста виден, сохраняет предварительный текст и позволяет повторить загрузку', async () => {
    suggestion.mockRejectedValueOnce(new Error('Не удалось загрузить письмо'));
    host.querySelector<HTMLButtonElement>('[data-suggestion-details="mail:77"]')!.click(); await flush();
    const reader = document.querySelector<HTMLElement>('[data-suggestion-reader]')!;
    expect(reader.querySelector('[role="alert"]')!.textContent).toContain('Не удалось загрузить письмо');
    expect(reader.querySelector('[data-suggestion-body]')!.getAttribute('aria-label')).toBe('Предварительный текст приглашения');
    expect(button('Добавить в календарь').disabled).toBe(true);
    expect(accept).not.toHaveBeenCalled();
    button('Повторить').click(); await flush();
    expect(reader.querySelector('[role="alert"]')).toBeNull();
    expect(reader.querySelector('[data-suggestion-body]')!.getAttribute('aria-label')).toBe('Полный текст приглашения');
    expect(button('Добавить в календарь').disabled).toBe(false);
  });

  it('не выдаёт обрезанный текст за полное приглашение', async () => {
    suggestion.mockResolvedValueOnce({ ...item, details: 'Длинный текст', detailsTruncated: true });
    button('Подробнее').click(); await flush();
    expect(document.querySelector('[data-suggestion-reader]')!.textContent).toContain('показана часть текста');
  });
});
