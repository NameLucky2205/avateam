// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import MacWidgetsPanel from './MacWidgetsPanel.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

function mountPanel(): HTMLDivElement {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(MacWidgetsPanel);
  app.mount(host);
  return host;
}

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  vi.restoreAllMocks();
});

describe('MacWidgetsPanel', () => {
  it('shows terminal install and download link when HEAD /widgets/AvateamWidgets.zip returns application/zip', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      }),
    );

    const el = mountPanel();
    await flush();

    expect(fetchSpy).toHaveBeenCalledWith(
      `${window.location.origin}/widgets/AvateamWidgets.zip`,
      expect.objectContaining({ method: 'HEAD' }),
    );
    expect(el.querySelector('a[href$="/widgets/AvateamWidgets.zip"]')).not.toBeNull();
    expect(el.textContent).toContain('/widgets/install.sh | bash');
    expect(el.querySelector('[role="status"]')).toBeNull();
  });

  it('shows unavailable banner and hides broken download link when archive returns 404', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 404 }),
    );

    const el = mountPanel();
    await flush();

    expect(el.querySelector('a[href$="/widgets/AvateamWidgets.zip"]')).toBeNull();
    expect(el.textContent).not.toContain('/widgets/install.sh | bash');
    expect(el.querySelector('[role="status"]')).not.toBeNull();
  });

  it('treats SPA text/html 200 fallback as unavailable so users never download HTML as zip', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    );

    const el = mountPanel();
    await flush();

    expect(el.querySelector('a[href$="/widgets/AvateamWidgets.zip"]')).toBeNull();
    expect(el.querySelector('[role="status"]')).not.toBeNull();
  });

  it('falls back cleanly to unavailable banner on network error', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));

    const el = mountPanel();
    await flush();

    expect(el.querySelector('a[href$="/widgets/AvateamWidgets.zip"]')).toBeNull();
    expect(el.querySelector('[role="status"]')).not.toBeNull();
  });

  it('aborts pending availability probe on unmount', () => {
    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });

    mountPanel();
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    app?.unmount();
    app = undefined;
    expect(capturedSignal?.aborted).toBe(true);
  });
});
