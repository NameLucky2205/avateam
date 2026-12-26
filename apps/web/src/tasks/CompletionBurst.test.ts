// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import CompletionBurst from './CompletionBurst.vue';

let app: App | undefined;

async function mount(reduced = false) {
  const media = Object.assign(new EventTarget(), { matches: reduced });
  vi.stubGlobal('matchMedia', () => media);
  const done = vi.fn();
  const host = document.createElement('div');
  app = createApp(CompletionBurst, { onDone: done });
  app.mount(host);
  await nextTick();
  const particles = () => Array.from(host.querySelectorAll('.burst-particle'));
  return { done, particles, media };
}

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.unstubAllGlobals();
});

describe('эффект завершения задачи', () => {
  it('ждёт конца или отмены каждой частицы и сообщает о завершении один раз', async () => {
    const { done, particles } = await mount();
    const nodes = particles();
    expect(nodes.length).toBeGreaterThan(1);
    for (const node of nodes.slice(1)) node.dispatchEvent(new Event('animationend'));
    nodes[1]!.dispatchEvent(new Event('animationcancel'));
    expect(done).not.toHaveBeenCalled();
    nodes[0]!.dispatchEvent(new Event('animationcancel'));
    nodes[0]!.dispatchEvent(new Event('animationend'));
    expect(done).toHaveBeenCalledTimes(1);
    await nextTick();
    expect(particles()).toHaveLength(0);
  });

  it('при сокращённом движении завершается сразу без частиц', async () => {
    const { done, particles } = await mount(true);
    expect(done).toHaveBeenCalledTimes(1);
    expect(particles()).toHaveLength(0);
  });

  it('останавливается при включении сокращённого движения и не запускается снова', async () => {
    const { done, particles, media } = await mount();
    expect(particles().length).toBeGreaterThan(0);
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    await nextTick();
    expect(done).toHaveBeenCalledTimes(1);
    expect(particles()).toHaveLength(0);
    media.matches = false;
    media.dispatchEvent(new Event('change'));
    await nextTick();
    expect(done).toHaveBeenCalledTimes(1);
    expect(particles()).toHaveLength(0);
  });

  it('при размонтировании снимает наблюдение и не завершает эффект повторно', async () => {
    const { done, particles, media } = await mount();
    const off = vi.spyOn(media, 'removeEventListener');
    const nodes = particles();
    app!.unmount();
    app = undefined;
    expect(off).toHaveBeenCalledWith('change', expect.any(Function));
    for (const node of nodes) node.dispatchEvent(new Event('animationcancel'));
    expect(done).not.toHaveBeenCalled();
  });
});
