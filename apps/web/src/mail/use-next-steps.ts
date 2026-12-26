// Загрузка открытых «следующих шагов» (GitLab #177). Чистая логика — в next-step.ts.
import { onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { api, type MailNextStep } from '../api';

/**
 * Открытые шаги по набору писем. Перечитывается при смене набора; ошибка сети
 * отметки просто не показывает — чтение почты она ломать не должна.
 */
export function useNextSteps(messageIds: Ref<readonly number[]>): { steps: Ref<ReadonlyMap<number, MailNextStep>>; reload: () => Promise<void> } {
  const steps = ref<ReadonlyMap<number, MailNextStep>>(new Map());
  let token = 0; let alive = true;
  async function reload(): Promise<void> {
    // Сервер принимает до 2000 номеров: берём первые — это верх списка, который человек и видит.
    const ids = messageIds.value.slice(0, 2000);
    const mine = ++token;
    if (!ids.length) { steps.value = new Map(); return; }
    try {
      const list = await api.mail.nextSteps(ids);
      if (alive && mine === token) steps.value = new Map(list.map((s) => [s.messageId, s]));
    } catch {
      if (alive && mine === token) steps.value = new Map();
    }
  }
  watch(() => messageIds.value.join(','), () => { void reload(); }, { immediate: true });
  onBeforeUnmount(() => { alive = false; });
  return { steps, reload };
}
