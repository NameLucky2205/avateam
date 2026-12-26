// «Вернуть» из отклонённых: одну задачу, выбранные или все задачи агента.
import { ref } from 'vue';
import { api, type IntakeItem } from '../api';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { plural } from './intake-rows';

export function useIntakeRestore(opts: {
  keyOf: (item: IntakeItem) => string;
  changed: () => Promise<void>;
}) {
  const restoring = ref(false);

  async function restore(items: readonly IntakeItem[]): Promise<void> {
    const list = [...items];
    if (list.length === 0 || restoring.value) return;
    restoring.value = true;
    let done = 0;
    const gitlabFailed: string[] = [];
    const failed: string[] = [];
    try {
      const n = list.length;
      if (n > 1 && !(await confirmAction(`Вернуть в «Разбор» ${n} ${plural(n, 'задачу', 'задачи', 'задач')}?`, {
        effect: 'Задачи снова будут ждать разбора с прежним статусом. Те, что ERP закрыла в GitLab, откроются и там, если есть доступ.',
        scope: 'Только эти задачи. Авторы получат уведомление, причины останутся в истории.',
        undo: 'Отклоните задачи ещё раз из «Разбора».',
      }, { confirmLabel: 'Вернуть' }))) return;
      for (const item of list) {
        try {
          const res = await api.devIntake.restore(item.id);
          done += 1;
          if (res.gitlabSync && !res.gitlabSync.synced) gitlabFailed.push(res.gitlabSync.note);
        } catch (e) {
          failed.push(`${opts.keyOf(item)}: ${e instanceof Error ? e.message : 'ошибка'}`);
        }
      }
      if (done > 0) {
        toast.success(n === 1
          ? `Задача ${opts.keyOf(list[0]!)} снова в «Разборе»`
          : `Возвращено в «Разбор»: ${done} ${plural(done, 'задача', 'задачи', 'задач')}`);
      }
      if (gitlabFailed.length > 0) {
        toast.info(gitlabFailed.length === 1
          ? `В GitLab задача не открыта: ${gitlabFailed[0]}`
          : `В GitLab не открыто: ${gitlabFailed.length}. ${gitlabFailed[0]}`);
      }
      if (failed.length > 0) toast.error(`Не удалось вернуть ${failed.length}: ${failed.slice(0, 3).join('; ')}`);
      if (done > 0) await opts.changed();
    } finally {
      restoring.value = false;
    }
  }

  return { restoring, restore };
}
