// @vitest-environment happy-dom
// Сводка по клиенту перед звонком (GitLab #294).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef, type App } from 'vue';
import type { ClientSummary, SummaryFact } from '../api';
import { factLabel, summarySections } from './client-summary';

const mocks = vi.hoisted(() => ({ clientSummary: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));
import ClientSummaryPanel from './ClientSummaryPanel.vue';

let app: App; let host: HTMLDivElement; const records: number[] = []; const mails: number[] = [];
const contactId = shallowRef(9);
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const fact = (ref: string, over: Partial<SummaryFact> = {}): SummaryFact => ({
  ref, kind: 'mail', recordId: 9, messageId: 100, mine: true, title: 'Запрос КП', date: new Date(2026, 10, 20, 12).toISOString(), text: 'Пришлите КП', direction: null, ...over,
});
const summary = (over: Partial<ClientSummary> = {}): ClientSummary => ({
  points: [{ text: 'Клиент просил КП на 10 мест', sources: ['Ф1'] }],
  promises: [{ text: 'Обещали выслать счёт', sources: ['Ф2'] }],
  nextStep: { text: 'Позвонить и уточнить сроки', sources: ['Ф2'] },
  facts: [fact('Ф1'), fact('Ф2', { kind: 'ticket', messageId: null, recordId: 44, title: 'Обращение №44' })], ai: true, note: null, ...over,
});
async function mount(): Promise<void> {
  contactId.value = 9;
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(ClientSummaryPanel, {
    contactId: contactId.value, onOpenRecord: (id: number) => records.push(id), onOpenMail: (p: { messageId: number }) => mails.push(p.messageId),
  }) });
  app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); records.length = 0; mails.length = 0; vi.resetAllMocks(); });
const q = <T extends Element>(sel: string): T | null => host.querySelector<T>(sel);
const click = async (sel: string): Promise<void> => { q<HTMLButtonElement>(sel)!.click(); await flush(); };

describe('сводка по клиенту', () => {
  it('подписи: дата с годом, длинное название обрезано; разделы — в порядке разговора, пустые скрыты', () => {
    expect(factLabel(fact('Ф1'))).toBe('письмо от 20.11.2026 · Запрос КП');
    expect(factLabel(fact('Ф1', { kind: 'invoice', date: null, title: 'x'.repeat(60) }))).toBe(`счёт · ${'x'.repeat(39)}…`);
    expect(summarySections(summary()).map((s) => s.key)).toEqual(['next', 'promises', 'points']);
    expect(summarySections(summary({ nextStep: null, promises: [] })).map((s) => s.key)).toEqual(['points']);
  });

  it('по нажатию готовит сводку; каждое утверждение ведёт на источник', async () => {
    mocks.clientSummary.mockResolvedValue(summary());
    await mount();
    expect(mocks.clientSummary).not.toHaveBeenCalled();
    await click('[data-test="client-summary-toggle"]');
    expect(mocks.clientSummary).toHaveBeenCalledWith(9);
    expect(q('[data-test="client-summary-next"]')!.textContent).toContain('Позвонить и уточнить сроки');
    expect(q('[data-test="client-summary-promises"]')!.textContent).toContain('Обещали выслать счёт');
    // Своё письмо открывается в «Почте», обращение — карточкой записи.
    await click('[data-test="client-summary-points"] [data-test="client-summary-source-Ф1"]');
    await click('[data-test="client-summary-next"] [data-test="client-summary-source-Ф2"]');
    expect(mails).toEqual([100]);
    expect(records).toEqual([44]);
    expect(host.textContent).toContain('Сводка не сохраняется');
    expect(q('[data-test="client-summary-ai"]')!.textContent).toContain('проверьте по источникам');
    expect(factLabel(fact('Ф1', { direction: 'out' }))).toBe('письмо (мы) от 20.11.2026 · Запрос КП');
  });

  it('письмо коллеги открывается через карточку контакта, а не в чужой почте', async () => {
    mocks.clientSummary.mockResolvedValue(summary({ facts: [fact('Ф1', { mine: false }), fact('Ф2')] }));
    await mount();
    await click('[data-test="client-summary-toggle"]');
    await click('[data-test="client-summary-points"] [data-test="client-summary-source-Ф1"]');
    expect(mails).toEqual([]);
    expect(records).toEqual([9]);
  });

  it('ИИ недоступен — показаны сами события и объяснение, без выводов', async () => {
    mocks.clientSummary.mockResolvedValue(summary({ points: [], promises: [], nextStep: null, ai: false, note: 'ИИ сейчас недоступен. Ниже — последние события.' }));
    await mount();
    await click('[data-test="client-summary-toggle"]');
    expect(q('[data-test="client-summary-note"]')!.textContent).toContain('ИИ сейчас недоступен');
    expect(q('[data-test="client-summary-facts"]')!.textContent).toContain('письмо от 20.11.2026 · Запрос КП');
    expect(q('[data-test="client-summary-points"]')).toBeNull();
  });

  it('отказ сервера показан с повтором; сводка прежней карточки в новую не попадает', async () => {
    mocks.clientSummary.mockRejectedValueOnce(new Error('Сводка по клиенту доступна только сотрудникам'));
    await mount();
    await click('[data-test="client-summary-toggle"]');
    expect(q('[role="alert"]')!.textContent).toContain('только сотрудникам');
    let resolve: (v: ClientSummary) => void = () => {};
    mocks.clientSummary.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    q<HTMLButtonElement>('[role="alert"] button')!.click(); await nextTick();
    contactId.value = 10; await flush();
    resolve(summary()); await flush();
    expect(q('[data-test="client-summary-points"]')).toBeNull();
    expect(q('[data-test="client-summary-toggle"]')!.getAttribute('aria-expanded')).toBe('false');
    // Новая карточка не зависла на «Готовим сводку…»: сводку можно запросить снова.
    mocks.clientSummary.mockResolvedValueOnce(summary());
    await click('[data-test="client-summary-toggle"]');
    expect(mocks.clientSummary).toHaveBeenLastCalledWith(10);
    expect(q('[data-test="client-summary-points"]')).not.toBeNull();
  });
});
