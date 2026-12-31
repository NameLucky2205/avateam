<script setup lang="ts">
import FinanceLoadError from './FinanceLoadError.vue';
import PlanControl from './PlanControl.vue';
import { stateLabels, usePlanControl } from './PlanControl';
import { useFinanceLoad } from './use-finance-load';
// План владельца рядом с фактом из 1С — один экран на два плана:
//  • БДР (GitLab #208): факт — проводки управленческого учёта 1С:УНФ, статьи —
//    управленческий план счетов;
//  • «План денег» (решение владельца 07.11.2026 — планировать в Team ERP):
//    факт — движение денег из 1С, статьи — статьи ДДС.
// План вводится в ячейках и хранится в Team ERP; «Заполнить по прошлому году»
// кладёт факт прошлого года в пустые ячейки.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, type BdrArticle, type BdrReport, type BdrRow, type BdrSection, type BdrTotals } from '../api';
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { AlertTriangle, ChevronLeft, ChevronRight, Copy, Loader2, Plus, RefreshCw, X } from '@/components/icons';
import {
  BDR_MONTH_NAMES, cellValue, emptyRow, formatAmountForEdit, parseAmountInput, varianceTone, withPlanCell, type BdrMode,
} from './bdr-view';
import { formatNumber, t as tr, intlLocale } from '@/i18n';

const props = withDefaults(defineProps<{ kind?: 'bdr' | 'money' }>(), { kind: 'bdr' });
const emit = defineEmits<{ editing: [value: boolean] }>();
const KINDS = {
  bdr: {
    title: tr('БДР'), income: tr('Доходы'), expense: tr('Расходы'), total: tr('Прибыль'), addIncome: tr('Доход'), addExpense: tr('Расход'),
    factHint: tr('Обороты из 1С: проводки управленческого учёта'), search: tr('Статья или код счёта…'), loadingItems: tr('Загружаю план счетов из 1С…'),
    empty: tr('в 1С нет оборотов доходов и расходов'), refresh: tr('Заново спросить 1С об оборотах доходов и расходов за год. В 1С ничего не меняется.'),
  },
  money: {
    title: tr('План денег'), income: tr('Поступления'), expense: tr('Выплаты'), total: tr('Чистый поток'), addIncome: tr('Поступление'), addExpense: tr('Выплата'),
    factHint: tr('Движение денег из 1С по статьям ДДС, без переводов между своими счетами'), search: tr('Статья ДДС или папка…'),
    loadingItems: tr('Загружаю статьи ДДС из 1С…'), empty: tr('в 1С нет движения денег'),
    refresh: tr('Заново спросить 1С о движении денег за год. В 1С ничего не меняется.'),
  },
} as const;
const cfg = computed(() => KINDS[props.kind]);
const year = ref(new Date().getFullYear());
const mode = ref<BdrMode>('fact');
const { report, loading, refreshing, error, load, accessGuard, rejectIfDenied } = useFinanceLoad<BdrReport>(
  (fresh) => props.kind === 'money' ? api.finance.moneyPlan(year.value, fresh) : api.finance.bdr(year.value, fresh),
  tr('Не удалось загрузить БДР'),
  () => {
    adding.value = false;
    articles.value = null;
    articleQuery.value = '';
    articlesError.value = '';
  },
);
watch([year, () => props.kind], () => {
  adding.value = false;
  articles.value = null;
  articlesError.value = '';
  void load();
}, { flush: 'sync' });
onMounted(() => { void load(); });

const canEdit = computed(() => report.value?.canEdit !== false);
const canFill = computed(() => canEdit.value && report.value?.canFill !== false);
const MODES = computed((): Array<{ id: BdrMode; label: string; hint: string }> => [
  { id: 'fact', label: tr('Факт'), hint: cfg.value.factHint },
  { id: 'plan', label: tr('План'), hint: canEdit.value ? tr('Ваш план по статьям — вводится прямо в ячейках') : tr('План по статьям · только просмотр') },
  { id: 'variance', label: tr('Факт − план'), hint: tr('Факт минус план: зелёное — лучше плана, красное — хуже') },
]);

const nf = { format: (v: number) => formatNumber(v, { maximumFractionDigits: 2 }) };
function money(v: number | null): string {
  if (v === null) return '—';
  const s = nf.format(v);
  return mode.value === 'variance' && v > 0 ? `+${s}` : s;
}

const incomeRows = computed(() => report.value?.rows.filter((r) => r.section === 'income') ?? []);
const expenseRows = computed(() => report.value?.rows.filter((r) => r.section === 'expense') ?? []);
const loadedMonths = computed(() => new Set(report.value?.factMonths ?? []));
const incompleteFact = computed(() => !!report.value?.incompleteMonths?.length);

/** Ячейка строки; месяц, за который факта ещё нет, в «Факте» и «Факт − план» — прочерк. */
function rowCell(row: BdrRow, i: number): number | null {
  if (mode.value !== 'plan' && !loadedMonths.value.has(i + 1)) return null;
  return cellValue(row.fact[i] ?? 0, row.plan[i] ?? null, mode.value);
}
function rowYear(row: BdrRow): number | null {
  if (mode.value !== 'plan' && incompleteFact.value) return null;
  if (mode.value === 'variance') return sumPresent(row.plan.map((_, i) => rowCell(row, i)));
  const hasPlan = row.plan.some((v) => v !== null);
  return cellValue(row.factTotal, hasPlan ? row.planTotal : null, mode.value);
}
function sumPresent(values: Array<number | null>): number | null {
  const valid = values.filter((x): x is number => x !== null);
  return valid.length ? Math.round(valid.reduce((s, v) => s + v, 0) * 100) / 100 : null;
}
function varianceOf(t: BdrTotals, i: number): number | null {
  const r = report.value;
  if (!r) return null;
  const rows = t === r.profit ? r.rows : t === r.income ? incomeRows.value : expenseRows.value;
  return sumPresent(rows.map((row) => {
    const diff = rowCell(row, i);
    return diff !== null && t === r.profit && row.section === 'expense' ? -diff : diff;
  }));
}
const unplanned = computed(() => {
  const sumFor = (rows: BdrRow[]) => sumPresent(rows.flatMap((row) => row.fact.map((v, i) =>
    loadedMonths.value.has(i + 1) && row.plan[i] == null ? v : null))) ?? 0;
  return { income: sumFor(incomeRows.value), expense: sumFor(expenseRows.value) };
});
function totalCell(t: BdrTotals, i: number): number | null {
  if (mode.value !== 'plan' && !loadedMonths.value.has(i + 1)) return null;
  if (mode.value === 'variance') return varianceOf(t, i);
  return cellValue(t.fact[i] ?? 0, t.plan[i] ?? 0, mode.value);
}
function totalYear(t: BdrTotals): number | null {
  if (mode.value !== 'plan' && incompleteFact.value) return null;
  if (mode.value === 'variance') return sumPresent(t.fact.map((_, i) => varianceOf(t, i)));
  return cellValue(t.factTotal, t.planTotal, mode.value);
}
function toneClass(section: BdrSection | 'profit', v: number | null): string {
  if (mode.value !== 'variance') return '';
  const tone = varianceTone(section, v);
  return tone === 'good' ? 'text-[var(--tone-success-fg)]' : tone === 'bad' ? 'text-[var(--tone-danger-fg)]' : '';
}
function cellTitle(row: BdrRow, i: number): string {
  const plan = row.plan[i] ?? null;
  return tr('{v0} · {v1} {v2}: факт {v3}, план {v4}', { v0: row.title, v1: BDR_MONTH_NAMES[i] ? tr(BDR_MONTH_NAMES[i]!) : '', v2: year.value, v3: loadedMonths.value.has(i + 1) ? nf.format(row.fact[i] ?? 0) : tr('нет данных'), v4: plan === null ? tr('не задан') : nf.format(plan) });
}

const asOfLabel = computed(() => {
  const iso = report.value?.factAsOf;
  if (!iso) return tr('данных 1С за год ещё нет');
  const d = new Date(iso);
  const time = d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? tr('данные 1С на {v0}', { v0: time })
    : tr('данные 1С на {v0}, {v1}', { v0: d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' }), v1: time });
});

// ── ввод плана ──
const saving = ref(new Set<string>());
// Ответ по соседней ячейке перерисовывает всю таблицу, пока оператор ещё набирает сумму.
const drafts = ref(new Map<string, string>());
const focusedCell = ref<string | null>(null);
const filling = ref(false);
const controlled = computed(() => report.value?.planControl === true && mode.value === 'plan' && !loading.value && !refreshing.value && !error.value);
const editing = computed(() => filling.value || saving.value.size > 0 || drafts.value.size > 0);
const {
  months, pending, posting, error: controlError, allDraft, anyDraft, transition, reload: reloadControl,
} = usePlanControl(controlled, () => props.kind, year, report, editing, rejectIfDenied);
watch(() => editing.value || posting.value, (value) => emit('editing', value), { flush: 'sync' });
onBeforeUnmount(() => emit('editing', false));
const fillBlocked = computed(() => controlled.value && (!allDraft.value || pending.value));
const addBlocked = computed(() => controlled.value && (!anyDraft.value || posting.value));
const locked = (i: number) => controlled.value && (posting.value || months.value[i]?.state !== 'draft');
function monthStatus(i: number): string {
  const month = months.value[i];
  return month && month.state !== 'draft' ? tr(stateLabels[month.state]) : '';
}
watch([year, () => props.kind, mode, canEdit, loading, refreshing], () => {
  drafts.value.clear();
  focusedCell.value = null;
}, { flush: 'sync' });
const cellKey = (row: BdrRow, i: number) => `${props.kind}:${year.value}:${row.section}:${row.ref}:${i}`;
// Пока сохраняется соседняя ячейка, другой пользователь может закрыть месяц.
// Не выдаём незавершённый ввод в заблокированном поле за сохранённую сумму.
watch(months, (next, previous) => {
  if (!controlled.value || !report.value) return;
  for (const row of report.value.rows) {
    row.plan.forEach((_, i) => {
      const key = cellKey(row, i);
      const changed = next[i]?.revision !== previous[i]?.revision;
      if (locked(i) && focusedCell.value === key) focusedCell.value = null;
      if (drafts.value.size && (locked(i) || changed) && drafts.value.delete(key)) {
        toast.error(tr('{v0}, {v1} — ввод не сохранён. Проверьте статус месяца.', { v0: row.title, v1: BDR_MONTH_NAMES[i] ? tr(BDR_MONTH_NAMES[i]!) : '' }));
      }
    });
  }
});
function planText(v: number | null): string { return v === null ? '' : nf.format(v); }
function cellInputValue(row: BdrRow, i: number): string {
  const key = cellKey(row, i);
  const draft = drafts.value.get(key);
  if (draft !== undefined) return draft;
  const value = row.plan[i] ?? null;
  return focusedCell.value === key ? formatAmountForEdit(value) : planText(value);
}
function startEditCell(row: BdrRow, i: number, ev: FocusEvent): void {
  const key = cellKey(row, i);
  focusedCell.value = key;
  if (!drafts.value.has(key)) {
    const input = ev.target as HTMLInputElement;
    const raw = formatAmountForEdit(row.plan[i] ?? null);
    if (input.value !== raw) input.value = raw;
  }
}
function finishEditCell(row: BdrRow, i: number, ev: FocusEvent): void {
  const key = cellKey(row, i);
  drafts.value.delete(key);
  if (focusedCell.value === key) focusedCell.value = null;
  const liveRow = report.value?.rows.find((r) => r.section === row.section && r.ref === row.ref) ?? row;
  const input = ev.target as HTMLInputElement;
  const display = planText(liveRow.plan[i] ?? null);
  if (input.value !== display) input.value = display;
}

async function commitPlanCell(row: BdrRow, i: number, amount: number | null, input?: HTMLInputElement): Promise<boolean> {
  const before = row.plan[i] ?? null;
  const key = cellKey(row, i);
  if (!canEdit.value || locked(i) || amount === before || !report.value || saving.value.has(key) || filling.value || refreshing.value || loading.value) {
    if (input) input.value = planText(before);
    return false;
  }
  const current = accessGuard();
  const version = row.versions[i] ?? null;
  const revision = months.value[i]?.revision;
  const cell = { section: row.section, ref: row.ref, code: row.code, title: row.title, monthIndex: i };
  report.value = withPlanCell(report.value, { ...cell, amount });
  saving.value = new Set([...saving.value, key]);
  try {
    const saved = props.kind === 'money'
      ? await api.finance.saveMoneyPlan({ year: year.value, month: i + 1, version, revision, section: row.section, itemRef: row.ref, itemTitle: row.title, amount })
      : await api.finance.savePlan({ year: year.value, month: i + 1, version, revision, section: row.section, articleRef: row.ref, articleTitle: row.title, amount });
    if (current() && report.value) {
      report.value = withPlanCell(report.value, { ...cell, amount: saved.amount, version: saved.version });
      return true;
    }
    return false;
  } catch (e) {
    if (rejectIfDenied(e) || !current()) return false;
    if (report.value) report.value = withPlanCell(report.value, { ...cell, amount: before });
    if (input) input.value = planText(before);
    toast.error(`${row.title}, ${BDR_MONTH_NAMES[i] ? tr(BDR_MONTH_NAMES[i]!) : ''} ${year.value} — ${e instanceof Error ? e.message : tr('План не сохранён')}`);
    return false;
  } finally {
    saving.value = new Set([...saving.value].filter((k) => k !== key));
    if (current()) void reloadControl();
  }
}

async function restoreClearedCell(
  targetKind: 'bdr' | 'money',
  targetYear: number,
  section: BdrSection,
  ref: string,
  i: number,
  previousAmount: number,
): Promise<void> {
  if (props.kind !== targetKind || year.value !== targetYear || !report.value) return;
  const liveRow = report.value.rows.find((r) => r.section === section && r.ref === ref);
  if (!liveRow) return;
  if (!canEdit.value || locked(i)) {
    toast.error(tr('Не удалось отменить очистку — месяц недоступен для редактирования'));
    return;
  }
  const restored = await commitPlanCell(liveRow, i, previousAmount);
  if (restored) {
    toast.success(tr('Восстановлено: {v0}, {v1} {v2} — {v3}', { v0: liveRow.title, v1: BDR_MONTH_NAMES[i] ? tr(BDR_MONTH_NAMES[i]!) : '', v2: targetYear, v3: nf.format(previousAmount) }));
  }
}

async function savePlan(row: BdrRow, i: number, ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const before = row.plan[i] ?? null;
  const key = cellKey(row, i);
  drafts.value.delete(key);
  let amount: number | null;
  try { amount = parseAmountInput(input.value); } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Неверная сумма'));
    input.value = planText(before);
    return;
  }
  const targetKind = props.kind;
  const targetYear = year.value;
  const savedOk = await commitPlanCell(row, i, amount, input);
  // Защита от случайного обнуления ячейки по blur: даём 7 сек на мгновенный откат.
  if (savedOk && before !== null && amount === null) {
    toast.info(tr('Очищено: {v0}, {v1} {v2} (было {v3})', { v0: row.title, v1: BDR_MONTH_NAMES[i] ? tr(BDR_MONTH_NAMES[i]!) : '', v2: targetYear, v3: nf.format(before) }), {
      duration: 7000,
      action: {
        label: tr('Отменить'),
        onClick: () => { void restoreClearedCell(targetKind, targetYear, row.section, row.ref, i, before); },
      },
    });
  }
}
function resetInput(row: BdrRow, i: number, ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const key = cellKey(row, i);
  drafts.value.delete(key);
  if (focusedCell.value === key) focusedCell.value = null;
  input.value = planText(row.plan[i] ?? null);
  input.blur();
}

// ── добавить статью (из плана счетов 1С) ──
const adding = ref(false);
const addSection = ref<BdrSection>('expense');
const articles = ref<BdrArticle[] | null>(null);
const loadingArticles = ref(false);
const articleQuery = ref('');
const articlesError = ref('');
let articleRequest = 0;
watch([loading, refreshing], ([busy, fresh]) => {
  if (busy || fresh) adding.value = false;
  if (fresh) {
    articles.value = null;
    articlesError.value = '';
    articleRequest++;
  }
}, { flush: 'sync' });
async function openAdd(): Promise<void> {
  if (!canEdit.value || addBlocked.value || refreshing.value || loading.value || filling.value) return;
  articlesError.value = '';
  adding.value = true;
  if (articles.value) return;
  const request = ++articleRequest;
  const current = accessGuard();
  loadingArticles.value = true;
  try {
    const response = props.kind === 'money' ? await api.finance.moneyPlanItems() : await api.finance.bdrArticles();
    if (!current() || request !== articleRequest) return;
    if (response.configured === false) {
      articles.value = null;
      articlesError.value = response.message || tr('Подключение к 1С не настроено');
      return;
    }
    articles.value = 'items' in response ? response.items : response.articles;
  } catch (e) {
    if (rejectIfDenied(e) || !current() || request !== articleRequest) return;
    articlesError.value = e instanceof Error ? e.message : tr('Статьи из 1С не загрузились');
  } finally {
    if (request === articleRequest) loadingArticles.value = false;
  }
}
const foundArticles = computed(() => {
  const q = articleQuery.value.trim().toLowerCase();
  const present = new Set(report.value?.rows.filter((r) => r.section === addSection.value).map((r) => r.ref) ?? []);
  return (articles.value ?? [])
    .filter((a) => !present.has(a.ref))
    .filter((a) => !q || a.title.toLowerCase().includes(q) || a.code.toLowerCase().includes(q))
    .slice(0, 50);
});
// ── заполнить по прошлому году ──
async function fillFromPrevious(): Promise<void> {
  if (!canFill.value || fillBlocked.value || filling.value || saving.value.size || loading.value || refreshing.value) return;
  const targetYear = year.value;
  const confirmed = await confirmAction(
    tr('Заполнить план {v0} года по факту {v1} года?', { v0: targetYear, v1: targetYear - 1 }),
    {
      effect: tr('Пустые ячейки плана «{v0}» за {v1} год будут массово заполнены значениями факта за {v2} год.', { v0: cfg.value.title, v1: targetYear, v2: targetYear - 1 }),
      scope: tr('Только пустые ячейки плана за {v0} год. Уже введённые суммы не изменятся.', { v0: targetYear }),
      undo: tr('Автоматического отката нет — заполненные значения можно изменить или очистить вручную.'),
    },
    { confirmLabel: tr('Заполнить по {v0}', { v0: targetYear - 1 }) },
  );
  if (!confirmed || year.value !== targetYear) return;
  if (!canFill.value || fillBlocked.value || filling.value || saving.value.size || loading.value || refreshing.value) return;
  filling.value = true;
  const current = accessGuard();
  try {
    const revisions = controlled.value ? months.value.map((m) => m.revision) : undefined;
    const r = await api.finance.fillPlan(props.kind, year.value, revisions);
    if (!current()) return;
    if (r.error) { toast.error(tr('План не заполнен. {v0}', { v0: r.error })); void reloadControl(); return; }
    if (r.filled > 0) toast.success(tr('Заполнено ячеек: {v0} — по факту {v1} года', { v0: r.filled, v1: year.value - 1 }));
    else toast.info(tr('Пустых ячеек с фактом {v0} года нет', { v0: year.value - 1 }));
    await load();
  } catch (e) {
    if (rejectIfDenied(e) || !current()) return;
    toast.error(e instanceof Error ? e.message : tr('План не заполнен'));
    void reloadControl();
  } finally {
    filling.value = false;
  }
}

function addArticle(a: BdrArticle): void {
  if (!report.value || addBlocked.value || !canEdit.value) return;
  report.value = { ...report.value, rows: [...report.value.rows, emptyRow(addSection.value, a.ref, a.code, a.title)] };
  toast.success(tr('Статья «{v0}» добавлена — введите план по месяцам', { v0: a.title }));
  adding.value = false;
  articleQuery.value = '';
}
</script>

<template>
  <div>
    <!-- шапка отчёта -->
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <div class="inline-flex items-center rounded-lg border border-border bg-surface-card">
        <Button type="button" variant="ghost" size="icon-sm" class="rounded-r-none" :disabled="year <= 2000" :aria-label="tr('Предыдущий год')" @click="year--">
          <ChevronLeft class="size-4" />
        </Button>
        <span class="px-1.5 text-sm font-semibold tabular-nums">{{ cfg.title }} {{ year }}</span>
        <Button type="button" variant="ghost" size="icon-sm" class="rounded-l-none" :disabled="year >= 2100" :aria-label="tr('Следующий год')" @click="year++">
          <ChevronRight class="size-4" />
        </Button>
      </div>
      <div class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5" role="tablist" :aria-label="tr('Что показать')">
        <Button
          v-for="m in MODES" :key="m.id" type="button" role="tab"
          variant="ghost" size="xs" :selected="mode === m.id" :aria-selected="mode === m.id" :title="m.hint"
          :disabled="posting" @click="mode = m.id"
        >{{ m.label }}</Button>
      </div>
      <span class="text-xs text-muted-foreground">{{ asOfLabel }}</span>
      <span class="flex-1"></span>
      <Button
        v-if="mode === 'plan' && report && canFill" type="button" variant="outline" size="sm"
        :disabled="fillBlocked || filling || loading || refreshing || saving.size > 0 || year <= 2000"
        :title="tr('Факт {v0} года — в пустые ячейки плана; то, что уже введено, не меняется', { v0: year - 1 })"
        @click="fillFromPrevious"
      ><Loader2 v-if="filling" class="size-4 animate-spin" /><Copy v-else class="size-4" /> {{ tr('Заполнить по') }} {{ year - 1 }}</Button>
      <Button
        v-if="mode === 'plan' && report && canEdit" type="button" variant="outline" size="sm"
        :disabled="addBlocked || refreshing || loading || filling" @click="openAdd"
      ><Plus class="size-4" /> {{ tr('Добавить статью') }}</Button>
      <Button
        type="button" variant="default" size="sm"
        :disabled="posting || refreshing || loading || filling || saving.size > 0"
        :title="cfg.refresh"
        @click="load(true)"
      >
        <Loader2 v-if="refreshing" class="size-4 animate-spin" />
        <RefreshCw v-else class="size-4" /> {{ tr('Обновить из 1С') }} </Button>
    </div>

    <!-- добавить статью -->
    <section v-if="adding" class="mb-3 rounded-card border border-border bg-card p-3 shadow-card" :aria-label="tr('Добавить статью')">
      <div class="mb-2 flex items-center gap-2">
        <div class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5">
          <Button
            v-for="s in (['income', 'expense'] as const)" :key="s" type="button"
            variant="ghost" size="xs" :selected="addSection === s" :aria-pressed="addSection === s"
            @click="addSection = s"
          >{{ s === 'income' ? cfg.addIncome : cfg.addExpense }}</Button>
        </div>
        <input
          v-model="articleQuery" type="search" :placeholder="cfg.search"
          class="min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
          :aria-label="tr('Найти статью')"
        >
        <Button type="button" variant="ghost" size="icon-sm" :aria-label="tr('Закрыть')" @click="adding = false">
          <X class="size-4" />
        </Button>
      </div>
      <p v-if="articlesError" class="text-sm text-[var(--tone-warning-fg)]" role="status">{{ articlesError }}</p>
      <p v-else-if="loadingArticles || !articles" class="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ cfg.loadingItems }}
      </p>
      <ul v-else class="max-h-60 overflow-y-auto">
        <li v-for="a in foundArticles" :key="a.ref">
          <Button type="button" variant="ghost" size="sm" class="h-auto w-full justify-start gap-2 px-2 py-1 text-left text-sm font-normal" @click="addArticle(a)">
            <span class="shrink-0 truncate tabular-nums text-muted-foreground" :class="kind === 'money' ? 'w-32' : 'w-14'">{{ a.code }}</span>
            <span class="min-w-0 flex-1 truncate">{{ a.title }}</span>
          </Button>
        </li>
        <li v-if="foundArticles.length === 0" class="px-2 py-1 text-sm text-muted-foreground">{{ tr('Ничего не найдено') }}</li>
      </ul>
    </section>

    <div v-if="loading" class="grid place-items-center py-20 text-muted-foreground">
      <Loader2 class="size-6 animate-spin" />
    </div>
    <FinanceLoadError v-else-if="error" :error="error" />
    <template v-else-if="report">
      <PlanControl
        v-if="controlled" :months="months" :report="report" :income="cfg.income" :expense="cfg.expense"
        :busy="editing" :pending="pending" :error="controlError" :fill-blocked="canFill && months.length > 0 && !allDraft"
        @transition="transition" @retry="load()"
      />
      <p v-if="mode === 'plan' && !canEdit" class="mb-3 text-sm text-muted-foreground">{{ tr('Ячейки плана доступны только для просмотра.') }}</p>
      <div v-if="mode === 'variance'" class="mb-3 text-sm text-muted-foreground"> {{ tr('Сравнение только за полученные месяцы и по ячейкам с планом.') }} <template v-if="!incompleteFact">{{ tr('Без плана —') }} {{ cfg.income.toLowerCase() }} {{ nf.format(unplanned.income) }}, {{ cfg.expense.toLowerCase() }} {{ nf.format(unplanned.expense) }}.</template> {{ tr('План за год по разделу «') }}{{ cfg.income }}» {{ nf.format(report.income.planTotal) }}.
        <template v-if="report.factMonths.length && !report.factError"> {{ tr('Осталось до цели') }} {{ nf.format(Math.max(0, report.income.planTotal - report.income.factTotal)) }}.
        </template>
      </div>
      <div
        v-if="report.factError"
        class="mb-3 flex items-start gap-2 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3 text-sm text-[var(--tone-warning-fg)]"
      >
        <AlertTriangle class="mt-0.5 size-4 shrink-0" /> {{ report.factError }}
      </div>
      <div
        v-if="report.rows.length === 0"
        class="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground"
      >
        <template v-if="incompleteFact">{{ tr('За') }} {{ year }} {{ tr('год нет подтверждённых оборотов, и план не введён.') }}</template>
        <template v-else>{{ tr('За') }} {{ year }} {{ tr('год') }} {{ cfg.empty }}{{ tr(', и план не введён.') }}</template>
        <template v-if="canEdit && !addBlocked"> {{ tr('Включите режим «План» и добавьте статью') }}<span v-if="canFill && !fillBlocked && year > 2000"> {{ tr('или заполните план по') }} {{ year - 1 }} {{ tr('году') }}</span>.
        </template>
      </div>
      <div v-else class="max-h-[70vh] overflow-auto rounded-card border border-border bg-card shadow-card">
        <table class="w-full min-w-[1100px] border-collapse text-xs tabular-nums">
          <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
            <tr class="border-b border-border text-muted-foreground">
              <th class="sticky left-0 z-30 bg-surface-card px-3 py-2 text-left font-medium">{{ tr('Статья') }}</th>
              <th v-for="(m, i) in BDR_MONTH_NAMES" :key="m" class="px-2 py-2 text-right font-medium" :class="mode !== 'plan' && !loadedMonths.has(i + 1) ? 'opacity-50' : ''">
                {{ tr(m) }}
                <span v-if="monthStatus(i)" class="block text-xs">{{ monthStatus(i) }}</span>
              </th>
              <th class="px-3 py-2 text-right font-semibold text-foreground">{{ mode === 'variance' ? tr('Период') : tr('Год') }}</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="block in ([['income', cfg.income, incomeRows, report.income], ['expense', cfg.expense, expenseRows, report.expense]] as const)" :key="block[0]">
              <tr class="bg-muted/40">
                <td :colspan="14" class="sticky left-0 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide" :class="block[0] === 'income' ? 'text-[var(--tone-success-fg)]' : 'text-[var(--tone-danger-fg)]'">{{ block[1] }}</td>
              </tr>
              <tr v-for="row in block[2]" :key="row.ref || `none:${row.title}`" class="border-b border-border/60 hover:bg-muted/30">
                <td class="sticky left-0 z-10 max-w-[260px] truncate bg-card px-3 py-1 text-sm" :title="`${row.code} ${row.title}`">
                  <span v-if="row.code" class="mr-1 text-muted-foreground">{{ row.code }}</span>{{ row.title }}
                </td>
                <td v-for="(m, i) in BDR_MONTH_NAMES" :key="m" class="px-1 py-0.5 text-right" :title="cellTitle(row, i)">
                  <input
                    v-if="mode === 'plan' && canEdit && row.ref"
                    :disabled="locked(i) || saving.has(cellKey(row, i)) || filling || refreshing"
                    :value="cellInputValue(row, i)" inputmode="decimal"
                    @focus="startEditCell(row, i, $event)"
                    @input="drafts.set(cellKey(row, i), ($event.target as HTMLInputElement).value)"
                    @blur="finishEditCell(row, i, $event)"
                    class="w-full min-w-[72px] rounded border border-transparent bg-transparent px-1 py-0.5 text-right hover:border-border focus:border-primary focus:outline-none"
                    :class="saving.has(cellKey(row, i)) ? 'opacity-50' : locked(i) ? 'cursor-not-allowed bg-muted' : ''"
                    :aria-label="tr('План: {v0}, {v1} {v2}', { v0: row.title, v1: tr(m), v2: year })"
                    @change="savePlan(row, i, $event)" @keydown.enter="($event.target as HTMLInputElement).blur()"
                    @keydown.esc="resetInput(row, i, $event)"
                  >
                  <span v-else class="px-1" :class="[toneClass(row.section, rowCell(row, i)), rowCell(row, i) === null ? 'text-muted-foreground/50' : '']">{{ money(rowCell(row, i)) }}</span>
                </td>
                <td class="px-3 py-1 text-right font-medium" :class="toneClass(row.section, rowYear(row))">{{ money(rowYear(row)) }}</td>
              </tr>
              <tr class="border-b border-border font-semibold">
                <td class="sticky left-0 z-10 bg-card px-3 py-1.5 text-sm">{{ tr('Итого') }} {{ block[1].toLowerCase() }}</td>
                <td v-for="(m, i) in BDR_MONTH_NAMES" :key="m" class="px-2 py-1.5 text-right" :class="toneClass(block[0], totalCell(block[3], i))">{{ money(totalCell(block[3], i)) }}</td>
                <td class="px-3 py-1.5 text-right" :class="toneClass(block[0], totalYear(block[3]))">{{ money(totalYear(block[3])) }}</td>
              </tr>
            </template>
            <tr class="bg-muted/60 text-sm font-bold">
              <td class="sticky left-0 z-10 bg-muted px-3 py-2">{{ cfg.total }}</td>
              <td v-for="(m, i) in BDR_MONTH_NAMES" :key="m" class="px-2 py-2 text-right" :class="toneClass('profit', totalCell(report.profit, i))">{{ money(totalCell(report.profit, i)) }}</td>
              <td class="px-3 py-2 text-right" :class="toneClass('profit', totalYear(report.profit))">{{ money(totalYear(report.profit)) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="kind === 'money'" class="mt-2 text-[11px] text-muted-foreground"> {{ tr('Факт — движение денег из 1С:УНФ по статьям ДДС (как во вкладке «Деньги · УНФ»), без переводов между своими счетами и без плановых сценариев 1С. План вводится здесь и хранится в Team ERP; «Календарь» берёт его вместо оценки по прошлым месяцам. Строку «Без статьи» спланировать нельзя: у неё нет статьи в 1С.') }} </p>
      <p v-else class="mt-2 text-[11px] text-muted-foreground"> {{ tr('Факт — проводки управленческого учёта 1С:УНФ по начислению, статьи — управленческий план счетов. Затрата видна, как только документ проведён и она легла на 20, 25, 26 или расходный субсчёт 90 и 91; закрытие месяца переносит её между счетами, а итог не меняет. План вводится здесь и хранится в Team ERP.') }} </p>
    </template>
  </div>
</template>
