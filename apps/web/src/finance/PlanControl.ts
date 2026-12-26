import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { api, type BdrReport, type PlanControlAction, type PlanControlCommand, type PlanControlMonth, type PlanControlReport } from '../api';
import { i18n, t } from '@/i18n';

export const stateLabels: Record<PlanControlMonth['state'], string> = {
  draft: i18n('Черновик'), submitted: i18n('На согласовании'), approved: i18n('Утверждён'), closed: i18n('Закрыт'), reopening: i18n('Запрошено открытие'),
};

export function needsReason(action: PlanControlAction): boolean {
  return action !== 'submit' && action !== 'approve';
}

// Итоги могут не измениться после правок в нескольких строках. Сверяем
// каждую заполненную ячейку, включая явно введённые нули, по версии записи.
export function matchesMonth(report: BdrReport, month: PlanControlMonth): boolean {
  const i = month.month - 1;
  const versions = new Map(month.versions.map((v) => [`${v.section}:${v.ref}`, v.version]));
  if (month.cells !== versions.size || versions.size !== month.versions.length) return false;
  for (const row of report.rows) {
    if (row.plan[i] == null) continue;
    const key = `${row.section}:${row.ref}`;
    if (!row.versions[i] || versions.get(key) !== row.versions[i]) return false;
    versions.delete(key);
  }
  return !versions.size;
}

export function usePlanControl(
  enabled: Readonly<Ref<boolean>>,
  kind: () => PlanControlReport['kind'],
  year: Ref<number>,
  report: Ref<BdrReport | null>,
  busy: Readonly<Ref<boolean>>,
  rejectIfDenied: (error: unknown) => boolean,
) {
  const months = shallowRef<PlanControlMonth[]>([]);
  const pending = ref(false);
  const posting = ref(false);
  const error = ref('');
  let generation = 0;
  onScopeDispose(() => { generation++; });

  async function sync(command?: PlanControlCommand): Promise<void> {
    if (!enabled.value || posting.value) return;
    const seq = ++generation;
    pending.value = true;
    posting.value = !!command;
    error.value = '';
    try {
      const result = command
        ? await api.finance.changePlanControl(command)
        : await api.finance.planControl(kind(), year.value);
      if (seq !== generation) return;
      const ordered = [...result.months].sort((a, b) => a.month - b.month);
      if (result.kind !== kind() || result.year !== year.value || report.value?.year !== result.year ||
        ordered.length !== 12 || ordered.some((m, i) => m.month !== i + 1 || !Array.isArray(m.versions))) {
        throw new Error(t('Не удалось сверить месяцы плана с отчётом.'));
      }
      months.value = ordered;
    } catch (e) {
      if (seq !== generation || rejectIfDenied(e)) return;
      months.value = [];
      error.value = e instanceof Error ? e.message : t('Не удалось получить статус плана.');
    } finally {
      if (seq === generation) {
        posting.value = false;
        pending.value = false;
      }
    }
  }

  watch([enabled, kind, year], () => {
    generation++;
    months.value = [];
    pending.value = posting.value = false;
    error.value = '';
    if (enabled.value) void sync();
  }, { flush: 'sync', immediate: true });

  const allDraft = computed(() => months.value.length === 12 && months.value.every((m) => m.state === 'draft'));
  const anyDraft = computed(() => months.value.some((m) => m.state === 'draft'));
  function transition(target: PlanControlMonth, action: PlanControlAction, reason: string): void {
    if (busy.value || pending.value || months.value[target.month - 1] !== target ||
      !target.actions.includes(action) || !report.value || !matchesMonth(report.value, target)) return;
    const trimmed = reason.trim();
    if ((needsReason(action) && !trimmed) || trimmed.length > 500) return;
    void sync({ kind: kind(), year: year.value, month: target.month, action, version: target.version, token: target.token, reason: trimmed });
  }

  return { months, pending, posting, error, allDraft, anyDraft, transition, reload: () => sync() };
}
