import { describe, expect, it, vi } from 'vitest';
import { ref, shallowRef } from 'vue';
import { useReplyDraft } from './use-reply-draft';

vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

function setup() {
  const id = ref<number | null>(14);
  let revision = 0;
  const target = { setDraft: vi.fn(), draftVersion: () => revision };
  const editor = shallowRef<typeof target | null>(target);
  const external = ref(true);
  const requests: Array<(r: {text: string}) => void> = [];
  const draft = useReplyDraft(() => id.value, () => editor.value, () => external.value,
    () => new Promise(resolve => requests.push(resolve)));
  return { ...draft, target, editor, id, external, requests, edit: () => revision++ };
}

describe('Черновик ответа', () => {
  it('только в исходный редактор и только один активный запрос', async () => {
    const d = setup();
    const pending = d.generate();
    await d.generate();
    expect(d.requests).toHaveLength(1);
    d.requests[0]!({ text: 'новый' });
    await pending;
    expect(d.target.setDraft).toHaveBeenCalledWith('новый');
  });
  it('не заменяет ответ после A → B → A и не снимает занятость нового запроса', async () => {
    const d = setup();
    const a = d.generate();
    d.id.value = 15;
    d.id.value = 14;
    const b = d.generate();
    d.requests[0]!({ text: 'старый' });
    await a;
    expect(d.target.setDraft).not.toHaveBeenCalled();
    expect(d.busy.value).toBe(true);
    d.requests[1]!({ text: 'второй' });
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
    d.requests[0]!({ text: 'старый' });
    await pending;
    expect(d.target.setDraft).not.toHaveBeenCalled();
  });
});
