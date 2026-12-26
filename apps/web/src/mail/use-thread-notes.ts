// Загрузка и запись заметок команды (GitLab #178). Чистая логика — в thread-notes.ts.
import { onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { api, type MailThreadNote } from '../api';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

export interface ThreadNotesStore {
  notes: Ref<MailThreadNote[]>;
  /** Записать заметку; false — не записалась, причина уже показана. */
  add: (body: string) => Promise<boolean>;
  remove: (id: number) => Promise<void>;
}

export function useThreadNotes(threadKey: Ref<string | null>): ThreadNotesStore {
  const notes = ref<MailThreadNote[]>([]);
  let token = 0; let alive = true;

  async function load(): Promise<void> {
    const key = threadKey.value; const mine = ++token;
    notes.value = [];
    if (!key) return;
    try {
      const list = await api.mail.threadNotes(key);
      if (alive && mine === token) notes.value = list;
    } catch {
      // Заметок нет или они недоступны — переписку это читать не мешает.
      if (alive && mine === token) notes.value = [];
    }
  }

  async function add(body: string): Promise<boolean> {
    const key = threadKey.value;
    if (!key) return false;
    try {
      const note = await api.mail.addThreadNote(key, body);
      if (alive && threadKey.value === key) notes.value = [...notes.value, note];
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('Не удалось сохранить заметку'));
      return false;
    }
  }

  async function remove(id: number): Promise<void> {
    try {
      await api.mail.removeThreadNote(id);
      notes.value = notes.value.filter((n) => n.id !== id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('Не удалось убрать заметку'));
    }
  }

  watch(threadKey, () => { void load(); }, { immediate: true });
  onBeforeUnmount(() => { alive = false; });
  return { notes, add, remove };
}
