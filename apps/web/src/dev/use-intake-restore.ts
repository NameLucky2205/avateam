// «Вернуть» из отклонённых: одну задачу, выбранные или все задачи агента.
import { ref } from 'vue';
import { api, type IntakeItem } from '../api';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { t, tp } from '@/i18n';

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
      if (n > 1 && !(await confirmAction(t('Вернуть в «Разбор» {v0} {v1}?', { v0: n, v1: tp(n, ['задачу', 'задачи', 'задач'], ['task', 'tasks']) }), {
        effect: t('Задачи снова будут ждать разбора с прежним статусом. Те, что ERP закрыла в GitLab, откроются и там, если есть доступ.'),
        scope: t('Только эти задачи. Авторы получат уведомление, причины останутся в истории.'),
        undo: t('Отклоните задачи ещё раз из «Разбора».'),
      }, { confirmLabel: t('Вернуть') }))) return;
      for (const item of list) {
        try {
          const res = await api.devIntake.restore(item.id);
          done += 1;
          if (res.gitlabSync && !res.gitlabSync.synced) gitlabFailed.push(res.gitlabSync.note);
        } catch (e) {
          failed.push(`${opts.keyOf(item)}: ${e instanceof Error ? e.message : t('ошибка')}`);
        }
      }
      if (done > 0) {
        toast.success(n === 1
          ? t('Задача {v0} снова в «Разборе»', { v0: opts.keyOf(list[0]!) })
          : t('Возвращено в «Разбор»: {v0} {v1}', { v0: done, v1: tp(done, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }));
      }
      if (gitlabFailed.length > 0) {
        toast.info(gitlabFailed.length === 1
          ? t('В GitLab задача не открыта: {v0}', { v0: gitlabFailed[0] })
          : t('В GitLab не открыто: {v0}. {v1}', { v0: gitlabFailed.length, v1: gitlabFailed[0] }));
      }
      if (failed.length > 0) toast.error(t('Не удалось вернуть {v0}: {v1}', { v0: failed.length, v1: failed.slice(0, 3).join('; ') }));
      if (done > 0) await opts.changed();
    } finally {
      restoring.value = false;
    }
  }

  return { restoring, restore };
}
