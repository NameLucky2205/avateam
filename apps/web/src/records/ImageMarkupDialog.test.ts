// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import ImageMarkupDialog from './ImageMarkupDialog.vue';

vi.mock('@/components/ui/dialog', () => {
  const block = { template: '<div><slot /></div>' };
  return { Dialog: block, DialogContent: block, DialogHeader: block, DialogDescription: block, DialogTitle: block };
});
vi.mock('@/components/ui/button', () => ({ Button: { template: '<button><slot /></button>' } }));

let host: HTMLDivElement;
let app: App;
const finish = vi.fn();
const cover = vi.fn();
const original = new File(['secret'], 'снимок.png', { type: 'image/png' });

async function mount(mode: 'stored' | 'upload') {
  vi.clearAllMocks();
  vi.stubGlobal('Image', class {
    naturalWidth = 100;
    naturalHeight = 100;
    onload: (() => void) | null = null;
    set src(_s: string) { this.onload?.(); }
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('about:blank');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    canvas: { width: 100, height: 100 }, fillRect: cover, clearRect: vi.fn(), drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(new Blob(['clean'], { type: 'image/png' })));
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(ImageMarkupDialog, { file: original, mode, onFinish: finish });
  app.mount(host);
  await nextTick();
}
afterEach(() => {
  app.unmount();
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const button = (label: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === label)!;
const key = (key: string) => host.querySelector('canvas')!.dispatchEvent(new KeyboardEvent('keydown', { key }));

describe('редактор скриншота', () => {
  it('показывает предупреждение об истории, клавиатура выбирает область и подтверждает только обработанный файл', async () => {
    await mount('stored');
    expect(host.textContent).toContain('Оригинал останется доступен');
    expect(button('Сохранить новой версией').disabled).toBe(true);
    key('Enter'); key('ArrowRight'); key('ArrowDown'); key('Enter');
    await nextTick();
    expect(cover).toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    button('Сохранить новой версией').click();
    await nextTick();
    expect(finish).toHaveBeenCalledOnce();
    expect(finish.mock.calls[0]![0]).not.toBe(original);
    expect(await finish.mock.calls[0]![0].text()).toBe('clean');
  });

  it('отменяет без отправки исходника', async () => {
    await mount('upload');
    expect(finish).not.toHaveBeenCalled();
    button('Отмена').click();
    expect(finish).toHaveBeenCalledWith(null);
  });
});
