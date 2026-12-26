// Завершить задачу кружком из списка: вопрос о блокере и коде, вопрос о подзадачах, возврат фокуса.
// Общее для блоков «Моей работы» и списка под ними (GitLab #388).
import { nextTick, ref, type Ref } from 'vue';
import { api } from '../api';
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { CLOSE_WITH_CHILDREN_HELP, withOpenChildrenConsent } from '../records/open-children-consent';
import { t } from '@/i18n';

interface AskDialog { ask: (id: number) => Promise<boolean> }

/**
 * dialog — DevBlockedMoveDialog этого списка. Пересоздали его (список обновили,
 * пока вопрос висел) — запоздалый ответ ничего не завершает.
 */
export function useCompleteTask(dialog: Ref<AskDialog | null>, done: () => Promise<void>) {
  const completing = ref(false);

  async function complete(task: { id: number; statusActive: boolean | null }, event: MouseEvent): Promise<void> {
    if (task.statusActive === false || completing.value) return;
    const trigger = event.currentTarget as HTMLElement;
    const asked = dialog.value;
    completing.value = true;
    try {
      if (!(await asked?.ask(task.id)) || asked !== dialog.value) return;
      // Открытые подзадачи — с вопросом «закрыть вместе / отменить» (жучок №226).
      const closed = await withOpenChildrenConsent(
        (closeChildren) => api.setStatus(task.id, 'done', undefined, closeChildren ? { closeChildren } : {}),
        async (message) => await confirmAction(message, CLOSE_WITH_CHILDREN_HELP) && asked === dialog.value,
      );
      if (closed) await done();
    } catch (e) {
      if (asked === dialog.value) toast.error(e instanceof Error ? e.message : t('Не удалось завершить задачу'));
    } finally {
      completing.value = false;
      await nextTick();
      if (trigger.isConnected && asked === dialog.value) trigger.focus();
    }
  }

  return { completing, complete };
}
