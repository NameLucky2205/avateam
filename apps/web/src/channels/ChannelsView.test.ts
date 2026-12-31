// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../http', () => ({ req: request }));
vi.mock('@/auth', async () => ({ currentUser: (await import('vue')).ref({ id: 1, role: 'owner' }) }));
vi.mock('@/components/ui/select', async () => {
  const { defineComponent, h: render, inject, provide, computed } = await import('vue');
  const KEY = Symbol('select');
  return {
    Select: defineComponent({
      props: { modelValue: String, disabled: Boolean },
      emits: ['update:modelValue'],
      setup(props, { emit, slots }) {
        provide(KEY, {
          value: computed(() => props.modelValue ?? ''),
          select: (v: string) => emit('update:modelValue', v),
        });
        return () => render('div', { 'data-ui-select': '' }, slots.default?.());
      },
    }),
    SelectTrigger: defineComponent({
      setup(_props, { attrs, slots }) {
        return () => render('button', { type: 'button', ...attrs }, slots.default?.());
      },
    }),
    SelectValue: defineComponent({
      props: { placeholder: String },
      setup(props) {
        const ctx = inject<{ value: { value: string } }>(KEY);
        return () => render('span', ctx?.value.value || props.placeholder || '');
      },
    }),
    SelectContent: defineComponent({
      setup(_props, { slots }) {
        return () => render('div', { 'data-ui-select-content': '' }, slots.default?.());
      },
    }),
    SelectItem: defineComponent({
      props: { value: { type: String, required: true }, disabled: Boolean },
      setup(props, { slots }) {
        const ctx = inject<{ select: (v: string) => void }>(KEY);
        return () => render('button', {
          type: 'button',
          'data-select-option': props.value,
          disabled: props.disabled,
          onClick: () => ctx?.select(props.value),
        }, slots.default?.());
      },
    }),
  };
});

import ChannelsView from './ChannelsView.vue';

const missedCall = {
  actionId: 41, recordId: 501, recordTitle: 'Помощь с подключением', recordTypeKey: 'ticket',
  channel: 'phone', direction: 'in', text: 'Клиент не дождался ответа',
  occurredAt: '2026-11-20T12:34:53Z', receivedAt: '2026-11-20T12:34:54Z',
  contact: { id: 301, title: 'Иван Петров' }, companyTitle: 'Компания клиента', bot: null,
  via: null, recipient: '+74951234567',
  response: { status: 'unanswered', answeredAt: null, answeredBy: null, answerActionId: null },
  processing: { status: 'needs_reply', assignees: [{ id: 7, name: 'Оператор поддержки' }], handledBy: null, handledAt: null, note: null },
  ticketStatus: { key: 'new', title: 'Новая', active: true },
  call: {
    sessionId: 'test-session', outcome: 'missed', outcomeSource: 'events', durationSeconds: 35,
    requestedNumber: '+74951234567', answeredBy: null, ivrSelection: null,
    ivrSelectionAvailable: false, historyComplete: true,
    route: [
      { state: 'calling', occurredAt: '2026-11-20T12:34:20Z', from: '+79990000001', target: 'sip:703@test.rt.ru', fromExtension: null, targetExtension: '703' },
      { state: 'end', occurredAt: '2026-11-20T12:34:53Z', from: '+79990000001', target: 'sip:703@test.rt.ru', fromExtension: null, targetExtension: '703' },
    ],
  },
  permissions: { canTake: true, canHandle: true, canReply: true },
};
const telegramMessage = {
  ...missedCall, actionId: 42, recordId: 502, recordTitle: 'Не работает приложение', channel: 'telegram',
  text: 'Нужна помощь с запуском', contact: { id: 302, title: 'Мария Иванова' },
  bot: { id: 5, title: 'Техподдержка', username: 'support_bot' }, recipient: 'chat-9', call: null,
};
const entries = [missedCall, telegramMessage];
type FixtureEntry = Omit<(typeof entries)[number], 'ticketStatus' | 'contact'> & { ticketStatus: typeof missedCall.ticketStatus | null; contact: typeof missedCall.contact | null };
// Состояние каналов (GitLab #296): Telegram подключён и писал, MAX — нет.
const channelStates = [
  { channel: 'telegram', label: 'Telegram', state: 'connected', configured: true, canSend: true, points: 1, lastInboundAt: '2026-11-23T11:40:00Z', lastError: '', hint: '' },
  { channel: 'max', label: 'MAX', state: 'disconnected', configured: false, canSend: false, points: 0, lastInboundAt: null, lastError: '', hint: 'Добавьте и подключите бота в «Настройки → Каналы».' },
];
const page = (items: FixtureEntry[] = entries) => ({
  entries: items, total: items.length, limit: 50, offset: 0,
  counts: { all: 62, needsReply: 12, inProgress: 3, handled: 47, byChannel: { phone: 9, telegram: 8, whatsapp: 5, max: 4, email: 36 } },
});

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };
function mount(onOpenRecord?: (id: number) => void, onOpenSettings?: (screen: string) => void) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(ChannelsView, { teamId: 11, onOpenRecord, onOpenSettings }) }); app.mount(host);
}
function button(text: string) {
  const result = [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.includes(text));
  expect(result, `Кнопка «${text}» должна быть доступна`).toBeTruthy();
  return result!;
}
const queueCalls = () => request.mock.calls.filter(([url]) => String(url).startsWith('/api/inbound/queue'));
// Текст строк журнала без фильтров: в выпадающих списках есть те же слова («Нет ответа»).
const listText = () => host!.querySelector('[aria-label="Обращения"]')?.textContent ?? '';

beforeEach(() => {
  request.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/inbound/queue/41')) return { entry: missedCall, timeline: [], timelineTotal: 0, hasMoreTimeline: false };
    if (url.startsWith('/api/inbound/queue')) return page();
    if (url.startsWith('/api/inbound/log/counts')) return { all: 62, byChannel: { phone: 9, telegram: 8 } };
    if (url.startsWith('/api/inbound/log')) return entries.map((e) => ({ ...e, createdAt: e.occurredAt, type: e.call ? 'call' : 'message', contactId: e.contact.id, contactTitle: e.contact.title }));
    if (url.startsWith('/api/channels/status')) return channelStates;
    return [];
  });
});
afterEach(() => { app?.unmount(); host?.remove(); document.body.innerHTML = ''; request.mockReset(); vi.useRealTimers(); app = undefined; host = undefined; });

describe('единый журнал помогает не оставлять клиента без ответа', () => {
  it('из «Обзора» открывает все входящие той же команды и сохраняет точные границы до изменения периода', async () => {
    host = document.createElement('div');
    document.body.append(host);
    const overviewWindow = {
      dateFrom: '2026-10-12T15:00:00.000Z', dateTo: '2026-10-19T15:00:00.000Z', timeZone: 'Asia/Yakutsk',
    };
    app = createApp(ChannelsView, { teamId: 11, overviewWindow });
    app.mount(host);
    await flush();
    const params = new URL(String(queueCalls()[0]![0]), 'https://erp.test').searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      teamId: '11', status: 'all', direction: 'in', from: overviewWindow.dateFrom, to: '2026-10-19T14:59:59.999Z',
    });
    const dates = [...host.querySelectorAll<HTMLInputElement>('input[type="date"]')];
    expect(dates.map((item) => item.value)).toEqual(['2026-10-13', '2026-10-19']);
    expect(host.querySelectorAll('select')).toHaveLength(0);
    const periodSelect = host.querySelector<HTMLElement>('[aria-label="Период"]')!.closest('[data-ui-select]')!;
    periodSelect.querySelector<HTMLButtonElement>('[data-select-option="all"]')!.click();
    await flush();
    expect(String(queueCalls().at(-1)![0])).not.toContain('from=');
  });

  it('сразу открывает серверную очередь требующих ответа с областью команды', async () => {
    mount(); await flush();
    const first = queueCalls()[0];
    expect(first, 'Очередь должна загружаться с нового серверного маршрута').toBeTruthy();
    const query = new URL(String(first![0]), 'https://erp.test').searchParams;
    expect(query.get('status')).toBe('needs_reply');
    expect(query.get('teamId')).toBe('11');
    expect(query.get('limit')).toBe('50');
    expect(host!.textContent).toContain('Требуют ответа');
    expect(host!.textContent).toContain('12');
  });

  it('подключения ботов в журнале больше не живут: администратора ведёт в настройки кнопка', async () => {
    const openSettings = vi.fn();
    mount(undefined, openSettings); await flush();
    expect(host!.textContent).not.toContain('Боты для обращений');
    expect(host!.querySelector('details')).toBeNull();
    button('Настройки каналов').click(); await flush();
    expect(openSettings).toHaveBeenCalledWith('channels');
  });

  it('у кнопки канала видно, подключён ли он, а не только сколько событий', async () => {
    const openSettings = vi.fn();
    mount(undefined, openSettings); await flush();
    expect(button('Telegram').title).toMatch(/^Telegram: 1 бот, последнее сообщение 23\.11\.2026/);
    expect(button('MAX').title).toBe('MAX: не подключён');
    const attention = host!.querySelector('[data-channel-attention]');
    expect(attention?.textContent).toContain('Не подключены: MAX');
    attention!.querySelector('button')!.click(); await flush();
    expect(openSettings).toHaveBeenCalledWith('channels');
  });

  it('показывает масштаб сбоя почты в подсказке и строке администратора', async () => {
    const email = {
      channel: 'email', label: 'Email', state: 'error', configured: true, points: 4, lastInboundAt: null,
      mailSync: { failed: 1, stale: 0, unchecked: 0, latestSuccessAt: '2026-11-23T09:00:00.000Z' },
    };
    request.mockImplementation(async (url: string) => url.startsWith('/api/channels/status') ? [email] : page());
    mount(); await flush();
    expect(button('Email').title).toContain('ошибка приёма у 1 из 4');
    expect(button('Email').title).toContain('в журнале нет входящих писем');
    expect(host!.querySelector('[data-channel-attention]')?.textContent).toContain('Email — ошибка приёма у 1 из 4');
  });

  it('выделяет пропущенный звонок, но не дублирует «Нет ответа» у сообщения в очереди на ответ', async () => {
    mount(); await flush();
    expect(listText()).toContain('Пропущен');
    expect(listText()).not.toContain('Нет ответа');
    expect(host!.textContent).toContain('Оператор поддержки');
    expect(host!.textContent).toContain('Техподдержка');
    expect(host!.textContent).toContain('Иван Петров');
  });

  it('показывает «Нет ответа» у сообщения, которое уже взяли в работу, но ещё не ответили', async () => {
    const taken = { ...telegramMessage, processing: { ...telegramMessage.processing, status: 'in_progress' } };
    request.mockImplementation(async (url: string) => (url.startsWith('/api/inbound/queue') ? page([taken]) : []));
    mount(); await flush();
    expect(listText()).toContain('Нет ответа');
  });

  it('не повторяет статус обработки в каждой строке внутри вкладки этого статуса', async () => {
    mount(); await flush();
    expect(listText()).not.toContain('Требует ответа');
    button('Все события').click(); await flush();
    expect(listText()).toContain('Требует ответа');
  });

  it('делит строки по дням и пишет номер телефона по группам', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-22T10:00:00'));
    const bare = { ...missedCall, contact: null, recipient: '79000000049' };
    request.mockImplementation(async (url: string) => (url.startsWith('/api/inbound/queue') ? page([bare]) : []));
    mount(); await flush();
    const day = host!.querySelector('h2');
    expect(day?.textContent).toContain('Пятница, 20 ноября');
    expect(host!.textContent).toContain('+7 900 000-00-49');
    expect(host!.textContent).not.toContain('79000000049');
  });

  it('задаёт период одним выбором и подставляет даты, а не оставляет пустые поля', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-22T10:00:00'));
    mount(); await flush();
    expect(host!.querySelectorAll('select')).toHaveLength(0);
    const period = host!.querySelector<HTMLElement>('[aria-label="Период"]')!.closest('[data-ui-select]')!;
    expect(host!.querySelector('input[type="date"]')).toBeNull();
    period.querySelector<HTMLButtonElement>('[data-select-option="week"]')!.click(); await flush();
    const query = new URL(String(queueCalls().at(-1)![0]), 'https://erp.test').searchParams;
    expect(new Date(query.get('from')!).getTime()).toBe(new Date('2026-11-16T00:00:00').getTime());
    expect(new Date(query.get('to')!).getTime()).toBe(new Date('2026-11-22T23:59:59.999').getTime());
    period.querySelector<HTMLButtonElement>('[data-select-option="custom"]')!.click(); await flush();
    const dates = [...host!.querySelectorAll<HTMLInputElement>('input[type="date"]')].map((input) => input.value);
    expect(dates).toEqual(['2026-11-16', '2026-11-22']);
  });

  it('фильтрует канал на сервере и сбрасывает страницу, а не скрывает строки одной старой выборки', async () => {
    mount(); await flush();
    button('Telegram').click(); await flush();
    const urls = queueCalls().map(([url]) => new URL(String(url), 'https://erp.test').searchParams);
    expect(urls.some((query) => query.get('channel') === 'telegram' && query.get('offset') === '0')).toBe(true);
  });

  it('открывает маршрут звонка и честно обозначает отсутствующие данные IVR', async () => {
    mount(); await flush();
    button('Иван Петров').click(); await flush();
    expect(request).toHaveBeenCalledWith('/api/inbound/queue/41');
    expect(document.body.textContent).toContain('Маршрут звонка');
    expect(document.body.textContent).toContain('703');
    expect(document.body.textContent).toContain('РТК не передал выбор в меню');
    expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('открывает связанную карточку контакта с правильной подписью для старых писем', async () => {
    const contactEmail = { ...telegramMessage, recordId: 302, recordTypeKey: 'contact', channel: 'email', ticketStatus: null };
    const openRecord = vi.fn();
    request.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/inbound/queue/42')) return { entry: contactEmail, timeline: [], timelineTotal: 0, hasMoreTimeline: false };
      if (url.startsWith('/api/inbound/queue')) return page([contactEmail]);
      return [];
    });
    mount(openRecord); await flush(); button('Мария Иванова').click(); await flush();
    button('Открыть контакт').click(); await flush();
    expect(openRecord).toHaveBeenCalledWith(302);
    expect(document.body.textContent).not.toContain('Открыть обращение');
  });

  it('показывает протокол АТС без интерпретации кодов и не принимает голосовое меню за ответ сотрудника', async () => {
    const pbxEntry = {
      ...missedCall,
      call: {
        ...missedCall.call, outcome: 'answered', answerEvidence: 'pbx',
        startedAt: '2026-11-20T12:34:37Z', providerCheckedAt: '2026-11-20T12:36:00Z',
        providerLog: [
          { elapsedSeconds: 0, code: 'el', value: 'Номер клиента' },
          { elapsedSeconds: 3, code: 'ri', value: '<b>Главное меню AVA</b>' },
          { elapsedSeconds: 19, code: 'cd', value: 'Номер клиента' },
        ],
        providerLogTruncated: true,
      },
    };
    request.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/inbound/queue/41')) return { entry: pbxEntry, timeline: [], timelineTotal: 0, hasMoreTimeline: false };
      if (url.startsWith('/api/inbound/queue')) return page();
      return [];
    });
    mount(); await flush(); button('Иван Петров').click(); await flush();
    const protocol = [...document.querySelectorAll('details')].find((el) => el.querySelector('summary')?.textContent?.includes('Протокол АТС'));
    expect(protocol).toBeTruthy();
    expect(protocol!.open).toBe(false);
    expect(protocol!.textContent).toContain('3 с');
    expect(protocol!.textContent).toContain('ri');
    expect(protocol!.textContent).toContain('<b>Главное меню AVA</b>');
    expect(protocol!.querySelector('b')).toBeNull();
    expect(protocol!.textContent).toContain('Протокол сокращён');
    expect(document.body.textContent).toContain('Ответ сотрудника не подтверждён');
    expect(document.body.textContent).toContain('РТК не передал выбор в меню');
    expect(document.body.textContent).toContain('Получено в ERP');
    expect(document.body.textContent).toContain('Начало по данным АТС');
  });

  it('явно показывает сбой проверки АТС и не называет неудачную попытку получением сведений', async () => {
    const unavailableCall = {
      ...missedCall,
      call: {
        ...missedCall.call, enrichmentStatus: 'unavailable',
        enrichmentMessage: 'Не удалось получить подробности звонка из АТС.',
        providerCheckedAt: '2026-11-20T12:36:00Z', providerLog: [],
      },
    };
    request.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/inbound/queue/41')) return { entry: unavailableCall, timeline: [], timelineTotal: 0, hasMoreTimeline: false };
      if (url.startsWith('/api/inbound/queue')) return page();
      return [];
    });
    mount(); await flush(); button('Иван Петров').click(); await flush();
    const warning = document.querySelector('[aria-label="Статус данных АТС"]');
    expect(warning).toBeTruthy();
    expect(warning!.textContent).toContain('Не удалось получить подробности звонка из АТС.');
    expect(warning!.closest('details')).toBeNull();
    expect(document.body.textContent).toContain('Проверка данных АТС');
    expect(document.body.textContent).not.toContain('Сведения АТС получены');
    const attemptTime = document.querySelector('time[datetime="2026-11-20T12:36:00Z"]');
    expect(attemptTime).toBeTruthy();
    expect(attemptTime!.closest('details')).toBeNull();
  });

  it('просит результат обработки перед ручным закрытием и отправляет его только явно', async () => {
    mount(); await flush();
    button('Обработать').click(); await flush();
    const save = button('Сохранить результат');
    expect(save.disabled).toBe(true);
    const note = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Результат обработки"]');
    expect(note).toBeTruthy();
    note!.value = 'Перезвонили, клиент получил помощь';
    note!.dispatchEvent(new Event('input', { bubbles: true })); await flush();
    expect(save.disabled).toBe(false);
    save.click(); await flush();
    const post = request.mock.calls.find(([url, init]) => url === '/api/inbound/queue/41/handling' && init?.method === 'POST');
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post![1].body))).toEqual({ state: 'handled', note: 'Перезвонили, клиент получил помощь' });
  });

  it('не подменяет новую страницу поздним ответом от предыдущего фильтра', async () => {
    let resolveOld: (value: ReturnType<typeof page>) => void = () => {};
    request.mockImplementation((url: string) => {
      if (url.startsWith('/api/inbound/queue')) {
        if (new URL(url, 'https://erp.test').searchParams.get('channel') === 'telegram') return Promise.resolve(page([telegramMessage]));
        return new Promise((resolve) => { resolveOld = resolve; });
      }
      return Promise.resolve([]);
    });
    mount(); await flush();
    button('Telegram').click(); await flush();
    expect(host!.textContent).toContain('Мария Иванова');
    resolveOld(page([missedCall])); await flush();
    expect(host!.textContent).toContain('Мария Иванова');
    expect(host!.textContent).not.toContain('Иван Петров');
  });

  it('показывает сбой загрузки, не выдавая отсутствие данных за пустую очередь', async () => {
    request.mockRejectedValue(new Error('Сервер недоступен'));
    mount(); await flush();
    expect(host!.querySelector('[role="alert"]')?.textContent).toContain('Сервер недоступен');
    expect(host!.textContent).not.toContain('Нет обращений без ответа');
    expect(button('Повторить')).toBeTruthy();
  });

  it('показывает ноль для отсутствующего канала только после полного ответа сервера', async () => {
    let resolvePage: (value: ReturnType<typeof page>) => void = () => {};
    request.mockImplementation(() => new Promise((resolve) => { resolvePage = resolve; }));
    mount(); await flush();
    expect(button('MAX').textContent).toContain('—');
    const data = page(); data.counts.byChannel = { phone: 1 } as typeof data.counts.byChannel;
    resolvePage(data); await flush();
    expect(button('MAX').textContent).toContain('0');
  });

  it('запрашивает поиск на сервере после ввода и не создаёт результат обработки при поиске', async () => {
    vi.useFakeTimers();
    mount(); await flush();
    const input = host!.querySelector<HTMLInputElement>('input[placeholder="Клиент, номер или текст"]')!;
    input.value = '  Петров  ';
    input.dispatchEvent(new Event('input', { bubbles: true })); await flush();
    await vi.advanceTimersByTimeAsync(260); await flush();
    const query = new URL(String(queueCalls().at(-1)![0]), 'https://erp.test').searchParams;
    expect(query.get('search')).toBe('Петров');
    expect(query.get('offset')).toBe('0');
    expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('возвращается на существующую страницу, если последняя страница опустела после обработки', async () => {
    request.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/inbound/queue')) {
        const query = new URL(url, 'https://erp.test').searchParams;
        if (query.get('offset') === '50') return { ...page([]), total: 1, offset: 50 };
        return { ...page([missedCall]), total: queueCalls().length === 1 ? 51 : 1 };
      }
      return [];
    });
    mount(); await flush(); button('Далее').click(); await flush(); await flush();
    expect(new URL(String(queueCalls().at(-1)![0]), 'https://erp.test').searchParams.get('offset')).toBe('0');
    expect(host!.textContent).toContain('Иван Петров');
  });

  it('сохраняет введённый результат и объясняет отказ, если сервер не разрешил обработку', async () => {
    request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') throw new Error('Нет права на обработку обращения');
      if (url.startsWith('/api/inbound/queue')) return page();
      return [];
    });
    mount(); await flush(); button('Обработать').click(); await flush();
    const note = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Результат обработки"]')!;
    note.value = 'Связались с клиентом'; note.dispatchEvent(new Event('input', { bubbles: true })); await flush();
    button('Сохранить результат').click(); await flush();
    expect(document.body.textContent).toContain('Нет права на обработку обращения');
    expect(note.value).toBe('Связались с клиентом');
    expect(button('Сохранить результат').disabled).toBe(false);
  });
});
