// @vitest-environment happy-dom
// Комментарии читателей к странице вики (жучок №238, GitLab #194).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import WikiComments from './WikiComments.vue';
import { toast } from '@/components/ui/sonner';

const mocks = vi.hoisted(() => ({
  wikiComments: vi.fn(), addWikiComment: vi.fn(), editWikiComment: vi.fn(), deleteWikiComment: vi.fn(), confirmAction: vi.fn(),
}));
vi.mock('../api', () => ({ api: { boards: mocks } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));

let app: App; let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const pageId = ref(33);
async function mount() {
  pageId.value = 33;
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(WikiComments, { pageId: pageId.value }) });
  app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); vi.clearAllMocks(); });

const q = <T extends Element>(sel: string) => host.querySelector<T>(sel);
const byText = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text);
async function type(el: HTMLTextAreaElement, value: string) { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); await nextTick(); }
async function expand() { q<HTMLButtonElement>('[data-test="wiki-comments-toggle"]')!.click(); await nextTick(); }

const foreign = { id: 1, pageId: 33, authorId: 8, authorName: 'Вячеслав', text: 'В пункте 3 устарел срок', createdAt: '2026-11-20T09:00:00.000Z', editedAt: null, canEdit: false, canDelete: false };
const own = { id: 2, pageId: 33, authorId: 7, authorName: 'Сергей', text: 'Поправлю', createdAt: '2026-11-21T09:00:00.000Z', editedAt: null, canEdit: true, canDelete: true };

describe('комментарии к странице вики', () => {
  it('свёрнуты со счётчиком; читатель раскрывает, пишет — комментарий уходит на сервер и встаёт в ленту', async () => {
    mocks.wikiComments.mockResolvedValue([foreign]);
    mocks.addWikiComment.mockResolvedValue({ ...own, id: 3, text: 'Спасибо, вижу' });
    await mount();

    expect(mocks.wikiComments).toHaveBeenCalledWith(33);
    const toggle = q<HTMLButtonElement>('[data-test="wiki-comments-toggle"]')!;
    expect(toggle.textContent).toContain('Комментарии');
    expect(toggle.textContent).toContain('1');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(q('[data-test="wiki-comment"]')).toBeNull();

    await expand();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(q('[data-test="wiki-comment"]')!.textContent).toContain('В пункте 3 устарел срок');
    expect(q('[data-test="wiki-comment"]')!.textContent).toContain('2026');
    // Чужой комментарий: ни «Изменить», ни «Удалить».
    expect(byText('Изменить')).toBeUndefined();
    expect(byText('Удалить')).toBeUndefined();

    const send = byText('Отправить')!;
    expect(send.disabled).toBe(true);
    const box = q<HTMLTextAreaElement>('[data-test="wiki-comment-new"]')!;
    await type(box, '  Спасибо, вижу  ');
    expect(send.disabled).toBe(false);
    send.click(); await flush();

    expect(mocks.addWikiComment).toHaveBeenCalledWith(33, 'Спасибо, вижу');
    expect(host.querySelectorAll('[data-test="wiki-comment"]')).toHaveLength(2);
    expect(toggle.textContent).toContain('2');
    expect(box.value).toBe('');
  });

  it('свой комментарий правится на месте и получает пометку «изменён»', async () => {
    mocks.wikiComments.mockResolvedValue([foreign, own]);
    mocks.editWikiComment.mockResolvedValue({ ...own, text: 'Поправил', editedAt: '2026-11-22T10:00:00.000Z' });
    await mount(); await expand();

    byText('Изменить')!.click(); await nextTick();
    const box = q<HTMLTextAreaElement>('[data-test="wiki-comment-edit"]')!;
    expect(box.value).toBe('Поправлю');
    await type(box, 'Поправил');
    byText('Сохранить')!.click(); await flush();

    expect(mocks.editWikiComment).toHaveBeenCalledWith(2, 'Поправил');
    const mine = host.querySelectorAll('[data-test="wiki-comment"]')[1]!;
    expect(mine.textContent).toContain('Поправил');
    expect(mine.textContent).toContain('изменён');
    expect(q('[data-test="wiki-comment-edit"]')).toBeNull();
  });

  it('удаление — через confirmAction; отказ сервера показывается, комментарий остаётся', async () => {
    mocks.wikiComments.mockResolvedValue([own]);
    mocks.deleteWikiComment.mockRejectedValueOnce(new Error('Комментарий не найден')).mockResolvedValueOnce({ ok: true });
    await mount(); await expand();

    // Отказ в диалоге подтверждения не удаляет комментарий
    mocks.confirmAction.mockResolvedValueOnce(false);
    byText('Удалить')!.click(); await flush();
    expect(mocks.deleteWikiComment).not.toHaveBeenCalled();

    // Подтверждение с ошибкой сервера оставляет комментарий
    mocks.confirmAction.mockResolvedValueOnce(true);
    byText('Удалить')!.click(); await flush();
    expect(toast.error).toHaveBeenCalledWith('Комментарий не найден');
    expect(host.querySelectorAll('[data-test="wiki-comment"]')).toHaveLength(1);

    // Повторное подтверждение удаляет комментарий
    mocks.confirmAction.mockResolvedValueOnce(true);
    byText('Удалить')!.click(); await flush();
    expect(mocks.deleteWikiComment).toHaveBeenLastCalledWith(2);
    expect(host.querySelectorAll('[data-test="wiki-comment"]')).toHaveLength(0);
    expect(host.textContent).toContain('Комментариев пока нет');
  });

  it('ошибка загрузки видна и повторяется; смена страницы перечитывает ленту и сбрасывает черновик', async () => {
    mocks.wikiComments.mockRejectedValueOnce(new Error('Сеть недоступна')).mockResolvedValue([foreign]);
    await mount(); await expand();
    expect(q('[role="alert"]')!.textContent).toContain('Сеть недоступна');
    byText('Повторить')!.click(); await flush();
    expect(host.querySelectorAll('[data-test="wiki-comment"]')).toHaveLength(1);

    await type(q<HTMLTextAreaElement>('[data-test="wiki-comment-new"]')!, 'черновик к старой странице');
    mocks.wikiComments.mockResolvedValue([]);
    pageId.value = 34; await flush();
    expect(mocks.wikiComments).toHaveBeenLastCalledWith(34);
    expect(q<HTMLTextAreaElement>('[data-test="wiki-comment-new"]')!.value).toBe('');
    expect(host.querySelectorAll('[data-test="wiki-comment"]')).toHaveLength(0);
  });
});
