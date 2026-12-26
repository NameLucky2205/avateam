// @vitest-environment happy-dom
// Быстрое оформление контакта из обращения.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { looksLikePhone, newOrganizationBody, newOrganizationError, quickContactPatch } from './quick-contact';

const mocks = vi.hoisted(() => ({ updateRecord: vi.fn(), searchRecords: vi.fn(), createRecord: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));
import QuickContactForm from './QuickContactForm.vue';

let app: App; let host: HTMLDivElement; let saved = 0;
const flush = async (ms = 0): Promise<void> => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, ms)); await nextTick(); } };
async function mount(title: string | null = '79001234533'): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(QuickContactForm, { contactId: 61483, contactTitle: title, onSaved: () => { saved += 1; } }) });
  app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); saved = 0; vi.resetAllMocks(); });
const q = <T extends Element>(sel: string): T | null => host.querySelector<T>(sel);
async function type(sel: string, value: string): Promise<void> {
  const input = q<HTMLInputElement>(sel)!; input.value = value; input.dispatchEvent(new Event('input')); await flush();
}

describe('правила', () => {
  it('номер вместо имени узнаётся, настоящее имя — нет', () => {
    expect(looksLikePhone('79001234533')).toBe(true);
    expect(looksLikePhone('+7 (900) 123-45-33')).toBe(true);
    expect(looksLikePhone('Анна Петрова')).toBe(false);
    expect(looksLikePhone('')).toBe(false);
    expect(looksLikePhone(null)).toBe(false);
  });
  it('на сервер уходит только изменённое; пустое имя название не стирает', () => {
    expect(quickContactPatch({ currentTitle: '7900', name: ' Анна ', counterpartyId: 5 })).toEqual({ title: 'Анна', counterpartyId: 5 });
    expect(quickContactPatch({ currentTitle: 'Анна', name: 'Анна', counterpartyId: 5 })).toEqual({ counterpartyId: 5 });
    expect(quickContactPatch({ currentTitle: '7900', name: '   ', counterpartyId: null })).toBeNull();
  });
});

describe('форма', () => {
  it('пока нечего сохранять, кнопка выключена и запрос не уходит', async () => {
    await mount();
    expect(q<HTMLButtonElement>('[data-test="quick-contact-save"]')!.disabled).toBe(true);
    q<HTMLFormElement>('[data-test="quick-contact"]')!.dispatchEvent(new Event('submit')); await flush();
    expect(mocks.updateRecord).not.toHaveBeenCalled();
  });

  it('имя и организация сохраняются в карточку контакта одним запросом', async () => {
    mocks.searchRecords.mockResolvedValue({ data: [{ id: 6257, title: 'ГБОУ «Школа №12»' }] });
    mocks.updateRecord.mockResolvedValue({});
    await mount();
    await type('[data-test="quick-contact-name"]', 'Анна Петрова');
    await type('input[placeholder^="Организация"]', 'Школа'); await flush(120);
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Школа №12'))!.click(); await flush();
    q<HTMLFormElement>('[data-test="quick-contact"]')!.dispatchEvent(new Event('submit')); await flush();
    expect(mocks.updateRecord).toHaveBeenCalledWith(61483, { title: 'Анна Петрова', counterpartyId: 6257 });
    expect(saved).toBe(1);
  });

  it('отказ сервера показан, форма не сообщает об успехе', async () => {
    mocks.updateRecord.mockRejectedValue(new Error('Нет прав на изменение контакта'));
    await mount();
    await type('[data-test="quick-contact-name"]', 'Анна');
    q<HTMLFormElement>('[data-test="quick-contact"]')!.dispatchEvent(new Event('submit')); await flush();
    expect(host.textContent).toContain('Нет прав на изменение контакта');
    expect(saved).toBe(0);
  });
});

describe('новая организация из быстрой формы', () => {
  const submit = async (): Promise<void> => { q<HTMLFormElement>('[data-test="quick-contact"]')!.dispatchEvent(new Event('submit')); await flush(120); };
  async function openNew(title: string, inn = ''): Promise<void> {
    q<HTMLButtonElement>('[data-test="quick-contact-new-org"]')!.click(); await flush();
    await type('[data-test="quick-contact-org-title"]', title);
    if (inn) await type('[data-test="quick-contact-org-inn"]', inn);
  }

  it('правила: название обязательно, ИНН проверяется, пустой ИНН не отправляется', () => {
    expect(newOrganizationError({ title: ' ', inn: '' })).toBe('Укажите название организации');
    expect(newOrganizationError({ title: 'ООО Ромашка', inn: '' })).toBeNull();
    expect(newOrganizationError({ title: 'ООО Ромашка', inn: '123' })).not.toBeNull();
    expect(newOrganizationBody({ title: ' ООО Ромашка ', inn: ' ' })).toEqual({ objectTypeKey: 'counterparty', title: 'ООО Ромашка', data: { kind: 'Компания' } });
    expect(newOrganizationBody({ title: 'ООО Ромашка', inn: '7707083893' }).data).toEqual({ kind: 'Компания', inn: '7707083893' });
  });

  it('организации нет в списке — создаётся и сразу привязывается к клиенту', async () => {
    mocks.searchRecords.mockResolvedValue({ data: [] });
    mocks.createRecord.mockResolvedValue({ id: 900 });
    mocks.updateRecord.mockResolvedValue({});
    await mount();
    await type('[data-test="quick-contact-name"]', 'Анна Петрова');
    await openNew('ООО Ромашка', '7707083893');
    await submit();
    expect(mocks.createRecord).toHaveBeenCalledWith({ objectTypeKey: 'counterparty', title: 'ООО Ромашка', data: { kind: 'Компания', inn: '7707083893' } });
    expect(mocks.updateRecord).toHaveBeenCalledWith(61483, { title: 'Анна Петрова', counterpartyId: 900 });
    expect(saved).toBe(1);
  });

  it('такая организация уже есть — вторая не создаётся, пока человек не подтвердит', async () => {
    mocks.searchRecords.mockResolvedValue({ data: [{ id: 6257, title: 'ООО Ромашка', data: { inn: '7707083893' } }] });
    await mount();
    await openNew('ООО Ромашка');
    await submit();
    expect(mocks.createRecord).not.toHaveBeenCalled();
    expect(q('[data-test="quick-contact-duplicates"]')).not.toBeNull();
    expect(host.textContent).toContain('Такая организация уже есть');
  });

  it('найденную организацию можно выбрать вместо создания', async () => {
    mocks.searchRecords.mockResolvedValue({ data: [{ id: 6257, title: 'ООО Ромашка', data: {} }] });
    mocks.updateRecord.mockResolvedValue({});
    await mount();
    await openNew('ООО Ромашка'); await flush(120);
    q<HTMLButtonElement>('[data-test="quick-contact-duplicate-6257"]')!.click(); await flush();
    // Выбранная организация подписана названием, а не номером.
    expect(host.textContent).toContain('ООО Ромашка');
    expect(host.textContent).not.toContain('#6257');
    await submit();
    expect(mocks.createRecord).not.toHaveBeenCalled();
    expect(mocks.updateRecord).toHaveBeenCalledWith(61483, { counterpartyId: 6257 });
  });

  it('организация создана, а привязка не прошла — повтор не создаёт вторую', async () => {
    mocks.searchRecords.mockResolvedValue({ data: [] });
    mocks.createRecord.mockResolvedValue({ id: 900 });
    mocks.updateRecord.mockRejectedValueOnce(new Error('Нет прав на изменение контакта')).mockResolvedValueOnce({});
    await mount();
    await openNew('ООО Ромашка');
    await submit();
    expect(host.textContent).toContain('Организация №900 создана, но не привязана');
    await submit();
    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
    expect(mocks.updateRecord).toHaveBeenLastCalledWith(61483, { counterpartyId: 900 });
    expect(saved).toBe(1);
  });

  it('без названия создать нельзя', async () => {
    await mount();
    q<HTMLButtonElement>('[data-test="quick-contact-new-org"]')!.click(); await flush();
    expect(q<HTMLButtonElement>('[data-test="quick-contact-save"]')!.disabled).toBe(true);
  });
});
