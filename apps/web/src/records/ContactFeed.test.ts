// @vitest-environment happy-dom
// Лента общения контрагента: письма всей команды, фильтры, чтение письма коллеги (GitLab #293).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, inject, nextTick, provide, ref, shallowRef, type App } from 'vue';
import type { ContactHistory, ContactHistoryItem } from '../api';

vi.mock('@/components/ui/select', () => {
  const SELECT_CTX = Symbol('select-ctx');
  const Select = defineComponent({
    props: { modelValue: String },
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      const dataTest = ref('');
      provide(SELECT_CTX, { setDataTest: (v: string) => { dataTest.value = v; } });
      return () => h('select', {
        'data-test': dataTest.value || undefined,
        value: props.modelValue,
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
      }, slots.default?.());
    },
  });
  const SelectTrigger = defineComponent({
    inheritAttrs: false,
    setup(_p, { attrs }) {
      const ctx = inject<{ setDataTest: (v: string) => void } | null>(SELECT_CTX, null);
      if (typeof attrs['data-test'] === 'string') ctx?.setDataTest(attrs['data-test']);
      return () => null;
    },
  });
  const SelectValue = defineComponent({ render: () => null });
  const SelectContent = defineComponent({ setup: (_p, { slots }) => () => slots.default?.() });
  const SelectItem = defineComponent({
    props: { value: String },
    setup(props, { slots }) { return () => h('option', { value: props.value }, slots.default?.()); },
  });
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});

import ContactFeed from './ContactFeed.vue';

const mocks = vi.hoisted(() => ({ contactMail: vi.fn(), contactMailFile: vi.fn(), linkCandidates: vi.fn(), linkDetails: vi.fn(), setLink: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));

type Action = Extract<ContactHistoryItem, { kind: 'action' }>;
const mail = (messageId: number, over: Partial<Action> = {}): Action => ({
  kind: 'action', id: -messageId, recordId: 1, recordTitle: 'Иван Клиентов', type: 'email', text: 'начало письма', channel: 'email',
  direction: 'in', createdAt: '2026-11-20T10:00:00+03:00', messageId, subject: `Тема ${messageId}`,
  userId: 7, userName: 'Анна', mine: true, mailbox: 'anna@example.com', attachments: 0, ...over,
});
const history = (items: ContactHistoryItem[]): ContactHistory => ({ records: [], actions: [], items });

let app: App; let host: HTMLDivElement;
const state = shallowRef<{ contactId: number; history: ContactHistory }>({ contactId: 1, history: history([]) });
const opened: Array<{ messageId: number; reply: boolean }> = [];
const openedRecords: number[] = [];
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) { await new Promise(r => setTimeout(r, 0)); await nextTick(); } };
async function mount(contactId: number, items: ContactHistoryItem[], recordFeed = false): Promise<void> {
  state.value = { contactId, history: history(items) };
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(ContactFeed, { ...state.value, recordFeed, onOpenMail: (p: { messageId: number; reply: boolean }) => opened.push(p), onOpenRecord: (id: number) => openedRecords.push(id) }) });
  app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); opened.length = 0; openedRecords.length = 0; vi.resetAllMocks(); });

const q = <T extends Element>(sel: string): T | null => host.querySelector<T>(sel);
const all = (sel: string): Element[] => [...host.querySelectorAll(sel)];
const click = async (sel: string): Promise<void> => { q<HTMLButtonElement>(sel)!.click(); await flush(); };

describe('лента общения контрагента', () => {
  it('показывает общение всей команды с именами сотрудников и разбивкой по дням', async () => {
    await mount(1, [mail(1), mail(2, { mine: false, userId: 8, userName: 'Борис', createdAt: '2026-11-19T10:00:00+03:00' })]);
    expect(all('[data-test="feed-day"]')).toHaveLength(2);
    expect(all('[data-test="feed-employee-name"]').map(n => n.textContent)).toEqual(['· Анна', '· Борис']);
    expect(host.textContent).toContain('ящик коллеги');
  });

  it('фильтр по сотруднику оставляет только его письма', async () => {
    await mount(1, [mail(1), mail(2, { mine: false, userId: 8, userName: 'Борис' })]);
    const select = q<HTMLSelectElement>('[data-test="feed-employee"]')!;
    select.value = '8'; select.dispatchEvent(new Event('change', { bubbles: true })); await flush();
    expect(all('[data-test="feed-item"]')).toHaveLength(1);
    expect(q('[data-test="feed-mail-2"]')).not.toBeNull();
  });

  it('своё письмо открывается в «Почте», сервер за ним не спрашиваем', async () => {
    await mount(1, [mail(1)]);
    await click('[data-test="feed-mail-1"]');
    expect(opened).toEqual([{ messageId: 1, reply: false }]);
    expect(mocks.contactMail).not.toHaveBeenCalled();
  });

  it('письмо коллеги разворачивается в ленте: участники, текст и вложения', async () => {
    mocks.contactMail.mockResolvedValue({
      ...mail(2, { mine: false, userName: 'Борис', mailbox: 'sales@example.com' }), text: 'полный текст письма',
      fromName: 'Клиент', fromEmail: 'client@x.ru', to: [{ name: null, email: 'sales@example.com' }], cc: [],
      files: [{ id: 5, filename: 'договор.pdf', mimeType: 'application/pdf', sizeBytes: 2048 }],
    });
    await mount(9, [mail(2, { mine: false })]);
    await click('[data-test="feed-mail-2"]');
    // Письмо открывается через карточку его контакта (recordId строки), а не через саму ленту.
    expect(mocks.contactMail).toHaveBeenCalledWith(1, 2);
    expect(opened).toEqual([]);
    const text = q('[data-test="feed-mail-opened"]')!.textContent!;
    expect(text).toContain('Клиент <client@x.ru>');
    expect(text).toContain('полный текст письма');
    expect(text).toContain('sales@example.com · Борис');
    expect(q('[data-test="feed-file-5"]')!.textContent).toContain('договор.pdf');
    expect(q('[data-test="feed-mail-2"]')!.getAttribute('aria-expanded')).toBe('true');
  });

  it('отказ сервера показан человеку, а не проглочен', async () => {
    mocks.contactMail.mockRejectedValue(new Error('Письмо не найдено'));
    await mount(9, [mail(2, { mine: false })]);
    await click('[data-test="feed-mail-2"]');
    expect(q('[role="alert"]')!.textContent).toBe('Письмо не найдено');
  });

  it('ответ по письму из прежней карточки не попадает в новую', async () => {
    let resolve: (v: unknown) => void = () => {};
    mocks.contactMail.mockReturnValue(new Promise(r => { resolve = r; }));
    await mount(9, [mail(2, { mine: false })]);
    await click('[data-test="feed-mail-2"]');
    state.value = { contactId: 10, history: history([mail(3)]) }; await flush();
    resolve({ ...mail(2, { mine: false }), files: [] }); await flush();
    expect(q('[data-test="feed-mail-opened"]')).toBeNull();
  });

  it('пустая лента и пустой результат фильтра различаются', async () => {
    await mount(1, []);
    expect(q('[data-test="feed-empty"]')!.textContent!.trim()).toBe('История пуста');
    app.unmount(); host.remove();
    await mount(1, [{ kind: 'record', id: 3, title: 'Сделка', objectTypeKey: 'deal', statusName: null, createdAt: '2026-11-20T09:00:00+03:00', dueAt: null }]);
    expect(q('[data-test="feed-empty"]')!.textContent!.trim()).toBe('По выбранным фильтрам ничего нет');
    await click('[data-test="feed-channel-all"]');
    expect(all('[data-test="feed-item"]')).toHaveLength(1);
    const recItem = q('[data-test="feed-item"]')!;
    expect(recItem.textContent).toContain('Сделка');
    expect(recItem.textContent).not.toContain('deal');
    recItem.querySelector<HTMLButtonElement>('button')!.click();
    expect(openedRecords).toEqual([3]);
  });

  const unclear = { state: 'unclear' as const, rule: 'auto' as const, recordId: null, recordTitle: null, recordTypeKey: null, hidden: false, decidedById: null, decidedByName: null, decidedAt: '2026-11-20T10:00:00Z' };

  it('событие с пометкой «уточнить» привязывается к договору в один клик, история видна', async () => {
    mocks.linkCandidates.mockResolvedValue([
      { id: 31, title: 'Д-12', typeKey: 'contract', statusName: 'Действует' },
      { id: 32, title: 'Д-13', typeKey: 'contract', statusName: 'Действует' },
    ]);
    mocks.linkDetails.mockResolvedValueOnce({ link: unclear, history: [{ fromTitle: null, toTitle: null, state: 'unclear', rule: 'auto', decidedByName: null, decidedAt: '2026-11-20T10:00:00Z' }] })
      .mockResolvedValueOnce({ link: null, history: [{ fromTitle: null, toTitle: 'Д-13', state: 'linked', rule: 'manual', decidedByName: 'Анна', decidedAt: '2026-11-21T10:00:00Z' }] });
    mocks.setLink.mockResolvedValue({ ...unclear, state: 'linked', rule: 'manual', recordId: 32, recordTitle: 'Д-13', recordTypeKey: 'contract', decidedByName: 'Анна' });
    await mount(1, [mail(1, { link: unclear })]);
    expect(q('[data-test="feed-link-toggle"]')!.textContent).toBe('уточнить');
    await click('[data-test="feed-link-toggle"]');
    expect(mocks.linkCandidates).toHaveBeenCalledWith(1);
    await click('[data-test="feed-link-candidate-32"]');
    expect(mocks.setLink).toHaveBeenCalledWith(1, 'email', 1, 32);
    expect(q('[data-test="feed-link-open"]')!.textContent).toBe('Договор: Д-13');
    expect(q('[data-test="feed-link-history"]')!.textContent).toContain('Анна: привязано к «Д-13»');
    q<HTMLButtonElement>('[data-test="feed-link-open"]')!.click();
    expect(openedRecords).toEqual([32]);
  });

  it('отказ сервера при привязке показан, метка не меняется', async () => {
    mocks.linkCandidates.mockResolvedValue([{ id: 31, title: 'Д-12', typeKey: 'contract', statusName: null }]);
    mocks.linkDetails.mockResolvedValue({ link: null, history: [] });
    mocks.setLink.mockRejectedValue(new Error('Договор или сделка не найдены'));
    await mount(1, [mail(1, { link: null })]);
    await click('[data-test="feed-link-toggle"]');
    await click('[data-test="feed-link-candidate-31"]');
    expect(q('[data-test="feed-link-panel"] [role="alert"]')!.textContent).toBe('Договор или сделка не найдены');
    expect(q('[data-test="feed-link-toggle"]')!.textContent).toBe('привязать');
  });

  it('у события без привязки-поля (комментарий) метки нет; в ленте договора нет «Все события»', async () => {
    await mount(1, [mail(1)], true);
    expect(q('[data-test="feed-link-toggle"]')).toBeNull();
    expect(q('[data-test="feed-channel-all"]')).toBeNull();
  });
});
