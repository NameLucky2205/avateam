// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import BugReportDialog from './BugReportDialog.vue';

const mocks = vi.hoisted(() => ({ send: vi.fn(), upload: vi.fn(), section: vi.fn(), error: vi.fn() }));
vi.mock('../api', () => ({ api: { createBugReport: mocks.send, uploadBugReportFile: mocks.upload } }));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { currentUser: ref({ id: 7, isStaff: true }), sectionOpen: mocks.section };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: mocks.error } }));
vi.mock('./BugFiles.vue', () => ({ default: { render: () => null } }));
vi.mock('./BugThread.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/ui/dialog', () => {
  const block = { template: '<div><slot /></div>' };
  return {
    Dialog: { props: ['open'], template: '<div v-if="open"><slot /></div>' },
    DialogContent: block, DialogHeader: block, DialogDescription: block, DialogTitle: block,
  };
});
vi.mock('@/components/ui/button', () => ({ Button: { template: '<button><slot /></button>' } }));
vi.mock('@/components/ui/textarea', () => ({
  Textarea: { props: ['modelValue'], emits: ['update:modelValue'],
    template: '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />' },
}));
vi.mock('../records/ImageMarkupDialog.vue', () => ({
  __esModule: true,
  default: {
    props: ['file', 'mode'], emits: ['finish'],
    setup(_: unknown, { emit }: { emit: (name: string, value: File | null) => void }) {
      return () => h('div', [
        h('button', { 'data-clean': '', onClick: () => emit('finish', new File(['clean'], 'safe.jpg', { type: 'image/jpeg' })) }, 'Закрасить'),
        h('button', { 'data-skip': '', onClick: () => emit('finish', null) }, 'Остановить'),
      ]);
    },
  },
}));
let host: HTMLDivElement;
let app: App;
const screenshot = ref('');
const opened = ref(true);
const submitButton = () => [...host.querySelectorAll('button')].find(el => el.textContent?.includes('Отправить репорт'))!;
const submit = () => submitButton().click();
const check = () => [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
async function mount(dev = true) {
  vi.clearAllMocks();
  mocks.section.mockReturnValue(dev);
  mocks.send.mockResolvedValue({ id: 42 });
  screenshot.value = 'data:image/jpeg;base64,' + btoa('original');
  opened.value = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  const diagnostics = { build: '', url: '', section: '', userAgent: '', viewport: '', screen: '',
    dpr: 1, layers: [], consoleTail: [], capturedAt: '' };
  app = createApp({ render: () => h(BugReportDialog, { open: opened.value, screenshot: screenshot.value, diagnostics,
    'onUpdate:open': (value: boolean) => { opened.value = value; } }) });
  app.mount(host);
  await nextTick();
  const description = host.querySelector<HTMLTextAreaElement>('#bug-desc')!;
  description.value = 'Описание проблемы';
  description.dispatchEvent(new Event('input'));
  await nextTick();
}
afterEach(() => { app.unmount(); host.remove(); vi.unstubAllGlobals(); });

async function edit() {
  [...host.querySelectorAll('button')].find(el => el.textContent?.includes('Пометки и скрытие'))!.click();
  await vi.waitFor(() => expect(host.querySelector('[data-clean]')).not.toBeNull());
  host.querySelector<HTMLButtonElement>('[data-clean]')!.click();
  await nextTick();
}

async function editAgain() {
  await mount();
  await edit();
  await vi.waitFor(() => expect(host.querySelector('img')?.src).toContain(btoa('clean')));
  const readers: DelayedReader[] = [];
  class DelayedReader {
    result = '';
    onload!: () => void;
    onerror!: () => void;
    readAsDataURL() { readers.push(this); }
  }
  vi.stubGlobal('FileReader', DelayedReader);
  await edit();
  expect(readers).toHaveLength(1);
  return readers;
}

describe('отправка багрепорта', () => {
  it('подтверждает кадр до отправки и отправляет только результат редактора', async () => {
    await mount();
    submit();
    await vi.waitFor(() => expect(host.querySelector('[data-clean]')).not.toBeNull());
    expect(mocks.send).not.toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>('[data-clean]')!.click();
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledOnce());
    expect(mocks.send.mock.calls[0]![0].screenshot).toBe('data:image/jpeg;base64,' + btoa('clean'));
  });
  it('при повторной закраске ждёт FileReader и отправляет только последний кадр', async () => {
    const [reader] = await editAgain();
    expect(submitButton().disabled).toBe(true);
    submit();
    expect(mocks.send).not.toHaveBeenCalled();
    reader!.result = 'data:image/jpeg;base64,' + btoa('latest');
    reader!.onload();
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
    submit();
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0]![0].screenshot).toBe(reader!.result);
  });

  it.each(['ошибка', 'лимит'])('при сбое повторной обработки не отправляет старый кадр (%s)', async (mode) => {
    const readers = await editAgain();
    const reader = readers[0]!;
    if (mode === 'ошибка') reader.onerror();
    else {
      reader.result = 'data:image/jpeg;base64,' + 'A'.repeat(4_000_000);
      reader.onload();
    }
    await vi.waitFor(() => expect(mocks.error).toHaveBeenCalled());
    submit();
    expect(mocks.send).not.toHaveBeenCalled();
    await edit();
    const retry = readers[1]!;
    retry.result = 'data:image/jpeg;base64,' + btoa('retry');
    retry.onload();
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
    submit();
    expect(mocks.send.mock.calls[0]![0].screenshot).toBe(retry.result);
  });

  it('после ошибки разрешает отправить репорт без снимка по явному выбору', async () => {
    const [reader] = await editAgain();
    reader!.onerror();
    await vi.waitFor(() => expect(host.querySelector('[role=alert]')?.textContent).toContain('Повторите правки'));
    check()[0]!.click();
    await nextTick();
    submit();
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0]![0].screenshot).toBeUndefined();
  });

  it('запоздалое чтение не подменяет новый снимок и не снимает блокировку редактора', async () => {
    const readers = await editAgain();
    screenshot.value = 'data:image/jpeg;base64,' + btoa('next');
    await nextTick();
    await edit();
    readers[0]!.result = 'data:image/jpeg;base64,' + btoa('stale');
    readers[0]!.onload();
    await nextTick();
    expect(host.querySelector('img')?.src).toBe(screenshot.value);
    expect(submitButton().disabled).toBe(true);
    readers[1]!.result = 'data:image/jpeg;base64,' + btoa('second');
    readers[1]!.onload();
    await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
    submit();
    expect(mocks.send.mock.calls[0]![0].screenshot).toBe(readers[1]!.result);
  });

  it('переоткрывает черновик без автоприкрепления снимка и автосоздания задачи', async () => {
    await mount();
    check()[0]!.click();
    check()[1]!.click();
    await nextTick();
    opened.value = false; await nextTick();
    screenshot.value = 'data:image/jpeg;base64,' + btoa('next');
    opened.value = true; await nextTick();
    expect(check().map(input => input.checked)).toEqual([false, false]);
    submit();
    await nextTick();
    expect(mocks.send.mock.calls[0]![0]).toMatchObject({ screenshot: undefined, description: 'Описание проблемы' });
    expect(mocks.send.mock.calls[0]![0].intake).toBeUndefined();
  });
  it('скрывает недоступную разработку и не переносит обработанное изображение в новый кадр', async () => {
    await mount(false);
    expect(check()).toHaveLength(1);
    expect(mocks.section).toHaveBeenCalledWith('dev');
    [...host.querySelectorAll('button')].find(el => el.textContent?.includes('Пометки и скрытие'))!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-clean]')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('[data-clean]')!.click();
    await vi.waitFor(() => expect(host.querySelector('img')?.src).toContain(btoa('clean')));
    opened.value = false; await nextTick();
    screenshot.value = 'data:image/jpeg;base64,' + btoa('next shot');
    opened.value = true; await nextTick();
    expect(host.querySelector('img')?.src).toBe(screenshot.value);
    submit();
    await vi.waitFor(() => expect(host.querySelector('[data-skip]')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('[data-skip]')!.click();
    await nextTick();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
