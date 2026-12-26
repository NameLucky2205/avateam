// Окно «Отклонить»: кого отклоняем, на какие задачи прогона есть право, отправка.
import { computed, ref, type Ref } from 'vue';
import { api, type IntakeItem } from '../api';
import { toast } from '@/components/ui/sonner';
import type { RejectSubmit } from './DevIntakeRejectDialog.vue';
import { t, tp } from '@/i18n';

/** Проверка права на задачи прогона: пока её нет, окно их не обещает. */
export type RunCheck = 'none' | 'loading' | 'ready' | 'error';

export function useIntakeReject(opts: {
  keyOf: (item: IntakeItem) => string;
  /** Перечитать список после отклонения. */
  changed: () => Promise<void>;
}) {
  const target = ref<IntakeItem | null>(null);
  const rest = ref<IntakeItem[]>([]);
  const wholeRun = ref(false);
  const submitting = ref(false);
  const check = ref<RunCheck>('none');
  const allowed: Ref<ReadonlySet<number>> = ref(new Set());

  /** Вся пачка, о которой спрашивали сервер: «Отклонить все» проверяет и первую задачу. */
  const asked = computed(() => (wholeRun.value && target.value ? [target.value, ...rest.value] : rest.value));
  const permitted = computed(() => asked.value.filter((i) => allowed.value.has(i.id)));
  const deniedCount = computed(() => (check.value === 'ready' ? asked.value.length - permitted.value.length : 0));

  let seq = 0;
  async function runCheck(): Promise<void> {
    const mine = ++seq;
    allowed.value = new Set();
    if (asked.value.length === 0) { check.value = 'none'; return; }
    check.value = 'loading';
    try {
      const res = await api.devIntake.rejectCheck(asked.value.map((i) => i.id));
      if (mine !== seq) return;
      allowed.value = new Set(res.allowedIds);
      check.value = 'ready';
    } catch {
      if (mine === seq) check.value = 'error';
    }
  }

  function open(item: IntakeItem, mates: IntakeItem[], whole = false): void {
    target.value = item;
    rest.value = mates;
    wholeRun.value = whole;
    void runCheck();
  }
  function close(): void {
    if (submitting.value) return;
    seq += 1;
    target.value = null;
  }

  async function submit(payload: RejectSubmit): Promise<void> {
    const first = target.value;
    if (!first || submitting.value) return;
    const list = wholeRun.value ? [...permitted.value] : payload.alsoRest ? [first, ...permitted.value] : [first];
    if (list.length === 0) return;
    submitting.value = true;
    let done = 0;
    let told = false;
    const gitlabFailed: string[] = [];
    const failed: string[] = [];
    const body = {
      reasonKey: payload.reasonKey,
      ...(payload.note ? { note: payload.note } : {}),
      closeGitlab: payload.closeGitlab,
      notifyAuthor: payload.notifyAuthor,
    };
    try {
      for (const item of list) {
        try {
          const res = await api.devIntake.reject(item.id, body);
          done += 1;
          told ||= res.authorNotified;
          if (payload.closeGitlab && item.gitIssueIid != null && !res.gitlabSync.synced) gitlabFailed.push(res.gitlabSync.note);
        } catch (e) {
          failed.push(`${opts.keyOf(item)}: ${e instanceof Error ? e.message : t('ошибка')}`);
        }
      }
      if (done > 0) {
        const what = done === 1 && list.length === 1
          ? t('Задача {v0} отклонена', { v0: opts.keyOf(list[0]!) })
          : t('Отклонено: {v0} {v1}', { v0: done, v1: tp(done, ['задача', 'задачи', 'задач'], ['task', 'tasks']) });
        toast.success(told ? t('{v0}, автору сообщили', { v0: what }) : what);
      }
      // Отклонение в ERP от GitLab не зависит, но молчать о незакрытой задаче нельзя.
      if (gitlabFailed.length > 0) {
        toast.info(gitlabFailed.length === 1
          ? t('В GitLab задача не закрыта: {v0}', { v0: gitlabFailed[0] })
          : t('В GitLab не закрыто: {v0}. {v1}', { v0: gitlabFailed.length, v1: gitlabFailed[0] }));
      }
      if (failed.length > 0) toast.error(t('Не удалось отклонить {v0}: {v1}', { v0: failed.length, v1: failed.slice(0, 3).join('; ') }));
      if (done > 0) {
        target.value = null;
        await opts.changed();
      }
    } finally {
      submitting.value = false;
    }
  }

  return { target, rest, wholeRun, submitting, check, permitted, deniedCount, open, close, runCheck, submit };
}
