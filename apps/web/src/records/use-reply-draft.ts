import { ref, watch } from 'vue';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

interface DraftEditor {
  draftVersion(): number;
  setDraft(text: string): void;
}

function isUnavailableDraft(text: unknown): boolean {
  if (typeof text !== 'string') return true;
  const trimmed = text.trim();
  return !trimmed || trimmed === '(ИИ недоступен)' || trimmed === '(AI unavailable)';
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
      if (isUnavailableDraft(result?.text)) {
        toast.error(t('Не удалось подготовить черновик'));
        return;
      }
      if (target.draftVersion() !== revision) {
        toast.info(t('За время подготовки изменилось сообщение или текст ответа. Проверьте переписку и подготовьте черновик заново.'));
        return;
      }
      target.setDraft(result.text);
      toast.success(isClient()
        ? t('Черновик ответа клиенту готов — проверьте и нажмите «Отправить клиенту»')
        : t('Черновик готов — проверьте и отправьте'));
    } catch (error) {
      if (token === generation) toast.error(error instanceof Error ? error.message : t('Не удалось подготовить черновик'));
    } finally {
      if (token === generation) busy.value = false;
    }
  }
  return { busy, generate };
}
