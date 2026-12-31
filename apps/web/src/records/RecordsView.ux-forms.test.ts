// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { HttpError } from '../http';

const { api, toast, user } = vi.hoisted(() => ({
  api: {
    objectType: vi.fn(),
    searchRecords: vi.fn(),
    recordCounts: vi.fn(),
    teams: vi.fn(),
    users: vi.fn(),
    dadataConfigured: vi.fn(),
    createRecord: vi.fn(),
    directory: vi.fn(),
    calendar: { preferences: vi.fn() },
    findDuplicates: vi.fn(),
  },
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
  user: { value: { id: 7, role: 'admin', name: 'Анна' } },
}));

vi.mock('../api', () => ({ api }));
vi.mock('@/components/ui/sonner', () => ({ toast }));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  const current = ref(user.value);
  return { currentUser: { get value() { return current.value; }, set value(v) { current.value = v; } } };
});

import RecordsView from '../RecordsView.vue';

const contractMeta = {
  key: 'contract',
  name: 'Договоры',
  fields: [
    { id: 1, key: 'inn', name: 'ИНН', type: 'string', position: 0, options: {} },
    { id: 2, key: 'valid_until', name: 'Действует до', type: 'date', position: 1, options: {} },
    { id: 3, key: 'signed_at', name: 'Подписан', type: 'datetime', position: 2, options: {} },
  ],
  statuses: [{ id: 1, key: 'active', name: 'Действующий', color: '#22c55e', active: true, position: 0 }],
};

const sampleRow = {
  id: 501,
  objectTypeKey: 'contract',
  title: 'Договор поставки',
  statusKey: 'active',
  statusName: 'Действующий',
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
  assignees: [],
  counterpartyName: 'ООО Ромашка',
  counterpartyId: 12,
  dueAt: null,
  data: {
    inn: '1435000001',
    valid_until: '2026-12-31T12:00:00.000Z',
    signed_at: '2026-10-20T14:35:00',
  },
};

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async () => {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
};

function mount(objectTypeKey = 'contract'): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(RecordsView, { objectTypeKey, teamId: null }) });
  app.mount(host);
}

const findButton = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === text);

async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
}

beforeEach(() => {
  localStorage.clear();
  api.objectType.mockResolvedValue(contractMeta);
  api.searchRecords.mockResolvedValue({ data: [sampleRow], meta: { total: 1, page: 1, limit: 200 } });
  api.recordCounts.mockResolvedValue({ total: 1, counts: { open: 1, all: 1, archive: 0 } });
  api.teams.mockResolvedValue([]);
  api.users.mockResolvedValue([]);
  api.dadataConfigured.mockResolvedValue({ configured: false });
  api.createRecord.mockResolvedValue({ id: 502 });
  api.directory.mockResolvedValue({ id: 1, name: 'Справочник', values: [] });
  api.calendar.preferences.mockResolvedValue({ timeZone: 'Asia/Yakutsk', personalTimeZone: 'Asia/Yakutsk', organizationTimeZone: 'Europe/Moscow' });
  api.findDuplicates.mockResolvedValue([]);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

it('фильтры и группировка в списке сделок имеют доступные имена (#371)', async () => {
  api.objectType.mockResolvedValue({ ...contractMeta, key: 'deal', name: 'Сделки' });
  mount('deal');
  await flush();
  const names = [...host!.querySelectorAll('button[role="combobox"]')].map(el => el.getAttribute('aria-label'));
  expect(names).toEqual(expect.arrayContaining(['Фильтр по статусу', 'Фильтр по приоритету', 'Группировка']));
});

describe('#366 встреча из списка', () => {
  async function openMeeting() {
    api.objectType.mockResolvedValue({
      key: 'meeting', name: 'Встреча', statuses: [],
      fields: [
        { id: 1, key: 'location', name: 'Место или ссылка', type: 'string', position: 0, options: {} },
        { id: 2, key: 'all_day', name: 'Весь день', type: 'checkbox', position: 1, options: {} },
      ],
    });
    api.teams.mockResolvedValue([{ id: 12, name: 'Команда' }]);
    api.searchRecords.mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 200 } });
    mount('meeting');
    await flush();
    findButton('Создать')!.click();
    await flush();
    const form = document.querySelector<HTMLFormElement>('form')!;
    const input = (key: string) => form.querySelector<HTMLInputElement>(`[data-create-field="${key}"]`)!;
    await setInputValue(input('title'), 'Встреча с клиентом');
    return {
      form, input, date: input('startAt'), allDay: input('data.all_day'),
      submit: () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    };
  }

  it('требует дату и время и фокусирует пропущенное поле без отправки', async () => {
    const { form, date, allDay, input, submit } = await openMeeting();
    submit();
    await flush();
    expect(document.activeElement).toBe(date);
    expect(form.querySelector('#create-err-startAt')?.textContent).toContain('Укажите дату начала');
    allDay.click();
    await flush();
    submit();
    await flush();
    expect(date.getAttribute('aria-invalid')).toBe('true');
    await setInputValue(date, '2026-12-15');
    expect(date.getAttribute('aria-invalid')).toBeNull();
    allDay.click();
    await flush();
    submit();
    await flush();
    expect(document.activeElement).toBe(input('meetingTime'));
    expect(form.querySelector('#create-err-meetingTime')?.textContent).toContain('Укажите время начала');
    expect(api.createRecord).not.toHaveBeenCalled();
  });

  it.each([false, true])('сохраняет встречу один раз в личном поясе, весь день = %s', async (allDayMode) => {
    const { form, input, date, allDay, submit } = await openMeeting();
    expect(form.textContent).toContain('Asia/Yakutsk');
    await setInputValue(date, '2026-12-15');
    await setInputValue(input('meetingTime'), '01:30');
    await setInputValue(input('data.location'), 'Переговорная');
    allDay.click();
    await flush();
    expect(input('meetingTime')).toBeNull();
    expect(date.value).toBe('2026-12-15');
    if (!allDayMode) {
      allDay.click();
      await flush();
      expect(input('meetingTime').value).toBe('01:30');
    }
    submit(); submit();
    await flush();
    expect(api.createRecord).toHaveBeenCalledTimes(1);
    expect(api.createRecord).toHaveBeenCalledWith(expect.objectContaining({
      objectTypeKey: 'meeting', teamId: 12, title: 'Встреча с клиентом',
      data: { all_day: allDayMode, location: 'Переговорная' },
      startAt: allDayMode ? '2026-12-14T15:00:00.000Z' : '2026-12-14T16:30:00.000Z',
    }), { idempotencyKey: expect.any(String) });
    expect(document.querySelector('form')).toBeNull();
    findButton('Создать')!.click();
    await flush();
    expect(document.querySelector<HTMLInputElement>('#create-field-meeting-date')?.value).toBe('');
    expect(document.querySelector<HTMLInputElement>('#create-field-meeting-time')?.value).toBe('');
  });

  it('не заменяет пропущенное при переводе часов время соседним', async () => {
    api.calendar.preferences.mockResolvedValue({ timeZone: 'Europe/Berlin' });
    const { form, input, date, submit } = await openMeeting();
    await setInputValue(date, '2026-03-29');
    await setInputValue(input('meetingTime'), '02:30');
    submit();
    await flush();
    expect(api.createRecord).not.toHaveBeenCalled();
    expect(form.querySelector('#create-err-meetingTime')?.textContent).toContain('такого времени нет');
    await setInputValue(input('meetingTime'), '03:30');
    submit();
    await flush();
    expect(api.createRecord.mock.calls[0]?.[0].startAt).toBe('2026-03-29T01:30:00.000Z');
    // У пользователя может быть право на встречу без права менять поле «Весь день».
    expect(api.createRecord.mock.calls[0]?.[0].data).not.toHaveProperty('all_day');
  });

  it('после ошибки загрузки пояса позволяет повторить без потери данных', async () => {
    api.calendar.preferences.mockRejectedValueOnce(new Error('offline'));
    const { form, date, allDay, submit } = await openMeeting();
    await setInputValue(date, '2026-12-15');
    allDay.click();
    await flush();
    submit();
    await flush();
    expect(api.createRecord).not.toHaveBeenCalled();
    expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    findButton('Повторить')!.click();
    await flush();
    submit();
    await flush();
    expect(api.createRecord.mock.calls[0]?.[0].startAt).toBe('2026-12-14T15:00:00.000Z');
  });
});

describe('RecordsView UX forms, errors and date cells (#209, #211, #213, #214, #219)', () => {
  it('дубль по ИНН можно открыть из подсказки вместо создания второй карточки', async () => {
    api.objectType.mockResolvedValue({ ...contractMeta, key: 'counterparty', name: 'Контрагенты' });
    api.searchRecords.mockResolvedValue({ data: [
      { ...sampleRow, title: 'Готовая карточка', objectTypeKey: 'counterparty', data: { inn: '7707083893' } },
    ], meta: { total: 1, page: 1, limit: 200 } });
    mount('counterparty');
    await flush();
    findButton('Создать')!.click(); await flush();
    const form = document.querySelector<HTMLFormElement>('form')!;
    await setInputValue(form.querySelector<HTMLInputElement>('[data-create-field="title"]')!, 'Другое название');
    await setInputValue(form.querySelector<HTMLInputElement>('[data-create-field="data.inn"]')!, '7707 083 893');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(api.searchRecords).toHaveBeenLastCalledWith(expect.objectContaining({
      filter: { logic: 'OR', items: expect.arrayContaining([{ field: 'data.inn', op: 'eq', value: '7707083893' }]) },
    }));
    expect(form.textContent).toContain('Готовая карточка');
    expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    findButton('Открыть')!.click(); await flush();
    expect(document.querySelector('form')).toBeNull();
    expect(window.location.hash).toContain('rec=501');
    expect(api.createRecord).not.toHaveBeenCalled();
  });

  it('#214: форматирует пользовательские поля date и datetime в таблице без сырого ISO', async () => {
    mount();
    await flush();

    const row = host!.querySelector('tr[data-kind="row"]');
    expect(row).toBeTruthy();
    const text = row!.textContent ?? '';
    expect(text).toContain('31.12.2026');
    expect(text).toContain('20.10.2026, 14:35');
    expect(text).not.toContain('2026-12-31T12:00:00.000Z');
    expect(text).not.toContain('2026-10-20T14:35:00');
  });

  it('#211: показывает человекочитаемую ошибку загрузки с detail в title и кнопкой «Повторить»', async () => {
    api.objectType.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    mount();
    await flush();

    const alertEl = host!.querySelector<HTMLElement>('[role="alert"]');
    expect(alertEl).toBeTruthy();
    expect(alertEl!.textContent).toContain('Нет связи с сервером. Проверьте подключение к интернету.');
    expect(alertEl!.getAttribute('title')).toBe('Failed to fetch');

    const retryBtn = findButton('Повторить');
    expect(retryBtn).toBeTruthy();
    retryBtn!.click();
    await flush();

    expect(host!.querySelector('[role="alert"]')).toBeNull();
    expect(host!.textContent).toContain('Договор поставки');
  });

  it('#213: подсвечивает и фокусирует невалидное название и поле из серверного 400 details, снимая ошибку при правке', async () => {
    mount();
    await flush();

    findButton('Создать')!.click();
    await flush();

    const form = document.querySelector<HTMLFormElement>('form')!;
    expect(form).toBeTruthy();

    // Пустое название -> inline ошибка, aria-invalid и фокус, без запроса на сервер
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    const titleInput = form.querySelector<HTMLInputElement>('[data-create-field="title"]')!;
    expect(titleInput.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(titleInput);
    expect(form.querySelector('#create-err-title')?.textContent?.trim()).toBe('Укажите название');
    expect(api.createRecord).not.toHaveBeenCalled();

    // Правка поля снимает ошибку
    await setInputValue(titleInput, 'Новый договор');
    expect(titleInput.getAttribute('aria-invalid')).toBeNull();
    expect(form.querySelector('#create-err-title')).toBeNull();

    // Серверный 400 с Zod details по data.inn -> inline ошибка у ИНН и фокус
    api.createRecord.mockRejectedValueOnce(
      new HttpError('Ошибка проверки данных', {
        status: 400,
        details: [{ path: ['data', 'inn'], message: 'ИНН должен содержать 10 или 12 цифр' }],
      }),
    );
    const innInput = form.querySelector<HTMLInputElement>('[data-create-field="data.inn"]')!;
    await setInputValue(innInput, '123');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(innInput.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(innInput);
    expect(form.querySelector('#create-err-inn')?.textContent?.trim()).toBe('ИНН должен содержать 10 или 12 цифр');
    expect(toast.error).not.toHaveBeenCalled();

    await setInputValue(innInput, '1435000001');
    expect(innInput.getAttribute('aria-invalid')).toBeNull();
    expect(form.querySelector('#create-err-inn')).toBeNull();
  });

  it('#219: submit формы (Enter в поле) отправляет создание и закрывает диалог', async () => {
    mount();
    await flush();

    findButton('Создать')!.click();
    await flush();

    const form = document.querySelector<HTMLFormElement>('form')!;
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.textContent?.trim()).toBe('Создать');

    const titleInput = form.querySelector<HTMLInputElement>('[data-create-field="title"]')!;
    await setInputValue(titleInput, 'Договор на 2027');

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(api.createRecord).toHaveBeenCalledTimes(1);
    expect(api.createRecord.mock.calls[0]?.[0]).toMatchObject({ title: 'Договор на 2027', objectTypeKey: 'contract' });
    expect(api.createRecord.mock.calls[0]?.[0]).not.toHaveProperty('startAt');
    expect(api.calendar.preferences).not.toHaveBeenCalled();
    expect(document.querySelector('form')).toBeNull();
  });

  it('#209: чистый диалог закрывается сразу, а изменённый просит подтверждение', async () => {
    mount();
    await flush();

    // Чистая форма -> закрывается сразу по «Отмена»
    findButton('Создать')!.click();
    await flush();
    expect(document.querySelector('form')).toBeTruthy();
    findButton('Отмена')!.click();
    await flush();
    expect(document.querySelector('form')).toBeNull();

    // Изменённая форма -> перехват и встроенная плашка подтверждения
    findButton('Создать')!.click();
    await flush();
    const titleInput = document.querySelector<HTMLInputElement>('[data-create-field="title"]')!;
    await setInputValue(titleInput, 'Черновик договора');

    findButton('Отмена')!.click();
    await flush();

    const confirmBar = document.querySelector<HTMLElement>('[data-test="create-close-confirm"]');
    expect(confirmBar).toBeTruthy();
    expect(confirmBar!.textContent).toContain('Есть несохранённые данные — закрыть без сохранения?');

    // «Остаться» сохраняет форму и данные
    findButton('Остаться')!.click();
    await flush();
    expect(document.querySelector('[data-test="create-close-confirm"]')).toBeNull();
    expect(document.querySelector<HTMLInputElement>('[data-create-field="title"]')!.value).toBe('Черновик договора');

    // Escape на изменённой форме тоже перехватывается, не теряя данные
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
    expect(document.querySelector('[data-test="create-close-confirm"]')).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('[data-create-field="title"]')!.value).toBe('Черновик договора');

    // «Закрыть без сохранения» закрывает диалог
    findButton('Закрыть без сохранения')!.click();
    await flush();
    expect(document.querySelector('form')).toBeNull();
  });

  it('C4-02: пустой результат серверного поиска показывает «Ничего не найдено» и «Сбросить фильтры», а не «Записей пока нет»', async () => {
    vi.useFakeTimers();
    try {
      api.searchRecords
        .mockResolvedValueOnce({ data: [sampleRow], meta: { total: 1, page: 1, limit: 200 } })
        .mockResolvedValueOnce({ data: [], meta: { total: 0, page: 1, limit: 200 } })
        .mockResolvedValueOnce({ data: [sampleRow], meta: { total: 1, page: 1, limit: 200 } });
      mount();
      await flush();

      const searchInput = host!.querySelector<HTMLInputElement>('input[placeholder*="Поиск"]')!;
      searchInput.value = 'несуществующий_запрос_xyz';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(300);
      await flush();

      const empty = host!.querySelector('[data-test="empty-filtered"]');
      expect(empty).toBeTruthy();
      expect(empty!.textContent).toContain('Ничего не найдено');
      expect(host!.textContent).not.toContain('Записей пока нет');

      const resetBtn = [...empty!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Сбросить фильтры')!;
      expect(resetBtn).toBeTruthy();
      resetBtn.click();
      await flush();

      expect(searchInput.value).toBe('');
      expect(host!.textContent).toContain('Договор поставки');
    } finally {
      vi.useRealTimers();
    }
  });

  it('C3A-1 & C2D-P3: форма создания сделки помечает «Следующее действие» как обязательное, валидирует inline и расширяет триггер группировки', async () => {
    api.objectType.mockResolvedValue({
      key: 'deal',
      name: 'Сделки',
      fields: [
        { id: 1, key: 'amount', name: 'Сумма', type: 'money', position: 0, options: {} },
        { id: 2, key: 'next_action', name: 'Следующее действие', type: 'string', position: 1, options: {} },
      ],
      statuses: [{ id: 1, key: 'new', name: 'Новая', color: '#3b82f6', active: true, position: 0 }],
    });
    mount('deal');
    await flush();

    // C2D-P3: триггер группировки не зажат в узкие w-40
    const groupTrigger = host!.querySelector<HTMLElement>('button[aria-label="Группировка"]')!;
    expect(groupTrigger.className).toContain('min-w-[11rem]');
    expect(groupTrigger.className).not.toContain('w-40');

    findButton('Создать')!.click();
    await flush();

    const form = document.querySelector<HTMLFormElement>('form')!;
    const nextActionLabel = form.querySelector('label[for="create-field-next_action"]')!;
    expect(nextActionLabel.textContent).toContain('Следующее действие');
    expect(nextActionLabel.textContent).toContain('*');

    const titleInput = form.querySelector<HTMLInputElement>('[data-create-field="title"]')!;
    const nextActionInput = form.querySelector<HTMLInputElement>('[data-create-field="data.next_action"]')!;
    expect(nextActionInput.getAttribute('aria-required')).toBe('true');

    await setInputValue(titleInput, 'Новая сделка');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    // Inline-валидация останавливает запрос до HTTP 400
    expect(api.createRecord).not.toHaveBeenCalled();
    expect(nextActionInput.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(nextActionInput);
    expect(form.querySelector('#create-err-next_action')?.textContent).toContain('Укажите следующее действие по сделке');

    // Заполняем и отправляем успешно
    await setInputValue(nextActionInput, 'Позвонить клиенту завтра');
    expect(nextActionInput.getAttribute('aria-invalid')).toBeNull();
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(api.createRecord).toHaveBeenCalledTimes(1);
    expect(api.createRecord.mock.calls[0]?.[0]).toMatchObject({
      objectTypeKey: 'deal',
      title: 'Новая сделка',
      data: { next_action: 'Позвонить клиенту завтра' },
    });
  });

  it('C5-01: клиентская валидация ИНН контрагента («12345» и неверная контрольная сумма) показывает inline-ошибку, фокусирует поле и делает 0 запросов POST', async () => {
    api.objectType.mockResolvedValue({
      key: 'counterparty',
      name: 'Контрагенты',
      fields: [
        { id: 1, key: 'inn', name: 'ИНН', type: 'string', position: 0, options: {} },
        { id: 2, key: 'phone', name: 'Телефон', type: 'phone', position: 1, options: {} },
      ],
      statuses: [],
    });
    api.searchRecords.mockResolvedValue({
      data: [{ ...sampleRow, objectTypeKey: 'counterparty', title: 'ООО Альфа', data: { inn: '7707083893', phone: '+7 495 100-20-30' } }],
      meta: { total: 1, page: 1, limit: 200 },
    });
    mount('counterparty');
    await flush();

    // Проверяем tabular-nums на колонке телефона контрагента (C7-07)
    const phoneCell = [...host!.querySelectorAll('tr[data-kind="row"] td')].find((td) => td.textContent?.includes('+7 495 100-20-30'));
    expect(phoneCell?.className).toContain('tabular-nums');

    findButton('Создать')!.click();
    await flush();

    const form = document.querySelector<HTMLFormElement>('form')!;
    const titleInput = form.querySelector<HTMLInputElement>('[data-create-field="title"]')!;
    const innInput = form.querySelector<HTMLInputElement>('[data-create-field="data.inn"]')!;
    await setInputValue(titleInput, 'ООО Тест');
    await setInputValue(innInput, '12345');

    const searchCallsBefore = api.searchRecords.mock.calls.length;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(api.createRecord).not.toHaveBeenCalled();
    expect(api.searchRecords).toHaveBeenCalledTimes(searchCallsBefore);
    expect(innInput.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(innInput);
    const errEl = form.querySelector('#create-err-inn');
    expect(errEl?.getAttribute('role')).toBe('alert');
    expect(errEl?.textContent).toContain('ИНН');

    // Неверная контрольная сумма 10-значного ИНН также блокируется клиентски
    await setInputValue(innInput, '7707083894');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(api.createRecord).not.toHaveBeenCalled();
    expect(form.querySelector('#create-err-inn')?.textContent).toContain('контрольной суммы');
    expect(document.activeElement).toBe(innInput);

    // Валидный ИНН (10 цифр) проходит и отправляет POST
    await setInputValue(innInput, '7707083893');
    api.searchRecords.mockResolvedValueOnce({ data: [], meta: { total: 0, page: 1, limit: 200 } });
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(api.createRecord).toHaveBeenCalledTimes(1);
    expect(api.createRecord.mock.calls[0]?.[0]).toMatchObject({
      objectTypeKey: 'counterparty',
      title: 'ООО Тест',
      data: { inn: '7707083893' },
    });
  });

  it('C7-03 & C7-07: счётчики пресетов без opacity-70, даты срока без переноса и суммы групп с tabular-nums', async () => {
    api.objectType.mockResolvedValue({
      key: 'deal',
      name: 'Сделки',
      fields: [{ id: 1, key: 'amount', name: 'Сумма', type: 'money', position: 0, options: {} }],
      statuses: [
        { id: 1, key: 'work', name: 'Обработка', color: '#3b82f6', active: true, position: 0 },
        { id: 2, key: 'new', name: 'Новая', color: '#22c55e', active: true, position: 1 },
      ],
    });
    api.searchRecords.mockResolvedValue({
      data: [
        { ...sampleRow, id: 1, objectTypeKey: 'deal', statusKey: 'work', statusName: 'Обработка', dueAt: '2026-12-02T00:00:00.000Z', data: { amount: 19144000 } },
        { ...sampleRow, id: 2, objectTypeKey: 'deal', statusKey: 'new', statusName: 'Новая', dueAt: '2027-02-01T00:00:00.000Z', data: { amount: 500000 } },
      ],
      meta: { total: 2, page: 1, limit: 200 },
    });
    api.recordCounts.mockResolvedValue({ total: 10, counts: { open: 2, all: 10, archive: 8 } });
    mount('deal');
    await flush();

    // Сегмент-счётчики без opacity-70
    const activeBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Активные2')!;
    const activeCount = activeBtn.querySelector('span')!;
    expect(activeCount.className).not.toContain('opacity-70');
    expect(activeCount.className).toContain('text-primary');
    const allBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Все10')!;
    const allCount = allBtn.querySelector('span')!;
    expect(allCount.className).not.toContain('opacity-70');
    expect(allCount.className).toContain('text-muted-foreground');

    // Сумма группы сделок с tabular-nums
    const groupHeader = host!.querySelector('tr[data-kind="header"]')!;
    const sumSpan = [...groupHeader.querySelectorAll('span')].find((s) => s.textContent?.includes('₽'))!;
    expect(sumSpan.className).toContain('tabular-nums');

    // Ячейка срока с whitespace-nowrap и tabular-nums (без truncate/max-w-0)
    const dueCell = [...host!.querySelectorAll('tr[data-kind="row"] td')].find((td) => td.textContent?.trim() === '02.12.2026')!;
    expect(dueCell.className).toContain('whitespace-nowrap');
    expect(dueCell.className).toContain('tabular-nums');
    expect(dueCell.className).not.toContain('truncate');
  });
});

describe('#672 & #696 RecordsView custom money/currency and non-text fields in create form', () => {
  it('#672: поле money и составное поле currency используют валюту CNY из options.currency в таблице, итогах и форме создания', async () => {
    api.objectType.mockResolvedValue({
      key: 'deal',
      name: 'Сделки',
      fields: [
        { id: 1, key: 'cny_money', name: 'Деньги CNY', type: 'money', position: 0, options: { currency: 'CNY' } },
        { id: 2, key: 'cny_sum', name: 'Сумма CNY', type: 'currency', position: 1, options: { currency: 'CNY' } },
      ],
      statuses: [
        { id: 1, key: 'work', name: 'Обработка', color: '#3b82f6', active: true, position: 0 },
        { id: 2, key: 'new', name: 'Новая', color: '#22c55e', active: true, position: 1 },
      ],
    });
    api.searchRecords.mockResolvedValue({
      data: [
        {
          ...sampleRow,
          id: 10,
          objectTypeKey: 'deal',
          statusKey: 'work',
          statusName: 'Обработка',
          data: { cny_money: 100, cny_sum: { amount: 250, code: 'CNY' } },
        },
        {
          ...sampleRow,
          id: 11,
          objectTypeKey: 'deal',
          statusKey: 'new',
          statusName: 'Новая',
          data: { cny_money: 50, cny_sum: { amount: 150, code: 'CNY' } },
        },
      ],
      meta: { total: 2, page: 1, limit: 200 },
    });
    mount('deal');
    await flush();

    // В таблице и сумме группы используется валюта поля (CNY -> ¥), а не RUB (₽)
    const rowsText = [...host!.querySelectorAll('tr[data-kind="row"]')].map((r) => r.textContent ?? '').join(' ');
    expect(rowsText).toContain('100\u00a0¥');
    expect(rowsText).toContain('50\u00a0¥');
    expect(rowsText).not.toContain('₽');
    const headersText = [...host!.querySelectorAll('tr[data-kind="header"]')].map((r) => r.textContent ?? '').join(' ');
    expect(headersText).toContain('100\u00a0¥');
    expect(headersText).not.toContain('₽');

    // Открываем форму создания: money показывает ¥, currency предзаполняет code = CNY
    findButton('Создать')!.click();
    await flush();

    const form = document.querySelector<HTMLFormElement>('form')!;
    expect(form.querySelector('[data-test="create-money-currency-cny_money"]')?.textContent?.trim()).toBe('¥');

    const codeInput = form.querySelector<HTMLInputElement>('[data-composite-sub="cny_sum.code"]')!;
    const amountInput = form.querySelector<HTMLInputElement>('[data-composite-sub="cny_sum.amount"]')!;
    expect(codeInput.value).toBe('CNY');

    await setInputValue(form.querySelector<HTMLInputElement>('[data-create-field="title"]')!, 'Сделка в юанях');
    await setInputValue(form.querySelector<HTMLInputElement>('[data-create-field="data.cny_money"]')!, '100');
    await setInputValue(amountInput, '100');

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(api.createRecord).toHaveBeenCalledTimes(1);
    expect(api.createRecord.mock.calls[0]?.[0]).toMatchObject({
      objectTypeKey: 'deal',
      title: 'Сделка в юанях',
      data: {
        cny_money: 100,
        cny_sum: { amount: 100, code: 'CNY' },
      },
    });
  });

  it('#696: нетекстовые поля (multilist, contact, employee, directory, address, period, location, file, calc) рендерят правильные контролы и отправляют типизированные значения', async () => {
    vi.useFakeTimers();
    try {
      api.objectType.mockResolvedValue({
        key: 'contract',
        name: 'Договоры',
        fields: [
          { id: 1, key: 'tags_set', name: 'Категории', type: 'multilist', position: 0, options: { values: ['Альфа', 'Бета', 'Гамма'], required: true } },
          { id: 2, key: 'client_ref', name: 'Контакт клиента', type: 'contact', position: 1, options: { required: true } },
          { id: 3, key: 'manager', name: 'Менеджер', type: 'employee', position: 2, options: {} },
          { id: 4, key: 'dir_ref', name: 'Справочник', type: 'directory', position: 3, options: {} },
          { id: 5, key: 'addr', name: 'Адрес доставки', type: 'address', position: 4, options: {} },
          { id: 6, key: 'window', name: 'Срок действия', type: 'period', position: 5, options: {} },
          { id: 7, key: 'place', name: 'Локация', type: 'location', position: 6, options: {} },
          { id: 8, key: 'docs', name: 'Вложения', type: 'file', position: 7, options: {} },
          { id: 9, key: 'total_calc', name: 'Расчёт', type: 'calc', position: 8, options: { formula: '1 + 1' } },
        ],
        statuses: [{ id: 1, key: 'active', name: 'Действующий', color: '#22c55e', active: true, position: 0 }],
      });
      api.users.mockResolvedValue([{ id: 42, name: 'Мария', surname: 'Иванова', login: 'm.ivanova', role: 'member', status: 'active' }]);
      mount('contract');
      await flush();

      findButton('Создать')!.click();
      await flush();

      const form = document.querySelector<HTMLFormElement>('form')!;
      // calc-поле не показывается в форме создания
      expect(form.querySelector('[data-create-field="data.total_calc"]')).toBeNull();
      // file не рендерит текстовый input
      expect(form.querySelector('input[data-create-field="data.docs"]')).toBeNull();
      expect(form.textContent).toContain('Файлы можно прикрепить в карточке после создания');
      // multilist рендерит чекбоксы вместо текстового input
      expect(form.querySelector('input[type="text"][data-create-field="data.tags_set"]')).toBeNull();
      const multilistGroup = form.querySelector<HTMLElement>('[data-create-field="data.tags_set"]')!;
      const checkboxes = [...multilistGroup.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
      expect(checkboxes).toHaveLength(3);

      // Отправка без заполнения обязательных multilist и contact останавливается inline без POST
      await setInputValue(form.querySelector<HTMLInputElement>('[data-create-field="title"]')!, 'Договор #696');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
      expect(api.createRecord).not.toHaveBeenCalled();
      expect(form.querySelector('#create-err-tags_set')?.textContent).toContain('Поле «Категории» обязательно');
      expect(form.querySelector('#create-err-client_ref')?.textContent).toContain('Поле «Контакт клиента» обязательно');

      // Выбираем два значения в multilist
      checkboxes[0]!.click();
      checkboxes[2]!.click();
      await flush();

      // Выбираем контакт через RecordRefPicker
      api.searchRecords.mockResolvedValueOnce({
        data: [{ ...sampleRow, id: 777, title: 'Иван Петров', objectTypeKey: 'contact' }],
        meta: { total: 1, page: 1, limit: 8 },
      });
      const contactBox = form.querySelector<HTMLElement>('[data-create-field="data.client_ref"]')!;
      [...contactBox.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'указать')!.click();
      await flush();
      const refSearch = contactBox.querySelector<HTMLInputElement>('input[aria-label="Найти запись"]')!;
      await setInputValue(refSearch, 'Иван');
      await vi.advanceTimersByTimeAsync(350);
      await flush();
      [...contactBox.querySelectorAll('button')].find((b) => b.textContent?.includes('#777'))!.click();
      await flush();

      // Вводим числовой ID в поле directory (без directoryId)
      await setInputValue(form.querySelector<HTMLInputElement>('[data-create-field="data.dir_ref"]')!, '15');

      // Заполняем составное поле address (с пробелами внутри строки)
      await setInputValue(form.querySelector<HTMLInputElement>('[data-composite-sub="addr.city"]')!, 'Москва');
      await setInputValue(form.querySelector<HTMLInputElement>('[data-composite-sub="addr.street"]')!, 'ул. Тверская, 1');

      // Заполняем period и location
      await setInputValue(form.querySelector<HTMLInputElement>('[data-period-part="window.from"]')!, '2026-05-01');
      await setInputValue(form.querySelector<HTMLInputElement>('[data-period-part="window.to"]')!, '2026-05-31');
      await setInputValue(form.querySelector<HTMLInputElement>('[data-create-field="data.place"]')!, 'Офис 12');

      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();

      expect(api.createRecord).toHaveBeenCalledTimes(1);
      expect(api.createRecord.mock.calls[0]?.[0]).toMatchObject({
        objectTypeKey: 'contract',
        title: 'Договор #696',
        data: {
          tags_set: ['Альфа', 'Гамма'],
          client_ref: 777,
          dir_ref: 15,
          addr: { city: 'Москва', street: 'ул. Тверская, 1' },
          window: { from: '2026-05-01', to: '2026-05-31' },
          place: { address: 'Офис 12' },
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
