import { beforeEach, describe, expect, it, vi } from 'vitest';

const { send, stopSend, toast } = vi.hoisted(() => ({
  send: vi.fn(),
  stopSend: vi.fn(),
  toast: Object.assign(vi.fn(() => 'pending-toast'), {
    success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn(),
  }),
}));
vi.mock('../api', () => ({ api: { mail: { send, stopSend } } }));
vi.mock('@/components/ui/sonner', () => ({ toast }));

import { sendWithHold, stopQueuedMessage } from './undo-send';

const body = { to: 'client@example.test', subject: 'Акт', text: 'Тело', draftId: 7 };
type ToastOptions = { duration: number; action: { label: string; onClick: () => void } };
const holdToast = (): ToastOptions => (toast.mock.calls[0] as unknown as [string, ToastOptions])[1];

beforeEach(() => {
  send.mockReset().mockResolvedValue({ id: 7, folder: 'outbox' });
  stopSend.mockReset().mockResolvedValue({ ok: true });
  for (const fn of [toast, toast.success, toast.error, toast.info, toast.dismiss]) fn.mockClear();
});

// Задержка отправки (10.11.2026): письмо сразу ложится в «Исходящие» и ждёт там
// на сервере. Раньше таймер жил во вкладке, а письмо — в «Черновиках»: в
// «Исходящих» его остановить было нельзя, а уход со страницы обрывал отправку.
describe('отправка с задержкой', () => {
  it('письмо сразу уходит в «Исходящие», тост предлагает остановить его на время задержки', async () => {
    const refresh = vi.fn();
    expect(await sendWithHold(body, 30, { refresh, reopen: vi.fn() })).toBe(true);
    expect(send).toHaveBeenCalledWith(body);
    expect(refresh).toHaveBeenCalled();
    expect(holdToast().duration).toBe(30_000);
    expect(holdToast().action.label).toBe('Остановить');
  });

  it('«Остановить» возвращает письмо в «Черновики» и открывает его', async () => {
    const reopen = vi.fn();
    await sendWithHold(body, 30, { refresh: vi.fn(), reopen });
    holdToast().action.onClick();
    await vi.waitFor(() => expect(reopen).toHaveBeenCalledWith(7));
    expect(stopSend).toHaveBeenCalledWith(7);
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('остановлена'));
  });

  it('письмо уже уходит — честно говорим, что остановить нельзя, и не открываем его', async () => {
    stopSend.mockRejectedValueOnce(Object.assign(new Error('Письмо уже отправляется — остановить нельзя'), { status: 409 }));
    const reopen = vi.fn();
    const refresh = vi.fn();
    expect(await stopQueuedMessage(7, { refresh, reopen })).toBe(false);
    expect(reopen).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Письмо уже отправляется — остановить нельзя');
    expect(refresh).toHaveBeenCalled();
  });

  it('без задержки — просто «в Исходящих», без кнопки', async () => {
    await sendWithHold(body, 0, { refresh: vi.fn(), reopen: vi.fn() });
    expect(toast).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('«Исходящих»'));
  });

  it('сбой отправки называет причину и где лежит письмо', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('У выбранного ящика не настроена отправка'), { status: 400 }));
    const refresh = vi.fn();
    expect(await sendWithHold(body, 30, { refresh, reopen: vi.fn() })).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('У выбранного ящика не настроена отправка. Письмо осталось в «Черновиках».');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('черновик уже ушёл другим путём — не обещаем, что письмо в «Черновиках»', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('Черновик не найден или уже отправлен'), { status: 404 }));
    await sendWithHold(body, 30, { refresh: vi.fn(), reopen: vi.fn() });
    expect(toast.error).toHaveBeenCalledWith('Черновик не найден или уже отправлен');
  });

  it.each([
    new Error('Сервер долго не отвечает. Повторите попытку.'),
    Object.assign(new Error('Письмо не найдено после постановки в очередь'), { status: 500 }),
    Object.assign(new Error('HTTP 408'), { status: 408 }),
  ])('при неизвестном результате постановки в очередь просит сверить папки и не обещает черновик (%s)', async (e) => {
    send.mockRejectedValueOnce(e);
    const refresh = vi.fn();
    expect(await sendWithHold(body, 30, { refresh, reopen: vi.fn() })).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('«Исходящие» и «Отправленные»'));
    expect(toast.error.mock.calls[0]?.[0]).not.toMatch(/осталось в|Повторите попытку/);
    expect(refresh).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it('не подтверждает остановку, если ответ потерян', async () => {
    stopSend.mockRejectedValueOnce(new Error('Сервер долго не отвечает. Повторите попытку.'));
    const refresh = vi.fn();
    const reopen = vi.fn();
    expect(await stopQueuedMessage(7, { refresh, reopen })).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('«Черновики», «Исходящие» и «Отправленные»'));
    expect(reopen).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();
  });
});
