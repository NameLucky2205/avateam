import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref, shallowRef } from 'vue';
import { toast } from '@/components/ui/sonner';
import { useReplyDraft } from './use-reply-draft';

vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
});

function setup() {
  const id = ref<number | null>(14);
  let revision = 0;
  const target = { setDraft: vi.fn(), draftVersion: () => revision };
  const editor = shallowRef<typeof target | null>(target);
  const external = ref(true);
  const requests: Array<{ resolve: (r: { text: string }) => void; reject: (err: unknown) => void }> = [];
  const draft = useReplyDraft(() => id.value, () => editor.value, () => external.value,
    () => new Promise((resolve, reject) => requests.push({ resolve, reject })));
  return { ...draft, target, editor, id, external, requests, edit: () => revision++ };
}

describe('Черновик ответа', () => {
  it('только в исходный редактор и только один активный запрос', async () => {
    const d = setup();
    const pending = d.generate();
    await d.generate();
    expect(d.requests).toHaveLength(1);
    d.requests[0]!.resolve({ text: 'новый' });
    await pending;
    expect(d.target.setDraft).toHaveBeenCalledWith('новый');
  });
  it('не заменяет ответ после A → B → A и не снимает занятость нового запроса', async () => {
    const d = setup();
    const a = d.generate();
    d.id.value = 15;
    d.id.value = 14;
    const b = d.generate();
    d.requests[0]!.resolve({ text: 'старый' });
    await a;
    expect(d.target.setDraft).not.toHaveBeenCalled();
    expect(d.busy.value).toBe(true);
    d.requests[1]!.resolve({ text: 'второй' });
    await b;
    expect(d.target.setDraft).toHaveBeenCalledWith('второй');
  });
  it.each(['переход', 'закрытие', 'ввод', 'режим'])('не подменяет текст — %s', async mode => {
    const d = setup();
    const pending = d.generate();
    if (mode === 'переход') d.id.value = 15;
    if (mode === 'закрытие') d.editor.value = null;
    if (mode === 'ввод') d.edit();
    if (mode === 'режим') d.external.value = false;
    d.requests[0]!.resolve({ text: 'старый' });
    await pending;
    expect(d.target.setDraft).not.toHaveBeenCalled();
  });
  it('#632 при ошибке ИИ сохраняет набранный текст ответа и показывает toast.error', async () => {
    const d = setup();
    const pending = d.generate();
    d.requests[0]!.reject(new Error('ИИ сейчас недоступен. Попробуйте повторить вопрос через минуту.'));
    await pending;
    expect(d.target.setDraft).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('ИИ сейчас недоступен. Попробуйте повторить вопрос через минуту.');
    expect(d.busy.value).toBe(false);
  });
  it.each(['', '   ', '(ИИ недоступен)', '(AI unavailable)'])(
    '#632 не затирает набранный текст при пустом или служебном ответе %j',
    async badText => {
      const d = setup();
      const pending = d.generate();
      d.requests[0]!.resolve({ text: badText });
      await pending;
      expect(d.target.setDraft).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(d.busy.value).toBe(false);
    },
  );
});
