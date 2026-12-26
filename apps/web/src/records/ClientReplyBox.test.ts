// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, shallowRef, type App } from 'vue';
import ClientReplyBox from './ClientReplyBox.vue';
import { useReplyDraft } from './use-reply-draft';

const { req } = vi.hoisted(() => ({ req: vi.fn() }));
vi.mock('../http', () => ({ req }));
vi.mock('../auth', () => ({ currentUser: { value: null } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
let app: App;
let host: HTMLDivElement;
async function draft(initial = 'Ответ') {
  req.mockReset().mockResolvedValueOnce([]);
  const props = reactive({ recordId: 7, channel: 'E-mail', sourceActionId: 123 });
  host = document.createElement('div');
  document.body.append(host);
  const editor = shallowRef<InstanceType<typeof ClientReplyBox> | null>(null);
  app = createApp({ render: () => h(ClientReplyBox, { ...props, ref: editor }) });
  app.mount(host);
  await nextTick();
  const field = host.querySelector('textarea')!;
  field.value = initial;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  const send = () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
  return { props, send, editor, field };
}
afterEach(() => { app.unmount(); host.remove(); localStorage.clear(); });

it('поздний черновик ИИ для старого входящего не попадает в пустое поле новой переписки', async () => {
  const { props, editor, field } = await draft('');
  let resolve!: (answer: { text: string }) => void;
  const ai = useReplyDraft(() => props.recordId, () => editor.value, () => true,
    () => new Promise(done => { resolve = done; }));
  const pending = ai.generate();
  props.sourceActionId = 124;
  await nextTick();
  resolve({ text: 'Устаревший ответ' });
  await pending;
  await nextTick();
  expect(field.value).toBe('');
});

it('сохраняет ключ и номер входящего при повторе письма после сбоя', async () => {
  const { send } = await draft();
  req.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
  send();
  send();
  await nextTick();
  expect(req).toHaveBeenCalledTimes(2);
  send();
  await nextTick();
  const requests = req.mock.calls.slice(1).map(([, opts]) => JSON.parse(opts.body));
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual({ text: 'Ответ', sourceActionId: 123, operationId: expect.any(String) });
  expect(requests[1]).toEqual(requests[0]);
});

it('при смене канала не переносит черновик в мессенджер без явного согласия', async () => {
  const { send, props } = await draft();
  props.sourceActionId = 124;
  props.channel = 'Telegram';
  await nextTick();
  send();
  expect(req).toHaveBeenCalledTimes(1);
  host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  send();
  await nextTick();
  expect(req).toHaveBeenCalledTimes(2);
  expect(JSON.parse(req.mock.calls[1]![1].body)).toEqual({ text: 'Ответ', sourceActionId: 124 });
});

it('подтверждение отправки очищает исходный текст, даже когда появилось новое входящее', async () => {
  const { props, send, field } = await draft();
  let deliver!: () => void;
  req.mockReturnValueOnce(new Promise<void>(resolve => { deliver = resolve; }));
  send();
  props.sourceActionId = 124;
  await nextTick();
  deliver();
  await Promise.resolve();
  await nextTick();
  expect(field.value).toBe('');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('сохраняет черновик ответа в localStorage при переключении тикета и восстанавливает его при возврате', async () => {
  const { props, field } = await draft('Набранный ответ по тикету 7');
  req.mockResolvedValue([]);
  props.recordId = 8;
  await nextTick();
  expect(field.value).toBe('');
  props.recordId = 7;
  await nextTick();
  expect(field.value).toBe('Набранный ответ по тикету 7');
});
