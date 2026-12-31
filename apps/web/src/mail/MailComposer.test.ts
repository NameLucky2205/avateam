// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { MailMessageDetail, MailSendInput, MailSettings } from '../api';

/**
 * Цепочка «черновик → исходящие» (жучки №114, №194, №195, №196): текст письма
 * терялся, когда окно закрывалось, отправка с окном отмены гасла при переходе
 * по папке, а после отправки в «Черновиках» оставалась пустая копия.
 */
const { mail, toast, store } = vi.hoisted(() => ({
  mail: {
    saveDraft: vi.fn(),
    send: vi.fn(),
    settings: vi.fn(),
    suggestContacts: vi.fn(),
    uploadDraftAttachment: vi.fn(),
    removeDraftAttachment: vi.fn(),
  },
  toast: Object.assign(vi.fn(() => 'toast-1'), {
    success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn(),
  }),
  store: {
    loadFolders: vi.fn(),
    loadThreads: vi.fn(),
    openDraftById: vi.fn(),
    watchOutbox: vi.fn(),
  },
}));
// Ящики и выбранный слева ящик — читаются окном один раз при открытии.
const boxes = vi.hoisted(() => ({ accounts: { value: [] as unknown[] }, active: { value: null as number | null } }));
const { templateRequest } = vi.hoisted(() => ({ templateRequest: vi.fn() }));

vi.mock('../api', () => ({ api: { mail } }));
vi.mock('../http', () => ({ req: templateRequest }));
vi.mock('@/components/ui/sonner', () => ({ toast }));
vi.mock('./use-mail', () => ({
  useMail: () => ({
    ...store,
    mailAccounts: boxes.accounts,
    activeAccountId: boxes.active,
    activeFolder: { value: 'inbox' },
  }),
}));

// Первый тест файла грузит окно письма с нуля (vi.resetModules); в общем
// прогоне под нагрузкой это дольше стандартных 5 с — падение по таймауту, а не
// по существу.
vi.setConfig({ testTimeout: 20_000 });

let app: App | null = null;
let host: HTMLDivElement;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
    await nextTick();
  }
};

function button(text: string): HTMLButtonElement {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text))!;
}

function typeBody(text: string): void {
  const editor = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  editor.innerHTML = `<p>${text}</p>`;
  editor.dispatchEvent(new Event('input'));
}

function typeInto(placeholder: string, value: string): void {
  const input = host.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

async function mount(
  undoSendSeconds: number,
  base: MailMessageDetail | null = null,
  extra: Partial<MailSettings> = {},
  mode: 'new' | 'reply' | 'replyAll' | 'forward' = 'new',
): Promise<void> {
  const { DEFAULT_MAIL_SETTINGS } = await import('./use-mail-settings');
  mail.settings.mockResolvedValue({ ...DEFAULT_MAIL_SETTINGS, undoSendSeconds, ...extra });
  const { default: MailComposer } = await import('./MailComposer.vue');
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(MailComposer, { mode, base });
  app.mount(host);
  await flush();
}

/** Окно письма закрыли — так же, как его закрывает переход по папке. */
async function close(): Promise<void> {
  app?.unmount();
  app = null;
  await flush();
}

let draftSeq = 100;
beforeEach(() => {
  vi.resetModules();
  for (const fn of [...Object.values(mail), ...Object.values(store), toast.success, toast.error, toast.info]) fn.mockReset();
  toast.mockClear();
  mail.saveDraft.mockImplementation(async (body: MailSendInput) => ({ id: body.draftId ?? ++draftSeq, attachments: [] }));
  mail.send.mockResolvedValue({ id: 1 });
  templateRequest.mockReset().mockResolvedValue([]);
  boxes.accounts.value = [];
  boxes.active.value = null;
});

function selectTrigger(ariaLabel: string): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>(`[aria-label="${ariaLabel}"]`)!;
}

async function pickSelectOption(ariaLabel: string, optionText: string): Promise<void> {
  const trigger = selectTrigger(ariaLabel);
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flush();
  const opt = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((o) => o.textContent?.trim() === optionText);
  if (!opt) throw new Error(`Option "${optionText}" not found for "${ariaLabel}"`);
  opt.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
  opt.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  await flush();
}

describe('шаблон ответа в окне письма', () => {
  it('вставляет текст без исполнения HTML, сохраняет прежний ответ и не отправляет письмо', async () => {
    templateRequest.mockResolvedValue([{ id: 1, name: 'Ответ', body: '<img src=x onerror=alert(1)>' }]);
    await mount(0);
    typeBody('Прежний ответ');
    await pickSelectOption('Шаблон ответа', 'Ответ');
    button('Вставить в начало').click();
    await flush();
    const editor = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
    expect(editor.querySelector('img')).toBeNull();
    expect(editor.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(editor.textContent).toContain('Прежний ответ');
    expect(mail.send).not.toHaveBeenCalled();
  });
});

afterEach(async () => {
  vi.useRealTimers();
  await close();
  host?.remove();
});

describe('окно письма', () => {
  it('«Сохранить черновик» сохраняет текст и при закрытии окна не затирает его пустым', async () => {
    await mount(0);
    typeInto('Тема письма', 'QA-TEST');
    typeBody('QA-TEST черновик');
    button('Сохранить черновик').click();
    await flush();
    await close();

    expect(mail.saveDraft).toHaveBeenCalledTimes(1);
    expect(mail.saveDraft.mock.calls[0]![0]).toMatchObject({ subject: 'QA-TEST', text: 'QA-TEST черновик' });
  });

  it('закрытое без отправки окно сохраняет набранный текст, а не пустое тело', async () => {
    await mount(0);
    typeInto('Тема письма', 'Счёт');
    typeBody('Кириллица ёЁ');
    await close();

    expect(mail.saveDraft).toHaveBeenCalledTimes(1);
    expect(mail.saveDraft.mock.calls[0]![0]).toMatchObject({ subject: 'Счёт', text: 'Кириллица ёЁ' });
  });

  it('отправка с задержкой сразу кладёт письмо в «Исходящие» и предлагает его остановить', async () => {
    // Задержку держит сервер (10.11.2026): письмо ждёт в «Исходящих», а не во
    // вкладке, поэтому переход по папкам и закрытая вкладка ему не мешают.
    await mount(10);
    typeInto('address@example.com, …', 'client@example.test');
    typeInto('Тема письма', 'QA-TEST письмо');
    typeBody('QA-TEST тело письма');
    await flush();
    button('Отправить').click();
    await flush();
    const savesAtSend = mail.saveDraft.mock.calls.length;
    await close();

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0]![0]).toMatchObject({ text: 'QA-TEST тело письма', to: 'client@example.test' });
    const [, options] = toast.mock.calls[0] as unknown as [string, { duration: number; action: { label: string } }];
    expect(options).toMatchObject({ duration: 10_000, action: { label: 'Остановить' } });
    // «Исходящие» перечитываются, пока письмо не уйдёт.
    expect(store.watchOutbox).toHaveBeenCalled();
    // Закрываясь после отправки, окно черновик не сохраняет — копии в «Черновиках» нет.
    expect(mail.saveDraft).toHaveBeenCalledTimes(savesAtSend);
  });

  it('отправка из открытого черновика уходит этим черновиком и копии не оставляет', async () => {
    const draft = {
      id: 55, folder: 'drafts', direction: 'out', threadId: null, brand: null,
      from: { name: null, email: 'me@example.test' }, to: [{ name: null, email: 'client@example.test' }], cc: [],
      subject: 'Акт', preview: '', date: '', unread: false, starred: false, hasAttachments: false, isClient: false,
      contactId: null, contactName: null, labelIds: [], mailboxEmail: null, sendError: null,
      bodyText: 'Текст черновика', bodyHtml: '<p>Текст черновика</p>', attachments: [],
    } as MailMessageDetail;
    await mount(0, draft);
    button('Отправить').click();
    await flush();
    await close();

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0]![0]).toMatchObject({ draftId: 55, text: 'Текст черновика' });
    expect(mail.saveDraft).not.toHaveBeenCalled();
  });

  it('«От» объясняет, почему письмо уйдёт не с выбранного слева ящика (жучок №114)', async () => {
    boxes.accounts.value = [
      { id: 1, email: 'me@avateam.ru', outgoingHost: '', isDefault: false },
      { id: 2, email: 'me@example.com', outgoingHost: 'smtp.example.com', isDefault: false },
    ];
    boxes.active.value = 1;
    await mount(0);
    expect(host.textContent).toContain('Ящик me@avateam.ru настроен только на приём — письмо уйдёт с me@example.com');
  });
});

// Фирменное оформление: выбор оформления — в окне письма, по умолчанию — из настроек ящика.
// Шапка и подвал стоят в самом тексте: их правят и удаляют как обычный текст.
describe('оформление письма', () => {
  function brandSelect(): HTMLButtonElement {
    return selectTrigger('Оформление письма');
  }
  function editor(): HTMLElement {
    return host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  }

  async function sendNow(): Promise<MailSendInput> {
    typeInto('address@example.com, …', 'client@example.test');
    typeInto('Тема письма', 'Коммерческое предложение');
    // Пишем между шапкой и подвалом — как человек, а не затирая текст целиком.
    editor().querySelector('[data-mail-brand="header"]')?.insertAdjacentHTML('afterend', '<p>Добрый день!</p>');
    editor().dispatchEvent(new Event('input'));
    await flush();
    button('Отправить').click();
    await flush();
    return mail.send.mock.calls[0]![0] as MailSendInput;
  }

  it('новое письмо сразу получает шапку и подвал оформления ящика — в самом тексте', async () => {
    await mount(0, null, { defaultBrand: 'secondary' });
    expect(editor().querySelectorAll('img[alt="Продуктовый бренд"]')).toHaveLength(2);
    const sent = await sendNow();
    expect(sent).toMatchObject({ brand: 'secondary' });
    // Пометку шапки не проверяем: DOMPurify под happy-dom теряет обёртку первого
    // элемента (см. mail-brand-blocks.test.ts); в браузере она на месте.
    expect(sent.html!.match(/\/mail-brands\/secondary\.png/g)).toHaveLength(2);
    expect(sent.html).toContain('data-mail-brand="footer"');
    expect(sent.html).toContain('Добрый день!');
  });

  it('логотип можно удалить вручную — письмо уходит без него', async () => {
    await mount(0, null, { defaultBrand: 'primary' });
    for (const img of Array.from(editor().querySelectorAll('img'))) img.remove();
    editor().dispatchEvent(new Event('input'));
    const sent = await sendNow();
    expect(sent.html).not.toContain('primary.png');
    expect(sent.html).toContain('example.com'); // остальной подвал на месте
  });

  it('оформление меняют для конкретного письма, в том числе убирают', async () => {
    await mount(0, null, { defaultBrand: 'primary' });
    await pickSelectOption('Оформление письма', 'Продуктовый бренд');
    expect(editor().querySelector('img[alt="Основной бренд"]')).toBeNull();
    expect(editor().querySelectorAll('[data-mail-brand]')).toHaveLength(2);
    await pickSelectOption('Оформление письма', 'Без оформления');
    expect(editor().querySelector('[data-mail-brand]')).toBeNull();
    const sent = await sendNow();
    expect(sent).toMatchObject({ brand: null });
  });

  it('черновик открывается со своим оформлением и второй раз его не вставляет', async () => {
    const { withMailBrand } = await import('./mail-brand-blocks');
    const draft = {
      id: 77, folder: 'drafts', direction: 'out', threadId: null, brand: 'primary',
      from: { name: null, email: 'me@example.test' }, to: [], cc: [],
      subject: 'Черновик', preview: '', date: '2026-10-21T00:00:00Z', unread: false, starred: false,
      hasAttachments: false, isClient: false, contactId: null, contactName: null, labelIds: [],
      mailboxEmail: null, sendError: null, bodyText: 'текст', attachments: [],
      bodyHtml: `<p>.</p>${withMailBrand('<p>текст</p>', 'primary', window.location.origin)}`,
    } as MailMessageDetail;
    await mount(0, draft, { defaultBrand: 'secondary' });
    expect(brandSelect().textContent).toContain('Основной бренд');
    expect(editor().querySelectorAll('[data-mail-brand="header"]')).toHaveLength(1);
    expect(editor().querySelector('img[alt="Продуктовый бренд"]')).toBeNull();
  });

  it('не оставляет пустой контейнер на строке «Кому», когда открыты «Копия» и «СК»', async () => {
    await mount(0);
    const toRow = [...host.querySelectorAll('label')].find((l) => l.textContent?.includes('Кому'))!;
    expect(toRow.children).toHaveLength(3);
    button('Копия').click();
    await flush();
    expect(toRow.children).toHaveLength(3);
    button('СК').click();
    await flush();
    expect(toRow.children).toHaveLength(2);
  });
});

describe('вложения в окне письма', () => {
  it('приложенный файл виден под темой, над текстом письма, — как в Outlook', async () => {
    mail.uploadDraftAttachment.mockImplementation(async (_draftId: number, file: File) => ({
      id: 7, filename: file.name, size: file.size, contentType: file.type, inline: false,
    }));
    await mount(0);
    typeBody('Направляем проект договора');

    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['x'.repeat(2048)], 'Проект договора.docx', { type: 'application/msword' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    await flush();

    const list = host.querySelector<HTMLElement>('[data-testid="compose-attachments"]');
    expect(list?.textContent).toContain('Проект договора.docx');
    const subject = host.querySelector<HTMLInputElement>('input[placeholder="Тема письма"]')!;
    const editor = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
    // DOCUMENT_POSITION_FOLLOWING: список идёт после темы и перед полем текста.
    expect(subject.compareDocumentPosition(list!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list!.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelector('[aria-label="Убрать вложение Проект договора.docx"]')).not.toBeNull();
  });
});

describe('черновик и безопасность вставки', () => {
  it('восстанавливает скрытую копию (BCC) при открытии черновика и передаёт её при отправке', async () => {
    const draft = {
      id: 88, folder: 'drafts', direction: 'out', threadId: null, brand: null,
      from: { name: null, email: 'me@example.test' },
      to: [{ name: null, email: 'client@example.test' }],
      cc: [],
      bcc: [{ name: 'Скрытый', email: 'secret@example.test' }],
      subject: 'Скрытая копия', preview: '', date: '', unread: false, starred: false,
      hasAttachments: false, isClient: false, contactId: null, contactName: null,
      labelIds: [], mailboxEmail: null, sendError: null,
      bodyText: 'Текст', bodyHtml: '<p>Текст</p>', attachments: [],
    } as MailMessageDetail;
    await mount(0, draft);
    expect(host.textContent).toContain('secret@example.test');
    button('Отправить').click();
    await flush();
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0]![0]).toMatchObject({ bcc: 'secret@example.test' });
  });

  it('санитизирует HTML при вставке в contenteditable и не допускает XSS-обработчики', async () => {
    await mount(0);
    const editor = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        getData: (type: string) =>
          type === 'text/html'
            ? '<div><p>Безопасный</p><a href="javascript:alert(1)">ссылка</a><img src=x onerror="alert(1)"></div>'
            : '',
      },
    });
    editor.dispatchEvent(pasteEvent);
    await flush();
    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(editor.querySelector('img')).toBeNull();
    expect(editor.innerHTML).not.toContain('onerror');
    expect(editor.innerHTML).not.toContain('javascript:');
    expect(editor.textContent).toContain('Безопасный');
  });
});

describe('ответ на своё отправленное письмо (#753) и мобильная вёрстка (#517)', () => {
  const sentMessage: MailMessageDetail = {
    id: 91, folder: 'sent', direction: 'out', threadId: 't-91', brand: null,
    from: { name: 'Я', email: 'me@example.com' },
    to: [{ name: 'Клиент', email: 'client@partner.ru' }],
    cc: [],
    subject: 'QA-TEST', preview: '', date: '2026-12-30T10:00:00Z',
    unread: false, starred: false, hasAttachments: false, isClient: true,
    contactId: null, contactName: null, labelIds: [], mailboxEmail: 'me@example.com',
    sendError: null, bodyText: 'Отправленный текст', bodyHtml: null, attachments: [],
  };

  it('кнопка «Ответить» на собственное отправленное письмо подставляет адресата в «Кому», а не свой from (#753)', async () => {
    boxes.accounts.value = [{ id: 1, email: 'me@example.com', outgoingHost: 'smtp.example.com', isDefault: true }];
    await mount(0, sentMessage, { email: 'internal@example.com' }, 'reply');

    const chips = [...host.querySelectorAll('[data-address-chip]')].map((c) => c.textContent?.trim());
    expect(chips).toEqual(['client@partner.ru']);
    expect(chips).not.toContain('me@example.com');
  });

  it('кнопка «Ответить» на входящее письмо подставляет отправителя (#753)', async () => {
    const incoming: MailMessageDetail = {
      ...sentMessage,
      id: 92, folder: 'inbox', direction: 'in',
      from: { name: 'Клиент', email: 'client@partner.ru' },
      to: [{ name: 'Я', email: 'me@example.com' }],
    };
    await mount(0, incoming, { email: 'me@example.com' }, 'reply');

    const chips = [...host.querySelectorAll('[data-address-chip]')].map((c) => c.textContent?.trim());
    expect(chips).toEqual(['client@partner.ru']);
  });

  it('нижняя панель кнопок и строка «Кому» поддерживают перенос на узком экране 320–375 px (#517)', async () => {
    await mount(0);
    const footer = host.querySelector('footer')!;
    expect(footer.className).toContain('flex-wrap');
    expect(button('Отмена').className).toContain('ml-auto');

    const toRow = [...host.querySelectorAll('label')].find((l) => l.textContent?.includes('Кому'))!;
    expect(toRow.className).toContain('min-w-0');
    expect(toRow.className).toContain('flex-wrap');
  });
});
