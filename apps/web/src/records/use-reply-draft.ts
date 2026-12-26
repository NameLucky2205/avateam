import { ref, watch } from 'vue';
import { toast } from '@/components/ui/sonner';

interface DraftEditor {
  draftVersion(): number;
  setDraft(text: string): void;
}

/** Ответ принадлежит одному открытию записи и одной версии конкретного редактора. */
export function useReplyDraft(
  recordId: () => number | null,
  editor: () => DraftEditor | null,
  isClient: () => boolean,
  request: (id: number) => Promise<{ text: string }>,
) {
  const busy = ref(false);
  let generation = 0;
  watch([recordId, editor, isClient], () => {
    generation++;
    busy.value = false;
  }, { flush: 'sync' });

  async function generate(): Promise<void> {
    const id = recordId();
    const target = editor();
    if (!id || !target || busy.value) return;
    const token = ++generation;
    const revision = target.draftVersion();
    busy.value = true;
    try {
      const result = await request(id);
      if (token !== generation || recordId() !== id || editor() !== target) return;
      if (target.draftVersion() !== revision) {
        toast.info('За время подготовки изменилось сообщение или текст ответа. Проверьте переписку и подготовьте черновик заново.');
        return;
      }
      target.setDraft(result.text);
      toast.success(isClient()
        ? 'Черновик ответа клиенту готов — проверьте и нажмите «Отправить клиенту»'
        : 'Черновик готов — проверьте и отправьте');
    } catch (error) {
      if (token === generation) toast.error(error instanceof Error ? error.message : 'Не удалось подготовить черновик');
    } finally {
      if (token === generation) busy.value = false;
    }
  }
  return { busy, generate };
}
