// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { getAvatarCropRect, type AvatarCrop } from '@avateam/shared';
import AvatarCropper from './AvatarCropper.vue';

let app: App | undefined; let host: HTMLDivElement | undefined;
const changed = vi.fn(); const ready = vi.fn(); const error = vi.fn();
const currentCrop = () => changed.mock.calls.at(-1)![0] as AvatarCrop;
function mount() {
  const props = reactive({ src: 'blob:first', disabled: false });
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ setup: () => () => h(AvatarCropper, { ...props, onChange: changed, onReady: ready, onError: error }) });
  app.mount(host); return props;
}
async function loaded(width = 600, height = 400, target?: HTMLImageElement) {
  const img = target ?? host!.querySelector<HTMLImageElement>('img')!;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height });
  img.dispatchEvent(new Event('load')); await nextTick();
}
async function scale(value: number) {
  const slider = host!.querySelector<HTMLInputElement>('input[type=range]')!;
  slider.value = String(value); slider.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
}
function frame() { return host!.querySelector<HTMLDivElement>('[aria-label="Область кадрирования фото"]')!; }
function pointer(type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'touch' }, clientX: { value: x }, clientY: { value: y }, button: { value: 0 } });
  frame().dispatchEvent(event);
}
beforeEach(() => vi.clearAllMocks());
afterEach(() => { app?.unmount(); app = undefined; host?.remove(); host = undefined; });

describe('кадрирование фото профиля', () => {
  it('ждёт декодирования и показывает ровно тот квадрат, который сохранит сервер', async () => {
    mount(); expect(ready).toHaveBeenLastCalledWith(false);
    expect(host?.querySelector<HTMLInputElement>('input[type=range]')?.disabled).toBe(true);
    await loaded();
    expect(ready).toHaveBeenLastCalledWith(true);
    expect(currentCrop()).toEqual({ centerX: .5, centerY: .5, zoom: 1 });
    const image = host!.querySelector('img')!;
    expect(image.style.width).toBe('150%'); expect(image.style.height).toBe('100%'); expect(image.style.left).toBe('-25%');
  });

  it('меняет масштаб до 400% и сохраняет положение центра после команды По центру', async () => {
    mount(); await loaded(); await scale(4);
    expect(host?.textContent).toContain('400%'); expect(currentCrop().zoom).toBe(4);
    frame().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); await nextTick();
    expect(currentCrop().centerX).toBeLessThan(.5);
    Array.from(host!.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'По центру')!.click(); await nextTick();
    expect(currentCrop()).toEqual({ centerX: .5, centerY: .5, zoom: 4 });
  });

  it('стрелки двигают кадр, не прокручивая страницу, а Shift увеличивает шаг', async () => {
    mount(); await loaded(); await scale(2);
    const small = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    frame().dispatchEvent(small); await nextTick();
    const first = .5 - currentCrop().centerY;
    expect(first).toBeGreaterThan(0); expect(small.defaultPrevented).toBe(true);
    frame().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true })); await nextTick();
    expect(.5 - currentCrop().centerY).toBeGreaterThan(first * 2);
  });

  it('перетаскивание пальцем ограничивает кадр изображением и заканчивается при отмене жеста', async () => {
    mount(); await loaded(); await scale(2);
    pointer('pointerdown', 100, 100); pointer('pointermove', 10000, -10000); await nextTick();
    const crop = currentCrop(); const rect = getAvatarCropRect(600, 400, crop);
    expect(rect.left).toBeGreaterThanOrEqual(0); expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.left + rect.width).toBeLessThanOrEqual(600); expect(rect.top + rect.height).toBeLessThanOrEqual(400);
    expect(crop.centerX).toBeLessThan(.5); expect(crop.centerY).toBeGreaterThan(.5);
    pointer('pointermove', 9992, -10000); await nextTick();
    expect(currentCrop().centerX).toBeGreaterThan(crop.centerX);
    pointer('pointercancel', 10000, -10000); const count = changed.mock.calls.length;
    pointer('pointermove', 0, 0); expect(changed).toHaveBeenCalledTimes(count);
  });

  it('медленный сдвиг по одному пикселю продолжает двигать фото при большом масштабе', async () => {
    mount(); await loaded(600, 400); await scale(4);
    const before = getAvatarCropRect(600, 400, currentCrop());
    pointer('pointerdown', 100, 100);
    for (let x = 101; x <= 130; x++) pointer('pointermove', x, 100);
    await nextTick();
    expect(currentCrop().centerX).toBeLessThan(.5);
    expect(getAvatarCropRect(600, 400, currentCrop()).left).toBeLessThan(before.left);
  });

  it('не принимает слишком большое или не открывшееся изображение', async () => {
    mount(); await loaded(6000, 6000);
    expect(ready).toHaveBeenLastCalledWith(false); expect(error).toHaveBeenLastCalledWith(expect.stringContaining('25 миллионов'));
    expect(host?.querySelector('[role=alert]')?.textContent).toContain('25 миллионов');
    host!.querySelector('img')!.dispatchEvent(new Event('error')); await nextTick();
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining('Не удалось открыть'));
  });

  it('игнорирует поздний load прежнего файла и сбрасывает масштаб при выборе нового', async () => {
    const props = mount(); await loaded(); await scale(3);
    const old = host!.querySelector<HTMLImageElement>('img')!;
    props.src = 'blob:second'; await nextTick();
    expect(ready).toHaveBeenLastCalledWith(false);
    await loaded(400, 400, old); expect(ready).toHaveBeenLastCalledWith(false);
    await loaded(400, 600);
    expect(currentCrop()).toEqual({ centerX: .5, centerY: .5, zoom: 1 }); expect(ready).toHaveBeenLastCalledWith(true);
  });

  it('во время сохранения не принимает жесты, клавиши и масштабирование', async () => {
    const props = mount(); await loaded(); await scale(2); props.disabled = true; await nextTick();
    const count = changed.mock.calls.length;
    frame().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    pointer('pointerdown', 100, 100); pointer('pointermove', 200, 200); await scale(3);
    expect(changed).toHaveBeenCalledTimes(count);
    expect(host?.querySelector<HTMLInputElement>('input[type=range]')?.disabled).toBe(true);
  });
});
