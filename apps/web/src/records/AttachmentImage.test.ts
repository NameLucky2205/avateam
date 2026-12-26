// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import AttachmentImage from './AttachmentImage.vue';

const mocks = vi.hoisted(() => ({ imageComments: vi.fn(), addComment: vi.fn(), uploadAttachmentVersion: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));
vi.mock('@/components/ui/button', () => ({ Button: { template: '<button><slot /></button>' } }));
const attachment = { id: 5, filename: 'снимок.png', mimeType: 'image/png', version: 3, size: 12, hasContent: true,
  createdAt: '', source: 'upload', extracted: null, canRevise: true };
let host: HTMLDivElement;
let app: App;
const changed = vi.fn();
const flush = async () => { for (let i = 0; i < 4; i++) await nextTick(); };
async function mount(canComment = true) {
  vi.clearAllMocks();
  mocks.imageComments.mockResolvedValue({ canComment, internal: true, comments: [
    { id: 8, author: 'Сотрудник', point: { x: 0.3, y: 0.7 }, text: 'Уже здесь' },
  ] });
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(AttachmentImage, {
    recordId: 7, attachment, url: 'data:image/png;base64,CA==', blob: new Blob(['image']), current: false, onCommented: changed,
  });
  app.mount(host);
  await flush();
}
afterEach(() => { app.unmount(); host.remove(); });

describe('точки в превью', () => {
  it('показывает существующую точку и отправляет новую со штатным правом комментария', async () => {
    await mount();
    expect(host.querySelector<HTMLElement>('[title="Уже здесь"]')?.style.left).toBe('30%');
    const start = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('Комментарий в точке'))!;
    start.click(); await flush();
    host.querySelector('[aria-label^="Точка"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    const message = host.querySelector('textarea')!;
    message.value = 'Замечание';
    message.dispatchEvent(new Event('input'));
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(mocks.addComment).toHaveBeenCalledWith(7, 'Замечание', {
      imagePoint: { attachmentId: 5, version: 3, x: 0.51, y: 0.5 }, isHidden: true,
    });
    expect(changed).toHaveBeenCalledOnce();
    expect(mocks.imageComments).toHaveBeenCalledTimes(2);
  });
  it('оставляет читателю просмотр отметок, без редактора старой версии и ввода', async () => {
    await mount(false);
    expect(host.textContent).toContain('Уже здесь');
    expect(host.textContent).not.toContain('Комментарий в точке');
    expect(host.textContent).not.toContain('Пометки и скрытие');
  });
});
