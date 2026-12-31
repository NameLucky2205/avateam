// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
const { aiChat, aiChatHistory, aiAct } = vi.hoisted(() => ({ aiChat: vi.fn(), aiChatHistory: vi.fn(), aiAct: vi.fn() }));
vi.mock('../api', () => ({ api: { aiChat, aiChatHistory, aiAct } }));
import AiConversation from './AiConversation.vue';
let cleanup: (() => void) | undefined;
const flush = async () => { await new Promise(resolve=>setTimeout(resolve,0)); await nextTick(); };
beforeEach(() => { aiChat.mockReset(); aiChatHistory.mockReset(); aiAct.mockReset(); sessionStorage.clear(); });
afterEach(() => { cleanup?.(); cleanup=undefined; });
function mount(chatId=ref<number|null>(null)) {
  const root=document.createElement('div');document.body.append(root);
  const app=createApp({setup:()=>()=>h(AiConversation,{chatId:chatId.value,'onUpdate:chatId':id=>{chatId.value=id;}})});
  app.mount(root);cleanup=()=>{app.unmount();root.remove();};return root;
}
async function submit(root: HTMLElement, text: string) {
  const input=root.querySelector('textarea')!;input.value=text;input.dispatchEvent(new Event('input',{bubbles:true}));
  await nextTick();root.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await flush();
}
it('keeps a quick follow-up visible when the new conversation receives its ID',async()=>{
  aiChat.mockResolvedValueOnce({chatId:42,text:'Первый ответ'}).mockResolvedValueOnce({chatId:42,text:'Второй ответ'});
  const root=mount();await flush();
  await submit(root,'Первый вопрос');
  expect(aiChatHistory).not.toHaveBeenCalled();
  await submit(root,'Второй вопрос');
  expect(aiChat.mock.calls[1]).toEqual(['Второй вопрос',{chatId:42}]);
  expect(root.textContent).toContain('Первый ответ');
  expect(root.textContent).toContain('Второй вопрос');
  expect(root.textContent).toContain('Второй ответ');
});
it('waits for a selected conversation to load before allowing a new question',async()=>{
  let finish!: (v: unknown)=>void;
  aiChatHistory.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
  const root=mount(ref<number|null>(42));await nextTick();
  expect(root.querySelector('textarea')!.disabled).toBe(true);
  await submit(root,'Слишком рано');
  expect(aiChat).not.toHaveBeenCalled();
  finish({messages:[]});await flush();
  expect(root.querySelector('textarea')!.disabled).toBe(false);
});

it('не переносит черновик в соседний разговор, даже когда его история запаздывает', async () => {
  const id = ref<number | null>(10);
  aiChatHistory.mockResolvedValue({ messages: [] });
  const root = mount(id); await flush();
  const field = root.querySelector('textarea')!;
  field.value = 'Вопрос по договору А';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  let finish!: (value: unknown) => void;
  aiChatHistory.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  id.value = 20; await flush();
  expect(field.value).toBe('');
  id.value = 10; await flush();
  finish({ messages: [{ role: 'user', content: 'История Б' }] }); await flush();
  expect(field.value).toBe('Вопрос по договору А');
  expect(root.textContent).not.toContain('История Б');
  id.value = null; await flush();
  expect(field.value).toBe('');
  expect(aiChat).not.toHaveBeenCalled();
});

it('рендерит кликабельные чипы источников БЗ и вызывает open-wiki с id и space (#308)', async () => {
  const openedWiki: Array<[number, 'wiki' | 'helpdesk']> = [];
  aiChat.mockResolvedValueOnce({
    chatId: 55,
    text: 'По статье «Регламент» заявление подаётся заранее.',
    references: [
      { id: 42, title: 'Регламент отпусков', objectTypeKey: 'wiki', statusName: 'Компания', kind: 'wiki', space: 'wiki' },
      { id: 88, title: 'Настройка ЭЦП', objectTypeKey: 'wiki', statusName: 'Поддержка', kind: 'wiki', space: 'helpdesk' },
    ],
  });
  const root = document.createElement('div');
  document.body.append(root);
  const chatId = ref<number | null>(null);
  const app = createApp({
    setup: () => () => h(AiConversation, {
      chatId: chatId.value,
      'onUpdate:chatId': (id: number) => { chatId.value = id; },
      'onOpen-wiki': (id: number, space: 'wiki' | 'helpdesk') => { openedWiki.push([id, space]); },
    }),
  });
  app.mount(root);
  cleanup = () => { app.unmount(); root.remove(); };
  await flush();

  await submit(root, 'Какой регламент?');
  const wikiChip = root.querySelector<HTMLButtonElement>('[data-test="ai-wiki-ref-42"]')!;
  const helpdeskChip = root.querySelector<HTMLButtonElement>('[data-test="ai-wiki-ref-88"]')!;
  expect(wikiChip.textContent).toContain('Регламент отпусков');
  expect(wikiChip.textContent).toContain('Компания');
  expect(helpdeskChip.textContent).toContain('Поддержка');

  wikiChip.click();
  helpdeskChip.click();
  expect(openedWiki).toEqual([[42, 'wiki'], [88, 'helpdesk']]);
});

it('показывает бейдж защиты ПДн при piiRedactedCount > 0 и скрывает его при отсутствии ПДн', async () => {
  aiChat
    .mockResolvedValueOnce({ chatId: 71, text: 'Клиент найден: ivan@corp.ru', piiRedactedCount: 3 })
    .mockResolvedValueOnce({ chatId: 71, text: 'Обычный ответ без персональных данных' })
    .mockResolvedValueOnce({ chatId: 71, text: 'Ответ с нулевым счётчиком', piiRedactedCount: 0 });

  const root = mount();
  await flush();

  await submit(root, 'Покажи контакты клиента');
  const badgesAfterFirst = root.querySelectorAll('[data-test="ai-pii-badge"]');
  expect(badgesAfterFirst).toHaveLength(1);
  expect(badgesAfterFirst[0]?.textContent).toContain('Защищено ПДн: 3');
  expect(badgesAfterFirst[0]?.getAttribute('title')).toContain('замаскированы');

  await submit(root, 'Сколько открытых задач?');
  await submit(root, 'Какой сегодня день?');
  // Новые ответы без ПДн (undefined и 0) дополнительных бейджей не добавляют
  expect(root.querySelectorAll('[data-test="ai-pii-badge"]')).toHaveLength(1);
});

it('переключение чата во время runAction не портит состояние нового чата', async () => {
  let resolveAct!: () => void;
  aiAct.mockReturnValueOnce(new Promise<void>((resolve) => { resolveAct = resolve; }));
  aiChatHistory
    .mockResolvedValueOnce({
      messages: [
        { role: 'user', content: 'Чат 1' },
        { role: 'assistant', content: 'Создать задачу?', actions: [{ tool: 'create_task', args: {}, title: 'Создать задачу' }] },
      ],
    })
    .mockResolvedValueOnce({
      messages: [
        { role: 'user', content: 'Чат 2' },
        { role: 'assistant', content: 'Другое действие', actions: [{ tool: 'other', args: {}, title: 'Другое' }] },
      ],
    });

  const chatId = ref<number | null>(1);
  const root = mount(chatId);
  await flush();

  const btn = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Сделать'))!;
  btn.click();
  await nextTick();

  // Переключаемся на чат 2 пока действие чата 1 ещё выполняется
  chatId.value = 2;
  await flush();
  resolveAct();
  await flush();

  // В чате 2 действие НЕ должно пометиться как «сделано»
  expect(root.textContent).toContain('Другое действие');
  expect(root.textContent).not.toContain('сделано');
});

it('показывает баннер с кнопкой «Повторить» при сбое загрузки истории (не 404) и очищает при 404', async () => {
  aiChatHistory.mockRejectedValueOnce(new Error('Сервер недоступен'));
  const chatId = ref<number | null>(99);
  const root = mount(chatId);
  await flush();

  const banner = root.querySelector('[data-test="ai-history-error"]');
  expect(banner).not.toBeNull();
  expect(banner?.textContent).toContain('Сервер недоступен');

  aiChatHistory.mockResolvedValueOnce({ messages: [{ role: 'user', content: 'Восстановлено' }] });
  const retryBtn = [...banner!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Повторить'))!;
  retryBtn.click();
  await flush();
  expect(root.querySelector('[data-test="ai-history-error"]')).toBeNull();
  expect(root.textContent).toContain('Восстановлено');

  // 404 — удалённый разговор, сбрасывается тихо без баннера ошибки
  aiChatHistory.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));
  chatId.value = 100;
  await flush();
  expect(root.querySelector('[data-test="ai-history-error"]')).toBeNull();
});

it('санитизирует HTML ответа через DOMPurify и сохраняет клик по ссылке на запись', async () => {
  const openedRecords: number[] = [];
  aiChat.mockResolvedValueOnce({
    chatId: 80,
    text: 'Смотри задачу #60225 и <img src=x onerror=alert(1)>',
    references: [{ id: 60225, title: 'Задача', objectTypeKey: 'task' }],
  });
  const root = document.createElement('div');
  document.body.append(root);
  const chatId = ref<number | null>(null);
  const app = createApp({
    setup: () => () => h(AiConversation, {
      chatId: chatId.value,
      'onUpdate:chatId': (id: number) => { chatId.value = id; },
      'onOpen-record': (id: number) => { openedRecords.push(id); },
    }),
  });
  app.mount(root);
  cleanup = () => { app.unmount(); root.remove(); };
  await flush();

  await submit(root, 'Покажи задачу');
  const answerEl = root.querySelector('.ai-answer')!;
  expect(answerEl.querySelector('img')).toBeNull();
  expect(answerEl.innerHTML).not.toMatch(/<img/i);
  const link = answerEl.querySelector<HTMLAnchorElement>('.ai-record-link[data-record-id="60225"]')!;
  expect(link).not.toBeNull();
  link.click();
  expect(openedRecords).toEqual([60225]);
});

it('передаёт chatId/messageId/actionIndex в aiAct и сохраняет статус «сделано» после перезагрузки истории (AI-01)', async () => {
  aiChat.mockResolvedValueOnce({
    chatId: 91,
    messageId: 501,
    text: 'Подтвердите:',
    actions: [
      { tool: 'add_comment', title: 'Добавить комментарий', args: { recordId: 1, text: 'Ок' }, version: 1, proposalId: 77, preview: { before: null, after: { text: 'Ок' } } },
      { tool: 'add_comment', title: 'Второе действие', args: { recordId: 2, text: 'Да' }, version: 1 },
    ],
  });
  aiAct.mockResolvedValueOnce({ ok: true, result: null });

  const chatId = ref<number | null>(null);
  const root = mount(chatId);
  await flush();

  await submit(root, 'Оставь комментарий');
  const firstDoBtn = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Сделать'))!;
  firstDoBtn.click();
  await flush();

  expect(aiAct).toHaveBeenCalledWith(77, 'confirm');
  expect(root.querySelector('[data-testid="ai-action-preview"]')?.textContent).toContain('Станет');

  // Симулируем переключение чата и возврат (загрузка истории с сервера с executed: true)
  aiChatHistory
    .mockResolvedValueOnce({ messages: [] })
    .mockResolvedValueOnce({
      messages: [
        { id: 500, role: 'user', content: 'Оставь комментарий' },
        {
          id: 501,
          role: 'assistant',
          content: 'Подтвердите:',
          actions: [
            { tool: 'add_comment', title: 'Добавить комментарий', args: { recordId: 1, text: 'Ок' }, executed: true },
            { tool: 'add_comment', title: 'Второе действие', args: { recordId: 2, text: 'Да' } },
          ],
        },
      ],
    });
  chatId.value = 92;
  await flush();
  chatId.value = 91;
  await flush();

  // Первое действие остаётся «сделано», второе — доступно для запуска
  expect(root.textContent).toContain('сделано');
  const remainingDoBtns = [...root.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent?.includes('Сделать'));
  expect(remainingDoBtns).toHaveLength(1);
});

it('сохраняет бейдж защиты ПДн (152-ФЗ) при повторной загрузке истории из сервера и через sessionStorage (AI-02)', async () => {
  aiChat.mockResolvedValueOnce({
    chatId: 95,
    messageId: 601,
    text: 'Клиент: a@b.ru',
    piiRedactedCount: 2,
  });
  const chatId = ref<number | null>(null);
  const root = mount(chatId);
  await flush();

  await submit(root, 'Дай почту');
  expect(root.querySelector('[data-test="ai-pii-badge"]')?.textContent).toContain('Защищено ПДн: 2');

  // Даже если история вернулась без piiRedactedCount, sessionStorage сохранит индикатор в рамках вкладки
  aiChatHistory
    .mockResolvedValueOnce({ messages: [] })
    .mockResolvedValueOnce({
      messages: [
        { id: 600, role: 'user', content: 'Дай почту' },
        { id: 601, role: 'assistant', content: 'Клиент: a@b.ru' },
      ],
    });
  chatId.value = 96;
  await flush();
  chatId.value = 95;
  await flush();
  expect(root.querySelector('[data-test="ai-pii-badge"]')?.textContent).toContain('Защищено ПДн: 2');
});

it('#527 ограничивает ширину контейнера и кнопок-подсказок на узком мобильном экране (320–375 px)', async () => {
  const root = mount();
  await flush();

  const suggestionsBox = root.querySelector<HTMLElement>('[data-test="ai-suggestions"]');
  expect(suggestionsBox).not.toBeNull();
  const boxClasses = suggestionsBox!.className.split(/\s+/);
  // Вместо CSS Grid без min-w-0 используем flex-col + min-w-0, чтобы кнопки не растягивались на ~460 px.
  expect(boxClasses).toContain('flex');
  expect(boxClasses).toContain('flex-col');
  expect(boxClasses).toContain('min-w-0');
  expect(boxClasses).not.toContain('grid');

  const buttons = [...suggestionsBox!.querySelectorAll<HTMLButtonElement>('button')];
  expect(buttons).toHaveLength(5);
  for (const btn of buttons) {
    const classes = btn.className.split(/\s+/);
    expect(classes).toContain('w-full');
    expect(classes).toContain('min-w-0');
    expect(classes).toContain('max-w-full');
    expect(classes).toContain('overflow-hidden');
    expect(btn.getAttribute('title')).toBeTruthy();
    const label = btn.querySelector('span');
    expect(label?.className).toContain('min-w-0');
    expect(label?.className).toContain('truncate');
  }
});
