// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';
vi.mock('./mailbox-mirrors', async () => {
  const { ref }=await import('vue');
  const state={ activeId:ref<number | null>(4),items:ref([{ id:4,email:'owner@example.test',owner:'Владелец',enabled:true,lastSyncAt:null }]),close:vi.fn(),load:vi.fn() };
  return { useMailboxMirrors:() => state,mirrorApi:{ messages:vi.fn(),message:vi.fn(),read:vi.fn(),remove:vi.fn() } };
});
vi.mock('../http', () => ({ req:vi.fn() }));
vi.mock('@/lib/action-help', () => ({ confirmAction:vi.fn(() => false) }));
import View from './MailboxMirrorView.vue';
import { mirrorApi,useMailboxMirrors,type MirrorDetail } from './mailbox-mirrors';
const row={ id:51,folder:'inbox',subject:'Контрольное письмо',fromName:'Отправитель',fromEmail:'from@example.test',to:[],date:'2026-10-25T00:00:00Z',preview:'Текст',unread:true };
let cleanup: (() => void) | undefined;
async function settle(): Promise<void> { for(let i=0;i<5;i++){ await Promise.resolve();await nextTick(); } }
function mount(): HTMLElement {
  const root=document.createElement('div');document.body.append(root);
  const app=createApp(View);app.mount(root);cleanup=() => { app.unmount();root.remove(); };return root;
}
beforeEach(() => {
  vi.clearAllMocks();useMailboxMirrors().activeId.value=4;
  vi.mocked(mirrorApi.messages).mockResolvedValue({ messages:[row],hasMore:false });
  vi.mocked(mirrorApi.message).mockResolvedValue({ ...row,bodyText:'Текст',bodyHtml:'<p>Письмо</p><img src="https://tracker.example.test/pixel">',attachments:[] });
  vi.mocked(mirrorApi.read).mockResolvedValue({ ok:true });
});
afterEach(() => { cleanup?.();cleanup=undefined; });
describe('Экран независимого просмотра', () => {
  it('открывает письмо, пишет только личную отметку и блокирует tracking-картинки', async () => {
    const root=mount();await settle();
    const button=[...root.querySelectorAll('button')].find(x => x.textContent?.includes('Контрольное письмо'))!;
    button.click();await settle();
    expect(mirrorApi.read).toHaveBeenCalledWith(4,51,true,expect.any(AbortSignal));
    expect(root.querySelector('article')?.textContent).toContain('Письмо');
    // XSS проверяется в Chromium: DOMPurify не поддерживает happy-dom как
    // защитный DOM. Этот тест проверяет экран и блокировку внешних картинок.
    expect(root.querySelector('img[src^="https://tracker"]')).toBeNull();
    expect(root.textContent).toContain('Внешние картинки отключены');
    expect(root.textContent).not.toContain('Ответить');
  });
  it('ошибка загрузки показывается явно, без сообщения о пустой папке', async () => {
    vi.mocked(mirrorApi.messages).mockRejectedValueOnce(new Error('Связь прервана'));
    const root=mount();await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Связь прервана');
    expect(root.textContent).not.toContain('нет писем по выбранному поиску');
  });
  it('ответ старого ящика не появляется после смены просмотра', async () => {
    let resolve!: (x: MirrorDetail) => void;
    vi.mocked(mirrorApi.message).mockImplementationOnce(() => new Promise(r => { resolve=r; }));
    const root=mount();await settle();
    [...root.querySelectorAll('button')].find(x => x.textContent?.includes('Контрольное письмо'))!.click();await settle();
    useMailboxMirrors().activeId.value=5;await settle();
    resolve({ ...row,subject:'Старый секрет',bodyText:'Старое тело',bodyHtml:null,attachments:[] });await settle();
    expect(root.textContent).not.toContain('Старый секрет');expect(mirrorApi.read).not.toHaveBeenCalled();
  });
});
