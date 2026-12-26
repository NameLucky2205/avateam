import { onScopeDispose } from 'vue';
import { token } from '../auth';
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { CLOSE_WITH_CHILDREN_HELP, withOpenChildrenConsent } from './open-children-consent';
import { t } from '@/i18n';

function askToClose(message: string): Promise<boolean> {
  return confirmAction(message, CLOSE_WITH_CHILDREN_HELP, { confirmLabel: t('Закрыть все') });
}

/**
 * Меняем только родительскую запись. Сервер проверяет правила проекта и закрывает
 * подзадачи в той же транзакции. Диалог может пережить карточку или сессию.
 */
export function useTaskTransition(isShown: (id: number) => boolean = () => true) {
  let disposed = false;
  onScopeDispose(() => { disposed = true; });

  return (id: number) => {
    const session = token.value;
    const current = () => !disposed && !!session && token.value === session && isShown(id);
    async function run<T>(
      send: (closeChildren?: boolean) => Promise<T>,
      ask: (message: string) => Promise<boolean> = askToClose,
    ): Promise<T | undefined> {
      let cascade = false;
      try {
        const response = await withOpenChildrenConsent(async (closeChildren) => {
          if (!current()) return undefined;
          cascade = closeChildren === true;
          return send(closeChildren);
        }, (message) => current() && ask(message));
        if (!current()) return undefined;
        if (cascade && response !== undefined) toast.success(t('Задача завершена вместе с подзадачами'));
        return response;
      } catch (error) {
        if (current()) throw error;
        return undefined;
      }
    }
    return { current, run };
  };
}
