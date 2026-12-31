<script setup lang="ts">
import FinanceLoadError from './FinanceLoadError.vue';
import { useFinanceLoad } from './use-finance-load';
// Деньги из 1С:УНФ: остатки по счетам и
// кассам и движение за период по статьям ДДС или по контрагентам; строка и
// ячейка раскрываются до платежей.
import { computed, defineAsyncComponent, onMounted, reactive, ref, watch } from 'vue';
import { api, type MoneyCut, type MoneyDetailsQuery, type MoneyReport, type MoneyRow, type MoneySection, type MoneySource } from '../api';
import { AlertTriangle, Loader2, RefreshCw } from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  columnLabel, isMonthKey, monthKeyOf, monthTitle, periodLabel, periodLength, presetPeriod, staleHint, type Period, type PeriodPreset,
} from './money-view';
import { formatNumber, t, intlLocale } from '@/i18n';

const MoneyPayments = defineAsyncComponent(() => import('./MoneyPayments.vue'));
const emit = defineEmits<{ 'open-record': [id: number] }>();

const PRESETS: Array<{ id: PeriodPreset; label: string }> = [
  { id: 'year', label: t('Этот год') }, { id: 'last12', label: t('12 месяцев') }, { id: 'prevYear', label: t('Прошлый год') },
];
// «По оплате» — кассовый метод 1С: то, что 1С при оплате относит к доходам и расходам, по статьям ДДС.
const SOURCES: Array<{ id: MoneySource; label: string; hint: string }> = [
  { id: 'money', label: t('Движение денег'), hint: t('Все поступления и выплаты по счетам и кассам') },
  { id: 'cash', label: t('Доходы и расходы по оплате'), hint: t('Кассовый метод 1С: доходы и расходы в день оплаты, по статьям') },
];
const CUTS: Array<{ id: MoneyCut; label: string; hint: string }> = [
  { id: 'item', label: t('По статьям'), hint: t('Статьи движения денег из 1С') },
  { id: 'party', label: t('По контрагентам'), hint: t('От кого получили и кому заплатили: контрагенты, сотрудники, налоги') },
];
/** Длинный список контрагентов сворачиваем: крупные сверху, остальные — по кнопке. */
const ROWS_SHOWN = 25;

const preset = ref<PeriodPreset | null>('year');
const period = ref<Period>(presetPeriod('year', new Date()));
const draft = reactive<Period>({ ...period.value });
const cut = ref<MoneyCut>('item');
const source = ref<MoneySource>('money');
const byPayment = computed(() => source.value === 'cash');
const expanded = ref(new Set<MoneySection>());
const detail = ref<{ query: MoneyDetailsQuery; title: string; subtitle: string } | null>(null);
const { report, loading, refreshing, error, load } = useFinanceLoad<MoneyReport>(
  (fresh) => api.finance.money({ ...period.value, by: byPayment.value ? 'item' : cut.value, source: source.value }, fresh),
  t('Не удалось загрузить деньги из 1С'),
  () => { detail.value = null; expanded.value = new Set(); },
);
watch([period, cut, source], () => { expanded.value = new Set(); void load(); });
onMounted(() => { void load(); });

function choosePreset(p: PeriodPreset): void {
  preset.value = p;
  period.value = presetPeriod(p, new Date());
  Object.assign(draft, period.value);
}
const draftLength = computed(() => periodLength(draft));
const draftError = computed(() => {
  if (!isMonthKey(draft.from) || !isMonthKey(draft.to)) return t('Месяц — в виде ГГГГ-ММ');
  if (draftLength.value === 0) return t('Конец периода раньше начала');
  return draftLength.value > 24 ? t('Не больше 24 месяцев') : '';
});
function applyDraft(): void {
  if (draftError.value || (draft.from === period.value.from && draft.to === period.value.to)) return;
  preset.value = null;
  period.value = { ...draft };
}

const money = (v: number | null) => (v === null ? '—' : formatNumber(v, { maximumFractionDigits: 2 }));
const loaded = computed(() => new Set(report.value?.months ?? []));
const columns = computed(() => report.value?.columns ?? []);
const cell = (values: Array<number | null>, i: number) => loaded.value.has(columns.value[i] ?? '') ? values[i] ?? null : null;
const sum = (values: Array<number | null>) => values.reduce<number | null>((s, v) => s === null || v === null ? null : s + v, 0);
const todayKey = monthKeyOf(new Date());

const BLOCKS: Array<{ section: MoneySection; title: string; tone: string }> = [
  { section: 'income', title: t('Поступления'), tone: 'text-[var(--tone-success-fg)]' },
  { section: 'outcome', title: t('Выплаты'), tone: 'text-[var(--tone-danger-fg)]' },
];
const rowsOf = (section: MoneySection): MoneyRow[] => report.value?.rows.filter((r) => r.section === section) ?? [];
const shownRows = (section: MoneySection): MoneyRow[] =>
  (expanded.value.has(section) ? rowsOf(section) : rowsOf(section).slice(0, ROWS_SHOWN));
const totalsOf = (section: MoneySection) => (section === 'income' ? report.value?.income ?? [] : report.value?.outcome ?? []);
const transferRows = computed(() => rowsOf('transfer'));
function expand(section: MoneySection): void { expanded.value = new Set([...expanded.value, section]); }

const SECTION_NAME: Record<MoneySection, string> = { income: t('поступления'), outcome: t('выплаты'), transfer: t('переводы между своими счетами') };
function paymentLabel(row: MoneyRow, month: string | null, i: number): string {
  const when = month ? monthTitle(month) : periodLabel(period.value);
  const amount = money(month ? cell(row.byMonth, i) : row.total);
  return t('Платежи — {v0}, {v1}, {v2} ₽', { v0: row.title, v1: when, v2: amount });
}
function openDetails(row: MoneyRow, month: string | null): void {
  // По оплате 1С отдаёт только обороты по статьям — до платежа не раскрыть.
  if (byPayment.value || (month ? cell(row.byMonth, columns.value.indexOf(month)) === null : row.total === null)) return;
  detail.value = {
    query: { ...period.value, by: cut.value, section: row.section, ref: row.ref, catalog: row.catalog, month },
    title: row.title,
    subtitle: [SECTION_NAME[row.section], month ? monthTitle(month) : periodLabel(period.value), row.group].filter(Boolean).join(' · '),
  };
}

const asOfLabel = computed(() => {
  const iso = report.value?.asOf;
  if (!iso) return t('данных 1С за период ещё нет');
  const d = new Date(iso);
  const time = d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? t('данные 1С на {v0}', { v0: time })
    : t('данные 1С на {v0}, {v1}', { v0: d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' }), v1: time });
});
</script>

<template>
  <div>
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <div class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5" role="group" :aria-label="t('Период')">
        <Button
          v-for="p in PRESETS" :key="p.id" type="button"
          variant="ghost" size="xs" :selected="preset === p.id" :aria-pressed="preset === p.id"
          @click="choosePreset(p.id)"
        >{{ p.label }}</Button>
      </div>
      <form class="inline-flex items-center gap-1 text-sm" :aria-label="t('Свой период')" @submit.prevent="applyDraft">
        <label class="sr-only" for="money-from">{{ t('С месяца') }}</label>
        <input id="money-from" v-model="draft.from" type="month" class="rounded-md border border-border bg-background px-2 py-1" @change="applyDraft">
        <span class="text-muted-foreground">–</span>
        <label class="sr-only" for="money-to">{{ t('По месяц') }}</label>
        <input id="money-to" v-model="draft.to" type="month" class="rounded-md border border-border bg-background px-2 py-1" @change="applyDraft">
        <span v-if="draftError" class="text-xs text-destructive">{{ draftError }}</span>
      </form>
      <div class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5" role="group" :aria-label="t('Источник')">
        <Button
          v-for="s in SOURCES" :key="s.id" type="button"
          variant="ghost" size="xs" :selected="source === s.id" :aria-pressed="source === s.id" :title="s.hint"
          @click="source = s.id"
        >{{ s.label }}</Button>
      </div>
      <div v-if="!byPayment" class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5" role="group" :aria-label="t('Разрез')">
        <Button
          v-for="c in CUTS" :key="c.id" type="button"
          variant="ghost" size="xs" :selected="cut === c.id" :aria-pressed="cut === c.id" :title="c.hint"
          @click="cut = c.id"
        >{{ c.label }}</Button>
      </div>
      <span class="text-xs text-muted-foreground">{{ asOfLabel }}</span>
      <span class="flex-1"></span>
      <Button
        type="button" variant="default" size="sm"
        :disabled="refreshing || loading"
        :title="t('Заново спросить 1С о движении денег за период и об остатках. В 1С ничего не меняется.')"
        @click="load(true)"
      >
        <Loader2 v-if="refreshing" class="size-4 animate-spin" />
        <RefreshCw v-else class="size-4" /> {{ t('Обновить из 1С') }} </Button>
    </div>

    <div v-if="loading" class="grid place-items-center py-20 text-muted-foreground"><Loader2 class="size-6 animate-spin" /></div>
    <FinanceLoadError v-else-if="error" :error="error" />
    <template v-else-if="report">
      <div v-if="report.error" class="mb-3 flex items-start gap-2 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3 text-sm text-[var(--tone-warning-fg)]">
        <AlertTriangle class="mt-0.5 size-4 shrink-0" /> {{ report.error }}
      </div>

      <!-- остатки -->
      <section v-if="!byPayment" class="mb-4 overflow-hidden rounded-card border border-border bg-card shadow-card" aria-labelledby="money-balances">
        <h2 id="money-balances" class="border-b border-border px-4 py-2 text-sm font-semibold">{{ t('Остатки на сегодня') }}</h2>
        <p v-if="report.accounts.length === 0" class="px-4 py-6 text-center text-sm text-muted-foreground">{{ t('1С не вернула ни одного счёта или кассы.') }}</p>
        <div v-else class="max-h-[70vh] overflow-auto">
          <table class="w-full border-collapse text-sm tabular-nums">
            <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
              <tr class="border-b border-border text-xs text-muted-foreground">
                <th class="px-4 py-1.5 text-left font-medium">{{ t('Счёт или касса') }}</th>
                <th class="px-4 py-1.5 text-right font-medium">{{ t('Остаток') }}</th>
                <th class="px-4 py-1.5 text-right font-medium">{{ t('Последнее движение в периоде') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="a in report.accounts" :key="`${a.kind}:${a.ref}`" class="border-b border-border/60">
                <td class="px-4 py-1">{{ a.title }}<span v-if="a.kind === 'cash'" class="ml-1 text-xs text-muted-foreground">{{ t('касса') }}</span></td>
                <td class="px-4 py-1 text-right" :class="(a.balance ?? 0) < 0 ? 'text-[var(--tone-danger-fg)]' : ''">{{ money(a.balance) }}</td>
                <td
                  class="px-4 py-1 text-right"
                  :class="staleHint(a.lastMonth, period, todayKey) ? 'text-[var(--tone-warning-fg)]' : 'text-muted-foreground'"
                  :title="staleHint(a.lastMonth, period, todayKey)"
                >
                  {{ a.lastMonth ? monthTitle(a.lastMonth) : '—' }}<AlertTriangle v-if="staleHint(a.lastMonth, period, todayKey)" class="ml-1 inline size-3.5" />
                </td>
              </tr>
              <tr class="font-semibold">
                <td class="px-4 py-1.5">{{ t('Итого') }}</td>
                <td class="px-4 py-1.5 text-right">{{ money(report.balanceTotal) }}</td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- движение -->
      <div v-if="report.rows.length === 0" class="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground"> {{ t('За') }} {{ periodLabel(period) }} {{ t('в 1С нет движения денег.') }} </div>
      <div v-else class="max-h-[70vh] overflow-auto rounded-card border border-border bg-card shadow-card">
        <table class="w-full border-collapse text-xs tabular-nums" :style="{ minWidth: `${280 + columns.length * 84}px` }">
          <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
            <tr class="border-b border-border text-muted-foreground">
              <th class="sticky left-0 z-30 bg-surface-card px-3 py-2 text-left font-medium">{{ byPayment || cut === 'item' ? t('Статья ДДС') : t('Контрагент') }}</th>
              <th v-for="c in columns" :key="c" class="px-2 py-2 text-right font-medium" :class="loaded.has(c) ? '' : 'opacity-50'">
                {{ columnLabel(c) }}
                <span v-if="report.incompleteMonths?.includes(c)" class="block text-[var(--tone-warning-fg)]">{{ t('Неполно') }}</span>
              </th>
              <th class="px-3 py-2 text-right font-semibold text-foreground">{{ t('Итого') }}</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="b in BLOCKS" :key="b.section">
              <tr class="bg-muted/40">
                <td :colspan="columns.length + 2" class="sticky left-0 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide" :class="b.tone">{{ b.title }}</td>
              </tr>
              <tr
                v-for="row in shownRows(b.section)" :key="`${row.section}:${row.catalog}:${row.ref}`"
                class="border-b border-border/60" :class="byPayment || row.total === null ? '' : 'cursor-pointer hover:bg-muted/30'"
                :tabindex="byPayment || row.total === null ? undefined : 0"
                @keydown.enter.self.prevent="openDetails(row, null)"
                @keydown.space.self.prevent="openDetails(row, null)"
                @click="openDetails(row, null)"
              >
                <td class="sticky left-0 z-10 max-w-[300px] truncate bg-card px-3 py-1 text-sm" :title="row.group ? `${row.group} / ${row.title}` : row.title">
                  <span v-if="row.group" class="mr-1 text-muted-foreground">{{ row.group }} /</span>{{ row.title }}
                </td>
                <td v-for="(c, i) in [...columns, null]" :key="c ?? 'total'" class="px-2 py-1 text-right"
                  :class="{ 'font-medium': !c, 'text-muted-foreground/50': c && !loaded.has(c),
                    'text-[var(--tone-warning-fg)]': row.section === 'transfer' && (c ? row.byMonth[i] : row.total) }" @click.stop
                >
                  <Button
                    v-if="!byPayment && (c ? cell(row.byMonth, i) : row.total) !== null" type="button"
                    variant="link" size="xs" class="block h-auto w-full px-0 py-0 text-right text-xs [font-weight:inherit] text-inherit hover:underline focus-visible:underline"
                    :aria-label="paymentLabel(row, c, i)" @click="openDetails(row, c)"
                  >{{ money(c ? cell(row.byMonth, i) : row.total) }}</Button>
                  <span v-else>{{ money(c ? cell(row.byMonth, i) : row.total) }}</span>
                </td>
              </tr>
              <tr v-if="rowsOf(b.section).length > shownRows(b.section).length">
                <td :colspan="columns.length + 2" class="sticky left-0 px-3 py-1">
                  <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs" @click="expand(b.section)"> {{ t('Показать все — ещё') }} {{ rowsOf(b.section).length - shownRows(b.section).length }}
                  </Button>
                </td>
              </tr>
              <tr class="border-b border-border font-semibold">
                <td class="sticky left-0 z-10 bg-card px-3 py-1.5 text-sm">{{ t('Итого') }} {{ b.title.toLowerCase() }}</td>
                <td v-for="(c, i) in columns" :key="c" class="px-2 py-1.5 text-right">{{ money(cell(totalsOf(b.section), i)) }}</td>
                <td class="px-3 py-1.5 text-right">{{ money(sum(totalsOf(b.section))) }}</td>
              </tr>
            </template>
            <tr class="bg-muted/60 text-sm font-bold">
              <td class="sticky left-0 z-10 bg-muted px-3 py-2">{{ byPayment ? t('Прибыль по оплате') : t('Чистый денежный поток') }}</td>
              <td v-for="(c, i) in columns" :key="c" class="px-2 py-2 text-right">{{ money(cell(report.net, i)) }}</td>
              <td class="px-3 py-2 text-right">{{ money(sum(report.net)) }}</td>
            </tr>
            <template v-if="transferRows.length && !byPayment">
              <tr class="bg-muted/40">
                <td :colspan="columns.length + 2" class="sticky left-0 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Переводы между своими счетами — в сумме должны давать ноль') }}</td>
              </tr>
              <tr
                v-for="row in transferRows" :key="`t:${row.ref}`"
                class="cursor-pointer border-b border-border/60 text-muted-foreground hover:bg-muted/30"
                tabindex="0"
                @keydown.enter.self.prevent="openDetails(row, null)"
                @keydown.space.self.prevent="openDetails(row, null)"
                @click="openDetails(row, null)"
              >
                <td class="sticky left-0 z-10 max-w-[300px] truncate bg-card px-3 py-1 text-sm" :title="row.title">{{ row.title }}</td>
                <td v-for="(c, i) in [...columns, null]" :key="c ?? 'total'" class="px-2 py-1 text-right"
                  :class="{ 'font-medium': !c, 'text-muted-foreground/50': c && !loaded.has(c),
                    'text-[var(--tone-warning-fg)]': row.section === 'transfer' && (c ? row.byMonth[i] : row.total) }" @click.stop
                >
                  <Button
                    v-if="!byPayment && (!c || loaded.has(c))" type="button"
                    variant="link" size="xs" class="block h-auto w-full px-0 py-0 text-right text-xs [font-weight:inherit] text-inherit hover:underline focus-visible:underline"
                    :aria-label="paymentLabel(row, c, i)" @click="openDetails(row, c)"
                  >{{ money(c ? cell(row.byMonth, i) : row.total) }}</Button>
                  <span v-else>{{ money(c ? cell(row.byMonth, i) : row.total) }}</span>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <p v-if="report.planExcluded.length" class="mt-2 text-xs text-muted-foreground">
        {{ t('В факт не вошли плановые сценарии 1С:') }}
        <template v-for="(p, i) in report.planExcluded" :key="p.title">{{ i ? ', ' : '' }}«{{ p.title }}» — {{ money(p.amount) }}</template>.
      </p>
      <p v-if="byPayment" class="mt-2 text-xs text-muted-foreground">
        {{ t('Доходы и расходы по оплате — регистр 1С:УНФ «Доходы и расходы (кассовый метод)»: то, что 1С при оплате относит к доходам и расходам, в день оплаты и по тем же статьям ДДС. Переводы между своими счетами сюда не входят. Расшифровки до платежа здесь нет — она есть в режиме «Движение денег».') }}
      </p>
      <p v-else class="mt-2 text-xs text-muted-foreground">
        {{ t('Движение — регистр «Движения денежных средств» 1С:УНФ по дате платежа; статьи — справочник статей ДДС, контрагент — «Аналитика» движения (у зарплаты — сотрудник, у налогов — вид налога). Переводы между своими счетами в поступления и выплаты не входят. Нажмите на строку или сумму, чтобы увидеть платежи. Остатки — регистр «Денежные средства» на текущий момент.') }}
      </p>
    </template>

    <MoneyPayments
      v-if="detail"
      :query="detail.query"
      :title="detail.title"
      :subtitle="detail.subtitle"
      @close="detail = null"
      @open-record="(id) => { detail = null; emit('open-record', id); }"
    />
  </div>
</template>
