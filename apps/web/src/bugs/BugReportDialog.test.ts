// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import BugReportDialog from './BugReportDialog.vue';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  upload: vi.fn(),
  myReports: vi.fn(),
  tokens: vi.fn(),
  createToken: vi.fn(),
  revokeToken: vi.fn(),
  section: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  confirmAction: vi.fn(),
  startScreenRecording: vi.fn(),
}));
vi.mock('./bug-capture', () => ({
  MAX_RECORDING_SECONDS: 120,
  startScreenRecording: mocks.startScreenRecording,
}));
vi.mock('../api', () => ({
  api: {
    createBugReport: mocks.send,
    uploadBugReportFile: mocks.upload,
    myBugReports: mocks.myReports,
    bugCaptureTokens: mocks.tokens,
    createBugCaptureToken: mocks.createToken,
    revokeBugCaptureToken: mocks.revokeToken,
  },
}));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { currentUser: ref({ id: 7, isStaff: true }), sectionOpen: mocks.section };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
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
const check = () => [...host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
const isChecked = (el: HTMLElement) => el.getAttribute('aria-checked') === 'true';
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

describe('Внешние стенды (#465)', () => {
  const origin = 'chrome-extension://' + 'a'.repeat(32);
  const item = { id: 8, name: 'Chrome', tokenPrefix: 'bugcap_1_abcd', allowedOrigins: [origin], expiresAt: '2099-12-25T00:00:00Z' };
  const issue = () => [...host.querySelectorAll('button')].find(el => el.textContent?.includes('Выпустить токен'))!;
  async function fill(id: string, value: string) {
    const field = host.querySelector<HTMLInputElement>('#bug-token-' + id)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await nextTick();
  }
  async function show(standAccount = false) {
    mocks.tokens.mockResolvedValue({
      standAccount, items: [{ ...item, id: 7, expiresAt: '2020-04-04T00:00:00Z' }],
    });
    await mount();
    host.querySelector<HTMLButtonElement>('[data-test="bug-external-tab"]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('истёк'));
  }

  it('требует адрес, показывает срок и убирает секрет при отзыве', async () => {
    mocks.createToken.mockResolvedValue({ token: 'test-once', item });
    mocks.revokeToken.mockResolvedValue({ ok: true });
    mocks.confirmAction.mockResolvedValue(true);
    await show();
    expect(host.textContent).toContain('Никогда не вставляйте');
    await fill('name', ' Chrome ');
    await fill('origins', ', ');
    expect(issue().disabled).toBe(true);
    await fill('origins', ' ' + origin);
    expect(issue().disabled).toBe(false);
    issue().click();
    await vi.waitFor(() => expect(host.textContent).toContain('Новый токен можно скопировать'));
    expect(host.textContent).not.toContain('test-once');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const copy = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('Копировать'))!;
    copy.click();
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith('test-once'));
    write.mockRestore();
    expect(mocks.createToken).toHaveBeenCalledWith({ name: 'Chrome', allowedOrigins: [origin] });
    expect(host.textContent).toContain('действует до');
    host.querySelector<HTMLButtonElement>('[aria-label="Отозвать токен"]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('отозван'));
    expect(mocks.confirmAction).toHaveBeenCalledOnce();
    expect(mocks.revokeToken).toHaveBeenCalledWith(8);
    expect(host.textContent).not.toContain('Новый токен можно скопировать');
  });

  it('отличает ключ сервера и не возвращает его при повторном открытии вкладки', async () => {
    mocks.createToken.mockResolvedValue({ token: 'server-once', item: { ...item, allowedOrigins: ['https://stage.example'] } });
    await show(true);
    expect(host.textContent).toContain('только на сервере');
    await fill('name', 'Стенд');
    await fill('origins', 'https://stage.example');
    issue().click();
    await vi.waitFor(() => expect(host.textContent).toContain('Новый токен можно скопировать'));
    expect(host.textContent).not.toContain('server-once');
    opened.value = false;
    await nextTick();
    opened.value = true;
    await nextTick();
    host.querySelector<HTMLButtonElement>('[data-test="bug-external-tab"]')!.click();
    await vi.waitFor(() => expect(mocks.tokens).toHaveBeenCalledTimes(2));
    expect(host.textContent).not.toContain('Новый токен можно скопировать');
  });
});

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
    expect(check().map(isChecked)).toEqual([false, false]);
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

  it('открывает вкладку initialTab при переходе open: false → true', async () => {
    vi.clearAllMocks();
    mocks.section.mockReturnValue(true);
    mocks.myReports.mockResolvedValue([]);
    const dlgOpen = ref(false);
    const initialTab = ref<'new' | 'mine' | 'external'>('mine');
    host = document.createElement('div');
    document.body.appendChild(host);
    const diagnostics = {
      build: '', url: '', section: '', userAgent: '', viewport: '', screen: '',
      dpr: 1, layers: [], consoleTail: [], capturedAt: '',
    };
    app = createApp({
      render: () => h(BugReportDialog, {
        open: dlgOpen.value,
        screenshot: null,
        diagnostics,
        initialTab: initialTab.value,
        'onUpdate:open': (v: boolean) => { dlgOpen.value = v; },
      }),
    });
    app.mount(host);
    await nextTick();
    expect(mocks.myReports).not.toHaveBeenCalled();

    dlgOpen.value = true;
    await nextTick();
    await vi.waitFor(() => expect(mocks.myReports).toHaveBeenCalledTimes(1));
    expect(host.textContent).toContain('Вы ещё не отправляли репортов');
  });
});

describe('запись экрана и повторная запись (#705)', () => {
  it('при отмене повторной записи экрана сохраняет ранее записанное видео и отправляет его с репортом', async () => {
    await mount();
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:first-video');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const firstFile = new File(['video-1'], 'first.webm', { type: 'video/webm' });

    mocks.startScreenRecording.mockResolvedValueOnce({
      stop: vi.fn().mockResolvedValue({ file: firstFile, durationSec: 12 }),
      cancel: vi.fn(),
    });

    const recordBtn = () => host.querySelector<HTMLButtonElement>('[data-test="bug-record-screen-btn"]')!;

    // 1. Первая запись и остановка
    recordBtn().click();
    await vi.waitFor(() => expect(recordBtn().textContent).toContain('Остановить'));
    recordBtn().click();
    await vi.waitFor(() => expect(host.querySelector('[data-test="bug-video-preview"]')).not.toBeNull());
    expect(recordBtn().textContent).toContain('Перезаписать экран');
    expect(host.querySelector<HTMLVideoElement>('[data-test="bug-video-preview"] video')?.getAttribute('src')).toBe('blob:first-video');

    // 2. Попытка перезаписать экран → пользователь жмёт «Отмена» в диалоге браузера
    mocks.startScreenRecording.mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'));
    recordBtn().click();
    await vi.waitFor(() => expect(mocks.error).toHaveBeenCalled());

    // Предыдущая запись сохранена, objectURL не отозван
    expect(revokeUrl).not.toHaveBeenCalled();
    expect(host.querySelector('[data-test="bug-video-preview"]')).not.toBeNull();
    expect(host.querySelector<HTMLVideoElement>('[data-test="bug-video-preview"] video')?.getAttribute('src')).toBe('blob:first-video');
    expect(recordBtn().textContent).toContain('Перезаписать экран');

    // 3. Отправка репорта прикладывает сохранённое первое видео
    check()[0]!.click(); // без скриншота, чтобы сразу ушёл submit
    await nextTick();
    submit();
    await vi.waitFor(() => expect(mocks.upload).toHaveBeenCalledWith(42, firstFile));

    createUrl.mockRestore();
    revokeUrl.mockRestore();
  });

  it('заменяет прежнее видео только после успешного завершения новой записи и отменяет запоздалый старт после закрытия окна', async () => {
    await mount();
    const createUrl = vi.spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:video-1')
      .mockReturnValueOnce('blob:video-2');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const firstFile = new File(['v1'], 'v1.webm', { type: 'video/webm' });
    const secondFile = new File(['v2'], 'v2.webm', { type: 'video/webm' });

    mocks.startScreenRecording.mockResolvedValueOnce({
      stop: vi.fn().mockResolvedValue({ file: firstFile, durationSec: 5 }),
      cancel: vi.fn(),
    });
    const recordBtn = () => host.querySelector<HTMLButtonElement>('[data-test="bug-record-screen-btn"]')!;
    recordBtn().click();
    await vi.waitFor(() => expect(recordBtn().textContent).toContain('Остановить'));
    recordBtn().click();
    await vi.waitFor(() => expect(host.querySelector('[data-test="bug-video-preview"]')).not.toBeNull());

    // Вторая запись успешно стартует и завершается — заменяет первую и отзывает старый URL
    mocks.startScreenRecording.mockResolvedValueOnce({
      stop: vi.fn().mockResolvedValue({ file: secondFile, durationSec: 9 }),
      cancel: vi.fn(),
    });
    recordBtn().click();
    await vi.waitFor(() => expect(recordBtn().textContent).toContain('Остановить'));
    recordBtn().click();
    await vi.waitFor(() => expect(host.querySelector<HTMLVideoElement>('[data-test="bug-video-preview"] video')?.getAttribute('src')).toBe('blob:video-2'));
    expect(revokeUrl).toHaveBeenCalledWith('blob:video-1');

    // Если окно закрыли до подтверждения выбора экрана — запоздавшая сессия немедленно отменяется
    let resolveLate!: (session: { stop: () => Promise<null>; cancel: () => void }) => void;
    const lateCancel = vi.fn();
    mocks.startScreenRecording.mockImplementationOnce(() => new Promise((r) => { resolveLate = r; }));
    recordBtn().click();
    await nextTick();
    opened.value = false;
    await nextTick();
    resolveLate({ stop: vi.fn().mockResolvedValue(null), cancel: lateCancel });
    await vi.waitFor(() => expect(lateCancel).toHaveBeenCalledOnce());

    createUrl.mockRestore();
    revokeUrl.mockRestore();
  });
});
