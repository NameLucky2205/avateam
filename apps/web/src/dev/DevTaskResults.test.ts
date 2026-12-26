// @vitest-environment happy-dom
// Блок «Результат» карточки задачи (GitLab #360).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { chooseOption, optionLabels, selectText } from './dev-select.test-helper';
import DevTaskResults from './DevTaskResults.vue';

let host: HTMLDivElement;
let app: App | null = null;
const onSetResults = vi.fn();
const onOpenFile = vi.fn();
const q = <T extends Element = HTMLElement>(test: string) => host.querySelector<T>(`[data-test="${test}"]`);

function mount(props: Record<string, unknown> = {}): void {
  app = createApp({
    render: () => h(DevTaskResults, { results: null, files: [], mayEdit: true, onSetResults, onOpenFile, ...props }),
  });
  app.mount(host);
}
async function typeUrl(value: string): Promise<void> {
  q<HTMLButtonElement>('results-add')?.click();
  await nextTick();
  const input = q<HTMLInputElement>('results-url')!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  q<HTMLFormElement>('results-form')!.dispatchEvent(new Event('submit'));
  await nextTick();
}

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => { app?.unmount(); app = null; host.remove(); });

describe('результат задачи', () => {
  it('показывает ссылки и файлы; небезопасная ссылка из данных не рисуется', () => {
    mount({
      results: [
        { kind: 'link', url: 'https://youtu.be/abc', title: 'Ролик' },
        { kind: 'link', url: 'javascript:alert(1)', title: 'плохая' },
        { kind: 'file', attachmentId: 7, title: 'старое имя.pdf' },
        { kind: 'file', attachmentId: 8, title: 'удалённый.pdf' },
      ],
      files: [{ id: 7, filename: 'deck.pdf' }],
    });
    const link = q<HTMLAnchorElement>('result-link')!;
    expect(host.querySelectorAll('[data-test="result-link"]')).toHaveLength(1);
    expect(link.getAttribute('href')).toBe('https://youtu.be/abc');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(q('result-file')!.textContent).toBe('deck.pdf');
    expect(q('result-file-missing')!.textContent).toBe('удалённый.pdf');
    expect(q('results-count')!.textContent).toBe('3');
  });

  it('добавляет ссылку с названием и без протокола', async () => {
    mount({ results: [{ kind: 'link', url: 'https://a.example/1', title: 'Первая' }] });
    q<HTMLButtonElement>('results-add')!.click();
    await nextTick();
    const url = q<HTMLInputElement>('results-url')!;
    url.value = 'disk.yandex.ru/i/abc';
    url.dispatchEvent(new Event('input'));
    const title = q<HTMLInputElement>('results-title')!;
    title.value = 'Презентация';
    title.dispatchEvent(new Event('input'));
    q<HTMLFormElement>('results-form')!.dispatchEvent(new Event('submit'));
    await nextTick();
    expect(onSetResults).toHaveBeenCalledWith([
      { kind: 'link', url: 'https://a.example/1', title: 'Первая' },
      { kind: 'link', url: 'https://disk.yandex.ru/i/abc', title: 'Презентация' },
    ]);
    expect(q('results-form')).toBeNull();
  });

  it('не принимает не-ссылку и повтор', async () => {
    mount({ results: [{ kind: 'link', url: 'https://a.example/1', title: 'Первая' }] });
    await typeUrl('javascript:alert(1)');
    expect(q('results-problem')!.textContent).toContain('https://');
    const input = q<HTMLInputElement>('results-url')!;
    input.value = 'https://a.example/1';
    input.dispatchEvent(new Event('input'));
    q<HTMLFormElement>('results-form')!.dispatchEvent(new Event('submit'));
    await nextTick();
    expect(q('results-problem')!.textContent).toContain('уже в результате');
    expect(onSetResults).not.toHaveBeenCalled();
  });

  it('отмечает файл задачи результатом и предлагает только свободные файлы', async () => {
    mount({
      results: [{ kind: 'file', attachmentId: 7, title: 'deck.pdf' }],
      files: [{ id: 7, filename: 'deck.pdf' }, { id: 9, filename: 'video.mp4' }],
    });
    expect(selectText('results-file-select')).toBe('+ Файл задачи');
    expect(await optionLabels('results-file-select')).toEqual(['video.mp4']);
    await chooseOption('results-file-select', 'video.mp4');
    await nextTick();
    expect(onSetResults).toHaveBeenCalledWith([
      { kind: 'file', attachmentId: 7, title: 'deck.pdf' },
      { kind: 'file', attachmentId: 9, title: 'video.mp4' },
    ]);
  });

  it('убирает результат и открывает файл', async () => {
    mount({
      results: [{ kind: 'link', url: 'https://a.example/1', title: 'Первая' }, { kind: 'file', attachmentId: 7, title: 'deck.pdf' }],
      files: [{ id: 7, filename: 'deck.pdf' }],
    });
    q<HTMLButtonElement>('result-file')!.click();
    expect(onOpenFile).toHaveBeenCalledWith(7);
    host.querySelector<HTMLButtonElement>('[data-test="result-remove"]')!.click();
    await nextTick();
    expect(onSetResults).toHaveBeenCalledWith([{ kind: 'file', attachmentId: 7, title: 'deck.pdf' }]);
  });

  it('без права править — только чтение', () => {
    mount({ results: [{ kind: 'link', url: 'https://a.example/1', title: 'Первая' }], files: [{ id: 7, filename: 'deck.pdf' }], mayEdit: false });
    expect(q('results-add')).toBeNull();
    expect(q('results-file-select')).toBeNull();
    expect(q('result-remove')).toBeNull();
    expect(q('result-link')).not.toBeNull();
  });
});
