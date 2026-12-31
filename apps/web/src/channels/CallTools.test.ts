// @vitest-environment happy-dom
// Запись разговора и звонок из карточки (GitLab #289, #290).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App, type Component } from 'vue';
import { callFactsOf, callStartedText, dialable, recordingLabel } from './call-tools';

const mocks = vi.hoisted(() => ({ callRecording: vi.fn(), callAvailability: vi.fn(), callBack: vi.fn(), retryCallRecording: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));
import CallRecordingPlayer from './CallRecordingPlayer.vue';
import CallButton from './CallButton.vue';
import CallSummary from './CallSummary.vue';
import { resetCallBack } from './use-call-back';

let app: App; let host: HTMLDivElement;
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
async function mount(component: Component, props: Record<string, unknown>): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(component, props) }); app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); resetCallBack(); vi.resetAllMocks(); vi.unstubAllGlobals(); });
const q = <T extends Element>(sel: string): T | null => host.querySelector<T>(sel);

describe('подписи', () => {
  it('пять состояний записи не подменяют друг друга', () => {
    expect(new Set([recordingLabel('none'), recordingLabel('pending'), recordingLabel('failed'), recordingLabel('stored'), recordingLabel('expired')]).size).toBe(5);
    expect(recordingLabel('expired')).toBe('Запись удалена по истечении срока хранения');
    expect(recordingLabel(undefined)).toBe(recordingLabel('none'));
  });
  it('служебная метка вместо номера не набирается', () => {
    expect(dialable('+7 (999) 123-45-67')).toBe(true);
    expect(dialable('action:123')).toBe(false);
    expect(dialable('101')).toBe(false);
    expect(dialable('1234567')).toBe(false);
    expect(dialable(null)).toBe(false);
  });
  it('после нажатия человеку сказано, какой телефон зазвонит', () => {
    expect(callStartedText('101')).toContain('101');
  });
});

describe('итог звонка в ленте карточки', () => {
  const call = (over: Record<string, unknown>) => ({ call: { sessionId: 's', direction: 'outbound', outcome: 'answered', answerEvidence: 'pbx',
    durationSeconds: 66, answeredBy: { extension: '21' }, recordingAvailable: true, recording: { status: 'stored' }, ...over } });

  it('исходящий с ответом — разговор состоялся, с длительностью и добавочным', () => {
    expect(callFactsOf(call({}))).toEqual({ talked: 'yes', label: 'Разговор состоялся', duration: '1 мин 6 с', who: 'доб. 21', recording: 'stored' });
  });
  it('не дозвонились и пропущенный — разговора не было, длительность не показывается', () => {
    expect(callFactsOf(call({ outcome: 'not_answered', durationSeconds: 12 }))).toMatchObject({ talked: 'no', duration: '' });
    expect(callFactsOf(call({ direction: 'incoming', outcome: 'missed' }))).toMatchObject({ talked: 'no', label: 'Пропущен — разговора не было' });
  });
  it('входящий, соединённый только с АТС, разговором не называется; подтверждённый ответ сотрудника — называется', () => {
    expect(callFactsOf(call({ direction: 'incoming' }))!.talked).toBe('unknown');
    expect(callFactsOf(call({ direction: 'incoming', answerEvidence: 'operator', answeredBy: { extension: '21', employeeName: 'Анна' } })))
      .toMatchObject({ talked: 'yes', who: 'Анна' });
  });
  it('звонок из карточки подписан тем, кто его начал; без сведений АТС итога нет', () => {
    expect(callFactsOf(call({ initiatedBy: { id: 5, name: 'Пётр' } }))!.who).toBe('Пётр');
    expect(callFactsOf(call({ outcome: 'unknown' }))!.label).toBe('Итог звонка неизвестен');
    expect(callFactsOf({ subject: 'Звонок' })).toBeNull();
    expect(callFactsOf(null)).toBeNull();
  });
  it('состояние записи: получена, ждёт, не велась, удалена по сроку хранения', () => {
    expect(callFactsOf(call({ recording: undefined }))!.recording).toBe('pending');
    expect(callFactsOf(call({ recording: undefined, recordingAvailable: false }))!.recording).toBe('none');
    expect(callFactsOf(call({ recording: { status: 'expired' }, recordingAvailable: false }))!.recording).toBe('expired');
    expect(callFactsOf(call({ recording: { status: 'expired' }, recordingAvailable: true }))!.recording).toBe('expired');
  });
  it('в ленте удалённая по сроку запись показывает подпись expired без кнопок прослушивания и повтора (#498)', async () => {
    await mount(CallSummary, { actionId: 584003, payload: call({ recording: { status: 'expired' }, recordingAvailable: false }) });
    expect(q('[data-test="call-recording-play"]')).toBeNull();
    expect(q('[data-test="call-recording-retry"]')).toBeNull();
    expect(q('[data-test="call-recording-state"]')!.textContent).toBe('Запись удалена по истечении срока хранения');
  });
  it('в ленте видны итог, длительность и кнопка прослушивания', async () => {
    await mount(CallSummary, { actionId: 584002, payload: call({}) });
    expect(q('[data-test="call-summary-result"]')!.textContent).toBe('Разговор состоялся');
    expect(q('[data-test="call-summary-duration"]')!.textContent).toBe('1 мин 6 с');
    expect(q('[data-test="call-recording-play"]')).not.toBeNull();
  });
  it('действие без сведений о звонке ничего не добавляет в ленту', async () => {
    await mount(CallSummary, { actionId: 1, payload: {} });
    expect(q('[data-test="call-summary"]')).toBeNull();
  });
});

describe('проигрыватель записи', () => {
  it('файл не грузится, пока не нажали; по нажатию появляется проигрыватель', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:rec'), revokeObjectURL: vi.fn() }));
    mocks.callRecording.mockResolvedValue(new Blob(['x']));
    await mount(CallRecordingPlayer, { actionId: 7, state: 'stored' });
    expect(mocks.callRecording).not.toHaveBeenCalled();
    q<HTMLButtonElement>('[data-test="call-recording-play"]')!.click(); await flush();
    expect(mocks.callRecording).toHaveBeenCalledWith(7);
    expect(q<HTMLAudioElement>('[data-test="call-recording-audio"]')!.getAttribute('src')).toBe('blob:rec');
  });
  it('отказ сервера показан его словами, можно повторить', async () => {
    mocks.callRecording.mockRejectedValue(new Error('Нет доступа к записи разговора'));
    await mount(CallRecordingPlayer, { actionId: 7, state: 'stored' });
    q<HTMLButtonElement>('[data-test="call-recording-play"]')!.click(); await flush();
    expect(host.textContent).toContain('Нет доступа к записи разговора');
    expect(q('[data-test="call-recording-audio"]')).toBeNull();
  });
  it('«не удалось получить» можно запросить повторно; после запроса кнопка сменяется подсказкой', async () => {
    mocks.retryCallRecording.mockResolvedValue({ ok: true, status: 'pending' });
    await mount(CallRecordingPlayer, { actionId: 7, state: 'failed' });
    q<HTMLButtonElement>('[data-test="call-recording-retry"]')!.click(); await flush();
    expect(mocks.retryCallRecording).toHaveBeenCalledWith(7);
    expect(q('[data-test="call-recording-retry"]')).toBeNull();
    expect(q('[data-test="call-recording-retried"]')!.textContent).toContain('повторно');
  });
  it('отказ повтора показан словами сервера, кнопка остаётся', async () => {
    mocks.retryCallRecording.mockRejectedValue(new Error('Повтор не нужен: запись уже получена, ещё ожидается или не велась'));
    await mount(CallRecordingPlayer, { actionId: 7, state: 'failed' });
    q<HTMLButtonElement>('[data-test="call-recording-retry"]')!.click(); await flush();
    expect(host.textContent).toContain('Повтор не нужен');
    expect(q('[data-test="call-recording-retry"]')).not.toBeNull();
  });
  it.each(['none', 'pending'] as const)('состояние %s — подпись без кнопки повтора', async (state) => {
    await mount(CallRecordingPlayer, { actionId: 7, state });
    expect(q('[data-test="call-recording-retry"]')).toBeNull();
    expect(q('[data-test="call-recording-state"]')!.textContent).toBe(recordingLabel(state));
  });
  it.each(['none', 'pending', 'failed'] as const)('состояние %s — подпись без кнопки', async (state) => {
    await mount(CallRecordingPlayer, { actionId: 7, state });
    expect(q('[data-test="call-recording-play"]')).toBeNull();
    expect(q('[data-test="call-recording-state"]')!.textContent).toBe(recordingLabel(state));
  });
  it('состояние expired — явная подпись об истечении срока хранения без кнопок прослушивания и повтора (#498)', async () => {
    await mount(CallRecordingPlayer, { actionId: 7, state: 'expired' });
    expect(q('[data-test="call-recording-play"]')).toBeNull();
    expect(q('[data-test="call-recording-retry"]')).toBeNull();
    expect(q('[data-test="call-recording-state"]')!.textContent).toBe('Запись удалена по истечении срока хранения');
  });
});

describe('кнопка «Позвонить»', () => {
  it('у сотрудника без добавочного кнопки нет', async () => {
    mocks.callAvailability.mockResolvedValue({ available: false, extension: null, reason: 'нет добавочного' });
    await mount(CallButton, { recordId: 30, phone: '+79991234567' });
    expect(q('[data-test="call-button"]')).toBeNull();
  });
  it('звонок уходит с записью и номером; повторное нажатие сразу не срабатывает', async () => {
    mocks.callAvailability.mockResolvedValue({ available: true, extension: '101', reason: null });
    mocks.callBack.mockResolvedValue({ ok: true, extension: '101' });
    await mount(CallButton, { recordId: 30, phone: '+79991234567' });
    const button = q<HTMLButtonElement>('[data-test="call-button"]')!;
    button.click(); await flush(); button.click(); await flush();
    expect(mocks.callBack).toHaveBeenCalledTimes(1);
    expect(mocks.callBack).toHaveBeenCalledWith(30, '+79991234567');
    expect(q('[data-test="call-button-message"]')!.textContent).toContain('101');
  });
  it('отказ АТС показан, кнопка снова доступна', async () => {
    mocks.callAvailability.mockResolvedValue({ available: true, extension: '101', reason: null });
    mocks.callBack.mockRejectedValue(new Error('АТС недоступна. Повторите попытку позже.'));
    await mount(CallButton, { recordId: 30, phone: '+79991234567' });
    q<HTMLButtonElement>('[data-test="call-button"]')!.click(); await flush();
    expect(q('[data-test="call-button-message"]')!.getAttribute('role')).toBe('alert');
    expect(q<HTMLButtonElement>('[data-test="call-button"]')!.disabled).toBe(false);
  });
  it('после входа другим человеком в той же вкладке доступность спрашивается заново', async () => {
    mocks.callAvailability.mockResolvedValueOnce({ available: true, extension: '101', reason: null });
    localStorage.setItem('avateam.token', 'first');
    await mount(CallButton, { recordId: 30, phone: '79991234567' });
    expect(q('[data-test="call-button"]')).not.toBeNull();
    app.unmount(); host.remove();
    localStorage.setItem('avateam.token', 'second');
    mocks.callAvailability.mockResolvedValueOnce({ available: false, extension: null, reason: 'нет добавочного' });
    await mount(CallButton, { recordId: 30, phone: '79991234567' });
    expect(mocks.callAvailability).toHaveBeenCalledTimes(2);
    expect(q('[data-test="call-button"]')).toBeNull();
    localStorage.removeItem('avateam.token');
  });
  it('доступность спрашивается один раз на все кнопки', async () => {
    mocks.callAvailability.mockResolvedValue({ available: true, extension: '101', reason: null });
    await mount(CallButton, { recordId: 30, phone: '79991234567' });
    const second = document.createElement('div'); document.body.append(second);
    const other = createApp({ render: () => h(CallButton, { recordId: 31, phone: '79991234568' }) }); other.mount(second); await flush();
    expect(mocks.callAvailability).toHaveBeenCalledTimes(1);
    other.unmount(); second.remove();
  });
});
