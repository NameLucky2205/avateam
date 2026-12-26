// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App } from 'vue';
import type { MailMessageDetail } from '../api';
import { useMail } from './use-mail';
import { useMailNavigation } from './use-mail-navigation';

const { thread, markRead, error } = vi.hoisted(() => ({ thread: vi.fn(), markRead: vi.fn(), error: vi.fn() }));
vi.mock('../api', () => ({ api: { mail: { thread, markRead, settings: async () => ({ threadView: true, markReadOnOpen: true }) } } }));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { token: ref('session'), currentUser: ref({ id: 1 }) };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { error } }));
vi.mock('./unread-badge', () => ({ setMailUnread: vi.fn() }));

const mail = useMail();
const showThreads = vi.fn();
let app: App | null;
let nav: ReturnType<typeof useMailNavigation>;

const message = (id: string, unread = false) => ({ id: 1, subject: id, threadId: id, unread }) as MailMessageDetail;
function deferred() {
  let resolve!: (value: MailMessageDetail[]) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<MailMessageDetail[]>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}
async function mount(hash = 'view=mail', standalone = false) {
  history.replaceState(null, '', '#' + hash);
  app = createApp({
    setup() {
      nav = useMailNavigation(mail, showThreads, () => standalone);
      return () => h('div');
    },
  });
  app.mount(document.createElement('div'));
  await flush();
}
async function navigate(hash: string) {
  history.replaceState(null, '', '#' + hash);
  window.dispatchEvent(new Event('popstate'));
  window.dispatchEvent(new Event('hashchange'));
  await flush();
}
beforeEach(() => {
  mail.closeReader();
  thread.mockImplementation(async (id: string) => [message(id)]);
});
afterEach(() => {
  app?.unmount();
  vi.resetAllMocks();
});

describe('адрес переписки в открытом разделе почты (#373)', () => {
  it.each([true, false])('выводит письмо из карточки без повторной загрузки, отдельное окно %s', async standalone => {
    await mount('view=mail', standalone);
    await mail.openThread('A');
    mail.linkedReaderId.value = 'A';
    await flush();
    expect(nav.fullOpen.value).toBe(standalone);
    expect(location.hash).toBe(standalone ? '#view=mail&thread=A' : '#view=mail');
    expect(thread).toHaveBeenCalledTimes(1);
    expect(mail.linkedReaderId.value).toBeNull();
  });

  it('показывает письмо, если оно пришло из CRM до загрузки раздела', async () => {
    await mail.openThread('msg-group');
    mail.linkedReaderId.value = 'msg-group';
    await mount('view=mail', true);
    expect(nav.fullOpen.value).toBe(true);
    expect(location.hash).toBe('#view=mail&thread=msg-group');
    expect(thread).toHaveBeenCalledTimes(1);
  });

  it('обновляет адрес при переходе из открытого письма через контакт к другому', async () => {
    await mount('view=mail&thread=B');
    await mail.openThread('A');
    mail.linkedReaderId.value = 'A';
    await flush();
    expect(nav.fullOpen.value).toBe(true);
    expect(mail.selected.value?.subject).toBe('A');
    expect(location.hash).toBe('#view=mail&thread=A');
    await navigate('view=mail&thread=B');
    expect(mail.selected.value?.subject).toBe('B');
  });

  it('убирает прежний диалог и его адрес для ответа из карточки', async () => {
    await mount('view=mail&thread=B');
    await mail.openThread('A');
    mail.startCompose('reply', message('A'));
    await flush();
    expect(nav.fullOpen.value).toBe(false);
    expect(location.hash).toBe('#view=mail');
    expect(mail.rightPane.value.kind).toBe('compose');
  });
  it('сохраняет выбор при эквивалентной записи адреса во время загрузки', async () => {
    const pending = deferred();
    thread.mockReturnValueOnce(pending.promise);
    await mount('view=mail&thread=A%2BB');
    await navigate('view=mail&thread=A%2bB');
    pending.resolve([message('A+B')]); await flush();
    expect(nav.fullOpen.value).toBe(true);
    expect(mail.selected.value?.subject).toBe('A+B');
    expect(thread).toHaveBeenCalledTimes(1);
  });
  it('читает ссылку при входе и переходе, не дублирует запрос, закрывает при удалении thread', async () => {
    await mount('view=mail&thread=A%26B');
    expect(nav.fullOpen.value).toBe(true);
    expect(mail.activeThreadId.value).toBe('A&B');
    await navigate('view=mail&thread=C%2BD&rec=4');
    await navigate('view=mail&thread=C%2BD&rec=4');
    expect(thread.mock.calls).toEqual([['A&B'], ['C+D']]);
    expect(mail.selected.value?.subject).toBe('C+D');
    expect(showThreads).toHaveBeenCalledTimes(2);
    await navigate('view=mail&rec=4');
    expect(nav.fullOpen.value).toBe(false);
    expect(location.hash).toBe('#view=mail&rec=4');
  });

  it('превью не меняет адрес, закрытие полного окна сохраняет письмо в превью', async () => {
    await mount('view=mail&rec=8');
    await mail.onOpenFromList('A');
    expect(location.hash).toBe('#view=mail&rec=8');
    expect(nav.fullOpen.value).toBe(false);
    await nav.openFull('A#&');
    expect(location.hash).toBe('#view=mail&rec=8&thread=A%23%26');
    nav.fullOpen.value = false;
    expect(location.hash).toBe('#view=mail&rec=8');
    expect(mail.selected.value?.subject).toBe('A#&');
  });

  it('игнорирует прежние ответ и ошибку при A → B → A', async () => {
    const a = deferred(), b = deferred();
    thread.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    await mount('view=mail&thread=A');
    await navigate('view=mail&thread=B');
    await navigate('view=mail&thread=A');
    a.resolve([message('Старое письмо', true)]);
    b.reject(new Error('Прежняя ветка'));
    await flush();
    expect(mail.selected.value?.subject).toBe('A');
    expect(nav.fullOpen.value).toBe(true);
    expect(markRead).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it.each(['ссылка', 'кнопка', 'уход'])('не открывает запоздалый ответ после закрытия (%s)', async mode => {
    await mount('view=mail&thread=A');
    const b = deferred();
    thread.mockReturnValueOnce(b.promise);
    await navigate('view=mail&thread=B');
    expect(mail.readerLoading.value).toBe(true);
    if (mode === 'ссылка') await navigate('view=mail');
    if (mode === 'кнопка') nav.fullOpen.value = false;
    if (mode === 'уход') {
      await navigate('view=documents&case=2');
      app?.unmount(); app = null;
    }
    b.resolve([message('B', true)]);
    await flush();
    expect(mail.readerLoading.value).toBe(false);
    expect(nav.fullOpen.value).toBe(false);
    expect(mail.selected.value).toBeNull();
    expect(markRead).not.toHaveBeenCalled();
    expect(location.hash).toBe(mode === 'уход' ? '#view=documents&case=2' : '#view=mail');
    expect(error).not.toHaveBeenCalled();
  });

  it('удаляет только битый ключ, умеет снова открыть корректную ссылку', async () => {
    await mount('view=mail&thread=A');
    await navigate('view=mail&thread=%ZZ&rec=7');
    expect(location.hash).toBe('#view=mail&rec=7');
    expect(nav.fullOpen.value).toBe(false);
    expect(error).toHaveBeenCalledOnce();
    await navigate('view=mail&thread=B');
    expect(mail.selected.value?.subject).toBe('B');
  });
});
