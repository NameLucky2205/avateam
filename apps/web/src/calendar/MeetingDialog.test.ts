// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { CalendarEvent, CalendarInvitationDraft, CalendarSuggestion } from '../api';
import MeetingDialog from './MeetingDialog.vue';
import { currentUser } from '../auth';

const { createMeeting, updateMeeting, acceptSuggestion, parseInvitation, loadTimeZone } = vi.hoisted(() => ({
  createMeeting: vi.fn(), updateMeeting: vi.fn(), acceptSuggestion: vi.fn(), parseInvitation: vi.fn(), loadTimeZone: vi.fn(),
}));
vi.mock('../auth', async () => { const { ref } = await import('vue'); return { currentUser: ref({ id: 7, isStaff: true }), authHeader: () => ({}), clearAuth: vi.fn() }; });
vi.mock('../http', () => ({ req: vi.fn(async () => ({
  participants: [], contacts: [], canEdit: true, agenda: 'Проверить', reminderMinutes: 30, outcomeVersion: 'a'.repeat(64),
})) }));
vi.mock('../records/RecordRefPicker.vue', async () => {
  const { h, defineComponent } = await import('vue');
  return { default: defineComponent({
    props: { objectTypeKey: String },
    emits: ['pick', 'open'],
    setup: (props, { emit }) => () => h('button', { type: 'button', onClick: () => emit('pick', props.objectTypeKey === 'contact' ? 21 : 70) }, 'Выбрать ' + props.objectTypeKey),
  }) };
});
vi.mock('../api', () => ({ api: {
  calendar: { createMeeting, updateMeeting, acceptSuggestion, parseInvitation, inviteCandidates: async () => [] },
  record: async (id: number) => ({ objectTypeKey: id === 21 ? 'contact' : 'deal', title: 'Клиент' }),
} }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('./calendar-timezone', async () => {
  const { ref } = await import('vue');
  return { calendarTimeZone: ref('Asia/Yakutsk'), loadCalendarTimeZone: loadTimeZone };
});
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent, h } = await import('vue');
  const wrapper = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) });
  return {
    Dialog: wrapper, DialogContent: wrapper, DialogFooter: wrapper, DialogHeader: wrapper,
    DialogTitle: wrapper, DialogDescription: wrapper,
  };
});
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
        return () => render('div', { 'data-ui-select': '', 'data-value': props.modelValue ?? '' }, slots.default?.());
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

const draft: CalendarInvitationDraft = {
  title: '', startAt: null, endAt: null, allDay: false, location: null,
  joinUrl: 'https://telemost.yandex.ru/j/123', platformName: 'Телемост', fromIcs: false,
};
let app: App;
let host: HTMLDivElement;
const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
function mount(props: Record<string, unknown> = {}): void {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ setup: () => () => h(MeetingDialog, { open: true, ...props }) }); app.mount(host);
}
function button(text: string): HTMLButtonElement {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes(text))!;
}
function fill(selector: string, value: string): void {
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  input.value = value; input.dispatchEvent(new Event('input', { bubbles: true }));
}
function selectContainer(triggerSelector: string): HTMLElement {
  expect(host.querySelectorAll('select')).toHaveLength(0);
  return host.querySelector<HTMLElement>(triggerSelector)!.closest<HTMLElement>('[data-ui-select]')!;
}
function pickOption(triggerSelector: string, value: string): void {
  selectContainer(triggerSelector).querySelector<HTMLButtonElement>(`[data-select-option="${value}"]`)!.click();
}

beforeEach(() => {
  currentUser.value!.isStaff = true;
  vi.clearAllMocks();
  createMeeting.mockResolvedValue({});
  updateMeeting.mockResolvedValue({});
  acceptSuggestion.mockResolvedValue({});
  parseInvitation.mockResolvedValue(draft);
  loadTimeZone.mockResolvedValue('Asia/Yakutsk');
});
afterEach(() => { app?.unmount(); host?.remove(); });

describe('внешний пользователь календаря', () => {
  it('создаёт личную встречу без доступа к сотрудникам и CRM', async () => {
    currentUser.value!.isStaff = false;
    mount(); await flush();
    expect(button('Участники, ответы')).toBeUndefined();
    fill('#md-title', 'Личная встреча'); fill('#md-location', 'Зал'); await nextTick();
    button('Создать встречу').click(); await flush();
    expect(createMeeting).toHaveBeenCalledWith({
      title: 'Личная встреча', location: 'Зал', startAt: expect.any(String), endAt: expect.any(String), allDay: false,
    });
  });
  it('при отзыве доступа не передаёт ранее заполненные повестку, результат и дату сделки', async () => {
    mount({ meeting: { id: 'meeting:20', source: 'meeting', title: 'План', startAt: '2030-01-01T12:00:00Z',
      endAt: null, allDay: false, location: null, color: null, recordId: 23, calendarAccountId: null } });
    await flush(); button('Участники, ответы').click(); await flush();
    fill('#md-agenda', 'Личный план'); fill('#md-reminder', '35');
    fill('#md-outcome', 'Итог'); fill('#md-next-contact', '2030-01-07');
    currentUser.value!.isStaff = false;
    await nextTick();
    expect(button('Участники, ответы')).toBeUndefined();
    expect(button('Пригласить сотрудников')).toBeUndefined();
    expect(button('Скачать .ics')).toBeDefined();
    expect(host.querySelector('#md-outcome')).toBeNull();
    fill('#md-title', 'Перенос'); await nextTick();
    button('Сохранить').click(); await flush();
    expect(updateMeeting).toHaveBeenCalledWith(20, {
      title: 'Перенос', location: null, startAt: '2030-01-01T12:00:00.000Z', endAt: null, allDay: false,
    });
  });
});

describe('импорт приглашения сначала показывает редактируемые поля', () => {
  it('сохраняет повестку, напоминание и доступный проект без приглашения клиента по почте', async () => {
    mount(); await flush();
    fill('#md-title', 'План'); await nextTick();
    button('Участники, ответы').click(); await flush();
    fill('#md-agenda', '  Оценить сроки  ');
    fill('#md-reminder', '35');
    pickOption('#md-link-type', 'project');
    await nextTick(); button('Выбрать project').click(); await nextTick();
    button('Выбрать contact').click(); await flush();
    pickOption('[aria-label="Ответ контакта Клиент"]', 'accepted'); await nextTick();
    button('Создать встречу').click(); await flush();
    expect(createMeeting).toHaveBeenCalledWith(expect.objectContaining({
      recordId: 70, agenda: 'Оценить сроки', reminderMinutes: 35, contacts: [{ id: 21, response: 'accepted' }],
    }));
  });

  it('записывает итог в выбранную сделку только после явного ввода, не заменяет прежний список контактов', async () => {
    mount({ meeting: { id: 'meeting:20', source: 'meeting', title: 'План', startAt: '2030-01-01T12:00:00Z',
      endAt: null, allDay: false, location: null, color: null, recordId: 23, calendarAccountId: null } });
    await flush(); button('Участники, ответы').click(); await flush();
    expect(host.querySelector<HTMLTextAreaElement>('#md-agenda')!.value).toBe('Проверить');
    fill('#md-outcome', 'Приняли'); fill('#md-next-contact', '2030-01-07');
    button('Скрыть участников').click(); await nextTick(); button('Участники, ответы').click(); await flush();
    updateMeeting.mockRejectedValueOnce(new Error('Нет ответа сервера'));
    button('Сохранить').click(); await flush();
    const input = updateMeeting.mock.calls[0]![1];
    expect(input.outcome).toEqual({
      dealId: 23, text: 'Приняли', nextContactDate: '2030-01-07',
      version: 'a'.repeat(64), operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(input).not.toHaveProperty('contacts');
    expect(input).not.toHaveProperty('agenda');
    button('Сохранить').click(); await flush();
    expect(updateMeeting.mock.calls[1]![1].outcome).toEqual(input.outcome);
  });

  it('участнику не предлагает менять контакты и публиковать результат', async () => {
    mount({ meeting: { id: 'meeting:20', source: 'meeting', title: 'План', startAt: '2030-01-01T12:00:00Z',
      endAt: null, allDay: false, location: null, color: null, recordId: 23, calendarAccountId: null, canEdit: false } });
    await flush(); button('Участники, ответы').click(); await flush();
    expect(host.textContent).toContain('Проверить');
    expect(host.querySelector('#md-outcome')).toBeNull();
    expect(host.querySelector('#md-agenda')).toBeNull();
    expect(button('Выбрать contact')).toBeUndefined();
  });

  it('позволяет править название, сохраняя защищённые CRM-поля без повторной отправки скрытого места', async () => {
    mount({ meeting: { id: 'meeting:20', source: 'meeting', title: 'Встреча', startAt: '2030-01-01T12:00:00Z',
      endAt: null, allDay: false, location: null, color: null, recordId: null, calendarAccountId: null,
      readOnlyFields: ['location', 'allDay'] } });
    await flush();
    expect(host.querySelector<HTMLInputElement>('#md-location')!.disabled).toBe(true);
    expect(host.querySelector<HTMLElement>('[role="checkbox"]')!.getAttribute('data-disabled')).not.toBeNull();
    fill('#md-title', 'Новое название'); await nextTick();
    button('Сохранить').click(); await flush();
    expect(updateMeeting).toHaveBeenCalledWith(20, expect.objectContaining({ title: 'Новое название', allDay: false }));
    expect(updateMeeting.mock.calls[0]![1]).not.toHaveProperty('location');
  });

  it('ссылка без времени требует заполнить название, дату и время до сохранения', async () => {
    mount({ pasteOnOpen: true }); await flush();
    fill('#md-invitation', draft.joinUrl!); await nextTick();
    button('Заполнить поля').click(); await flush();
    expect(parseInvitation).toHaveBeenCalledWith(draft.joinUrl);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Время начала"]')!.value).toBe('');
    expect(button('Создать встречу').disabled).toBe(true);
    expect(createMeeting).not.toHaveBeenCalled();
    fill('#md-title', 'Обсуждение проекта');
    fill('[aria-label="Дата начала"]', '2026-10-06');
    await nextTick();
    expect(button('Создать встречу').disabled).toBe(true);
    fill('[aria-label="Время начала"]', '15:30'); await nextTick();
    expect(button('Создать встречу').disabled).toBe(false);
    button('Создать встречу').click(); await flush();
    expect(createMeeting).toHaveBeenCalledWith({
      title: 'Обсуждение проекта', startAt: '2026-10-06T06:30:00.000Z', endAt: null,
      allDay: false, location: draft.joinUrl,
    });
  });

  it('предложение принимается через свой источник и не создаёт независимый дубль', async () => {
    const suggestion: CalendarSuggestion = {
      ...draft, id: 'mail:81', source: 'mail', sourceId: 81, sourceTitle: 'Письмо клиента', recordId: null,
      preview: 'Созвон', title: 'Созвон', startAt: '2026-02-01T17:30:00Z', endAt: '2026-02-01T18:15:00Z',
    };
    mount({ suggestion }); await flush();
    expect(host.querySelector('#md-repeat')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Дата начала"]')!.value).toBe('2026-02-02');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Время начала"]')!.value).toBe('02:30');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Время окончания"]')!.value).toBe('03:15');
    button('Создать встречу').click(); await flush();
    expect(acceptSuggestion).toHaveBeenCalledWith('mail:81', expect.objectContaining({ startAt: '2026-02-01T17:30:00.000Z', endAt: '2026-02-01T18:15:00.000Z' }));
    expect(createMeeting).not.toHaveBeenCalled();
  });

  it('ошибка загрузки личного пояса блокирует форму и предлагает повторить', async () => {
    loadTimeZone.mockRejectedValueOnce(new Error('Не удалось загрузить часовой пояс'));
    mount(); await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Не удалось загрузить часовой пояс');
    expect(host.querySelector('#md-title')).toBeNull();
    expect(button('Создать встречу').disabled).toBe(true);
    button('Повторить').click(); await flush();
    expect(host.querySelector('#md-title')).not.toBeNull();
    expect(host.textContent).toContain('Asia/Yakutsk');
  });

  it('окончание должно быть позже начала, одинаковое время не отправляется на сервер', async () => {
    mount({ prefill: { ...draft, title: 'Встреча', startAt: '2026-10-07T07:00:00Z', endAt: '2026-10-07T08:00:00Z', fromIcs: true, sourceTimeZone: 'Europe/Moscow' } }); await flush();
    expect(host.querySelector('[data-invitation-time-source]')!.textContent).toContain('Дата и время взяты из приглашения');
    expect(host.querySelector('[data-invitation-time-source]')!.textContent).toContain('Europe/Moscow');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Время начала"]')!.value).toBe('16:00');
    fill('[aria-label="Время окончания"]', '16:00'); await nextTick();
    expect(button('Создать встречу').disabled).toBe(true);
    expect(host.textContent).toContain('Окончание должно быть позже начала');
    expect(createMeeting).not.toHaveBeenCalled();
    fill('[aria-label="Время окончания"]', '17:00'); await nextTick();
    expect(button('Создать встречу').disabled).toBe(false);
  });

  it('создаёт все повторы одним запросом с общим числом встреч', async () => {
    mount(); await flush();
    fill('#md-title', 'Планёрка');
    fill('[aria-label="Дата начала"]', '2026-10-20');
    fill('[aria-label="Время начала"]', '09:00');
    fill('[aria-label="Дата окончания"]', '2026-10-20');
    fill('[aria-label="Время окончания"]', '09:30');
    const frequency = selectContainer('#md-repeat');
    expect(frequency.dataset.value).toBe('__none__');
    expect([...frequency.querySelectorAll<HTMLElement>('[data-select-option]')].map((o) => o.dataset.selectOption)).toEqual(['__none__', 'daily', 'weekly', 'monthly']);
    pickOption('#md-repeat', 'weekly');
    await nextTick();
    const count = selectContainer('#md-repeat-count');
    const countOpts = [...count.querySelectorAll<HTMLElement>('[data-select-option]')].map((o) => o.dataset.selectOption);
    expect([countOpts[0], countOpts[10]]).toEqual(['2', '12']);
    pickOption('#md-repeat-count', '5');
    await nextTick();
    expect(host.textContent).toContain('Каждую можно изменить или удалить отдельно');
    button('Создать серию').click(); await flush();
    expect(createMeeting).toHaveBeenCalledOnce();
    expect(createMeeting).toHaveBeenCalledWith(expect.objectContaining({
      startAt: '2026-10-20T00:00:00.000Z', endAt: '2026-10-20T00:30:00.000Z',
      repeat: { frequency: 'weekly', count: 5 },
    }));
  });

  it('последний день включён в форму и преобразуется в исключительную границу API', async () => {
    mount({ prefill: { ...draft, title: 'Выезд', startAt: '2026-10-19T15:00:00Z', allDay: true } });
    await flush();
    expect(host.textContent).toContain('(включительно)');
    fill('[aria-label="Дата окончания"]', '2026-10-19'); await nextTick();
    expect(button('Создать встречу').disabled).toBe(true);
    fill('[aria-label="Дата окончания"]', '2026-10-21'); await nextTick();
    button('Создать встречу').click(); await flush();
    expect(createMeeting).toHaveBeenCalledWith(expect.objectContaining({
      startAt: '2026-10-19T15:00:00.000Z', endAt: '2026-10-21T15:00:00.000Z', allDay: true,
    }));
    expect(createMeeting.mock.calls[0]![0]).not.toHaveProperty('repeat');
  });

  it('при редактировании показывает последний занятый день, не добавляет сутки и не предлагает создать серию', async () => {
    const meeting: CalendarEvent = {
      id: 'meeting:20', source: 'meeting', title: 'Выезд', allDay: true,
      startAt: '2026-10-19T15:00:00Z', endAt: '2026-10-21T15:00:00Z',
      location: null, color: null, recordId: null, calendarAccountId: null,
    };
    mount({ meeting }); await flush();
    expect(host.querySelector('#md-repeat')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Дата окончания"]')!.value).toBe('2026-10-21');
    button('Сохранить').click(); await flush();
    expect(updateMeeting).toHaveBeenCalledWith(20, expect.objectContaining({ endAt: '2026-10-21T15:00:00.000Z' }));
  });

  it('«Весь день» с концом в тот же день создаётся без окончания (GitLab #130)', async () => {
    mount({ prefill: { ...draft, title: 'Весь день', startAt: '2026-10-20T01:00:00Z', endAt: '2026-10-20T02:00:00Z' } }); await flush();
    host.querySelector<HTMLElement>('[role="checkbox"]')!.click(); await nextTick();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Дата окончания"]')!.value).toBe('2026-10-20');
    expect(host.textContent).not.toContain('Окончание должно быть позже начала');
    expect(button('Создать встречу').disabled).toBe(false);
    button('Создать встречу').click(); await flush();
    expect(createMeeting).toHaveBeenCalledWith(expect.objectContaining({ allDay: true, endAt: null }));
  });

  it('редактирование встречи без окончания оставляет его пустым и сохраняет null', async () => {
    const meeting: CalendarEvent = {
      id: 'meeting:42', source: 'meeting', title: 'Встреча без окончания', startAt: '2026-10-07T07:00:00Z', endAt: null,
      allDay: false, location: null, color: null, recordId: null, calendarAccountId: null,
    };
    mount({ meeting }); await flush();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Дата окончания"]')!.value).toBe('');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Время окончания"]')!.value).toBe('');
    expect(button('Сохранить').disabled).toBe(false);
    button('Сохранить').click(); await flush();
    expect(updateMeeting).toHaveBeenCalledWith(42, expect.objectContaining({ startAt: '2026-10-07T07:00:00.000Z', endAt: null }));
  });
});
