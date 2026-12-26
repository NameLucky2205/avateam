<script setup lang="ts">
import FinanceLoadError from './FinanceLoadError.vue';
import { useFinanceLoad } from './use-finance-load';
// Платёжный календарь из 1С:УНФ: неоплаченные счета покупателям и поставщиков
// по неделям вперёд и остаток на счетах на конец недели. Просроченное — отдельно,
// в прогноз не входит. План в 1С неполный, поэтому есть второй остаток — «с
// обычными оборотами» по факту прошлых месяцев; это оценка.
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { api, type CalendarItem, type CalendarReport } from '../api';
import { AlertTriangle, Loader2, RefreshCw } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { AGE_LABELS, ageColumn, dayLabel, weekLabel } from './settlements-view';
import { monthTitle } from './money-view';

const CalendarItems = defineAsyncComponent(() => import('./CalendarItems.vue'));

const HORIZONS = [8, 13, 26] as const;
const USUAL_KEY = 'avateam.finance.calendar.usual';
function savedUsual(): boolean {
  try { return localStorage.getItem(USUAL_KEY) !== '0'; } catch { return true; }
}

const weeks = ref<number>(13);
const withUsual = ref(savedUsual());
watch(withUsual, (v) => { try { localStorage.setItem(USUAL_KEY, v ? '1' : '0'); } catch { /* приватный режим */ } });
const detail = ref<{ items: CalendarItem[]; title: string; subtitle: string } | null>(null);
const { report, loading, refreshing, error, load } = useFinanceLoad<CalendarReport>(
  (fresh) => api.finance.calendar(weeks.value, fresh),
  'Не удалось загрузить платёжный календарь',
  () => { detail.value = null; },
);
watch(weeks, () => { void load(); });
onMounted(() => { void load(); });

const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (v: number | null) => v === null ? '—' : (Number.isInteger(v) ? nf : exact).format(v);
const amount = (v: number | null) => v === null ? 'Нет данных' : exact.format(v);
const sideTitle = (side: CalendarItem['kind']) => side === 'income' ? 'Поступления' : 'Выплаты';
const total = (pick: (w: CalendarReport['weeks'][number]) => number) => (report.value?.weeks ?? []).reduce((s, w) => s + pick(w), 0);
const closingOf = (w: CalendarReport['weeks'][number]) => (withUsual.value ? w.closingWithUsual : w.closing);
const lowest = computed(() => {
  const list = (report.value?.weeks ?? []).filter((w) => closingOf(w) !== null);
  return list.reduce<CalendarReport['weeks'][number] | null>((min, w) => (!min || (closingOf(w) ?? 0) < (closingOf(min) ?? 0) ? w : min), null);
});
const horizonEnd = computed(() => report.value?.weeks.at(-1)?.to ?? '');
const deficit = computed(() => report.value?.firstDeficit);
const datedItems = computed(() => {
  const data = report.value;
  return data?.items.filter((i) => !i.undated && i.due >= data.today && i.due <= horizonEnd.value) ?? [];
});
const deficitItems = computed(() => datedItems.value.filter((i) => i.due === deficit.value?.day));
const usualMonths = computed(() => report.value?.usual?.months.map(monthTitle).join(', ') ?? '');
const asOfLabel = computed(() => {
  const iso = report.value?.asOf;
  return iso ? `данные 1С на ${new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : '';
});
// Схлопываем повторы и переводим сырые английские сообщения ненастроенной 1С в одну русскую фразу (W4-01).
const calendarError = computed(() => {
  const raw = report.value?.error;
  if (!raw) return '';
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/(?:\.\s+|;\s+)/)) {
    const trimmed = part.trim().replace(/[.;]+$/, '');
    if (!trimmed) continue;
    const normalized = /^Подключение к 1С не настроено(?::\s*(?:1C |Invalid 1C |Missing |ONEC_).*)?$/i.test(trimmed)
      || /^(?:1C\s+(?:connection\s+is\s+not\s+assigned|is\s+not\s+configured)|Invalid\s+1C|Missing\s+1C|ONEC_)/i.test(trimmed)
      ? 'Подключение к 1С не настроено'
      : trimmed;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out.join('. ');
});

function openDeficit(): void {
  const gap = deficit.value;
  if (!gap || !deficitItems.value.length) return;
  detail.value = {
    items: deficitItems.value, title: `Счета на ${dayLabel(gap.day)}`,
    subtitle: `До платежей ${exact.format(gap.opening)} ₽, к концу дня не хватит ${exact.format(gap.amount)} ₽`,
  };
}
function openWeek(w: CalendarReport['weeks'][number]): void {
  const items = (report.value?.items ?? []).filter((i) => i.due >= w.from && i.due <= w.to);
  detail.value = { items, title: `Неделя ${weekLabel(w.from, w.to)}`, subtitle: 'Неоплаченные счета со сроком оплаты на этой неделе' };
}
function openPlanMonth(month: string, side: CalendarItem['kind']): void {
  const data = report.value;
  if (!data) return;
  detail.value = {
    title: `${sideTitle(side)} · ${monthTitle(month)}`,
    subtitle: 'Открытые счета до конца месяца, включая даты за пределами выбранных недель',
    items: data.items.filter((i) => i.kind === side && i.due >= data.today && i.due.slice(0, 7) === month),
  };
}
function openOverdue(kind: CalendarItem['kind'], column: number | null): void {
  const items = (report.value?.items ?? [])
    .filter((i) => i.kind === kind && i.overdueDays > 0 && (column === null || ageColumn(i.overdueDays) === column));
  const who = kind === 'income' ? 'Покупатели не оплатили в срок' : 'Мы не оплатили в срок';
  detail.value = { items, title: who, subtitle: column === null ? 'Все просроченные счета' : `Просрочка ${AGE_LABELS[column]}` };
}
function openLater(): void {
  const items = (report.value?.items ?? []).filter((i) => i.due > horizonEnd.value);
  detail.value = { items, title: `Позже ${dayLabel(horizonEnd.value)}`, subtitle: 'Счета со сроком оплаты за горизонтом календаря' };
}
const overdueSum = (values: readonly number[]) => values.reduce((s, v) => s + v, 0);
</script>

<template>
  <div>
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <div class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5" role="group" aria-label="Горизонт">
        <Button
          v-for="h in HORIZONS" :key="h" type="button"
          variant="ghost" size="xs" :selected="weeks === h" :aria-pressed="weeks === h"
          @click="weeks = h"
        >{{ h }} недель</Button>
      </div>
      <label class="inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-sm" title="Учитываются остаток месячного плана и средние обороты по незапланированным разделам">
        <Checkbox
          :model-value="withUsual"
          aria-label="С планом и обычными оборотами"
          @update:model-value="withUsual = $event === true"
        />
        <span>С планом и обычными оборотами</span>
      </label>
      <span class="text-xs text-muted-foreground">{{ asOfLabel }}</span>
      <span class="flex-1"></span>
      <Button
        type="button" variant="default" size="sm"
        :disabled="refreshing || loading"
        title="Заново спросить 1С о неоплаченных счетах, остатках и выплатах. В 1С ничего не меняется."
        @click="load(true)"
      >
        <Loader2 v-if="refreshing" class="size-4 animate-spin" />
        <RefreshCw v-else class="size-4" />
        Обновить из 1С
      </Button>
    </div>

    <div v-if="loading" class="grid place-items-center py-20 text-muted-foreground"><Loader2 class="size-6 animate-spin" /></div>
    <FinanceLoadError v-else-if="error" :error="error" />
    <template v-else-if="report">
      <div v-if="calendarError" role="alert" class="mb-3 flex items-start gap-2 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3 text-sm text-[var(--tone-warning-fg)]">
        <AlertTriangle class="mt-0.5 size-4 shrink-0" /> {{ calendarError }}
      </div>

      <p v-if="report.invoicesIncomplete" class="mb-3 text-sm text-[var(--tone-warning-fg)]">
        Получена только часть счетов. Суммы ниже относятся к загруженным документам. Прогноз и остатки на конец недели недоступны.
      </p>
      <div class="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div class="rounded-card border border-border bg-card p-4 shadow-card">
          <div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">Остаток сейчас</div>
          <div class="whitespace-nowrap text-xl font-bold tabular-nums xl:text-2xl">{{ money(report.opening) }} ₽</div>
        </div>
        <div class="rounded-card border border-border bg-card p-4 shadow-card">
          <div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">Поступления · {{ weeks }} недель</div>
          <div class="whitespace-nowrap text-xl font-bold tabular-nums text-[var(--tone-success-fg)] xl:text-2xl">{{ money(total((w) => w.income + (withUsual ? w.usualIncome : 0))) }} ₽</div>
          <div class="text-xs text-muted-foreground">по счетам {{ money(total((w) => w.income)) }}<template v-if="withUsual && !report.invoicesIncomplete"> · сверх счетов {{ money(total((w) => w.usualIncome)) }}</template></div>
          <div
            v-if="report.prepaid && report.prepaid.income > 0" class="mt-1 text-xs text-[var(--tone-warning-fg)]"
            title="У этих контрагентов в 1С есть оплата без зачёта: возможно, деньги по счёту уже пришли, но к счёту не привязаны. Из остатка не вычтено — аванс мог быть и за другой счёт."
          >из них {{ money(report.prepaid.income) }} — возможно, уже оплачено</div>
        </div>
        <div class="rounded-card border border-border bg-card p-4 shadow-card">
          <div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">Платим · {{ weeks }} недель</div>
          <div class="whitespace-nowrap text-xl font-bold tabular-nums text-[var(--tone-danger-fg)] xl:text-2xl">{{ money(total((w) => w.outcome + (withUsual ? w.usualOutcome : 0))) }} ₽</div>
          <div class="text-xs text-muted-foreground">по счетам {{ money(total((w) => w.outcome)) }}<template v-if="withUsual && !report.invoicesIncomplete"> · сверх счетов {{ money(total((w) => w.usualOutcome)) }}</template></div>
          <div
            v-if="report.prepaid && report.prepaid.outcome > 0" class="mt-1 text-xs text-[var(--tone-warning-fg)]"
            title="Этим поставщикам мы уже платили без зачёта: возможно, счёт оплачен, но оплата к нему не привязана. Из остатка не вычтено."
          >из них {{ money(report.prepaid.outcome) }} — возможно, уже оплачено</div>
        </div>
        <div class="rounded-card border border-border bg-card p-4 shadow-card">
          <div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">Минимум на конец недели</div>
          <div class="whitespace-nowrap text-xl font-bold tabular-nums xl:text-2xl" :class="(lowest ? closingOf(lowest) ?? 0 : 0) < 0 ? 'text-[var(--tone-danger-fg)]' : ''">
            {{ lowest ? money(closingOf(lowest)) : '—' }} ₽
          </div>
          <div v-if="lowest" class="text-xs text-muted-foreground">в конце недели {{ weekLabel(lowest.from, lowest.to) }}</div>
        </div>
      </div>

      <section
        v-if="report.firstDeficit !== undefined" aria-label="Кассовый разрыв по счетам"
        class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border px-4 py-3 text-sm"
        :class="deficit ? 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)]' : 'border-border bg-card'"
      >
        <div>
          <p v-if="report.deficitUnavailable === 'opening'">Кассовый разрыв не рассчитан. Нет подтверждённого остатка на счетах.</p>
          <p v-else-if="report.deficitUnavailable === 'invoices'">Кассовый разрыв не рассчитан. Из 1С получены неполные данные о счетах.</p>
          <template v-else-if="deficit">
            <h2 class="font-semibold tabular-nums text-[var(--tone-danger-fg)]">
              Первый кассовый разрыв {{ dayLabel(deficit.day) }} · к концу дня не хватит {{ exact.format(deficit.amount) }} ₽
            </h2>
            <p class="tabular-nums">
              До платежей {{ exact.format(deficit.opening) }} ₽ · поступления {{ exact.format(deficit.income) }} ₽ · выплаты {{ exact.format(deficit.outcome) }} ₽
            </p>
          </template>
          <p v-else-if="!datedItems.length">В выбранном периоде нет счетов с указанным сроком оплаты.</p>
          <p v-else>По счетам со сроком до {{ dayLabel(horizonEnd) }} включительно на конец каждого дня денег хватает.</p>
          <p v-if="!report.deficitUnavailable" class="mt-1 text-xs text-muted-foreground">
            Дневной расчёт исключает план, обычные обороты, просрочку и счета без срока оплаты.
          </p>
        </div>
        <Button
          v-if="deficitItems.length" type="button" variant="outline" size="sm"
          @click="openDeficit"
        >Счета дня разрыва</Button>
      </section>

      <div class="max-h-[70vh] overflow-auto rounded-card border border-border bg-card shadow-card">
        <table class="w-full min-w-[640px] border-collapse text-sm tabular-nums">
          <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
            <tr class="border-b border-border text-xs text-muted-foreground">
              <th class="px-3 py-2 text-left font-medium">Неделя</th>
              <th class="px-2 py-2 text-right font-medium">Поступления по счетам</th>
              <th v-if="withUsual" class="px-2 py-2 text-right font-medium" title="Сверх счетов покупателям: по «Плану денег», а где его нет — сколько обычно приходит за неделю">+ план / обычные</th>
              <th class="px-2 py-2 text-right font-medium">Платежи по счетам</th>
              <th v-if="withUsual" class="px-2 py-2 text-right font-medium" title="Сверх счетов поставщиков: по «Плану денег», а где его нет — сколько обычно уходит за неделю">+ план / обычные</th>
              <th class="px-3 py-2 text-right font-medium">Остаток на конец</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="w in report.weeks" :key="w.from"
              class="cursor-pointer border-b border-border/60 hover:bg-muted/30"
              tabindex="0"
              @keydown.enter.self.prevent="openWeek(w)"
              @keydown.space.self.prevent="openWeek(w)"
              @click="openWeek(w)"
            >
              <td class="whitespace-nowrap px-3 py-1">
                <Button type="button" variant="link" size="xs" class="h-auto min-h-6 min-w-6 px-0 py-0 text-sm font-normal text-foreground" :aria-label="`Счета недели ${weekLabel(w.from, w.to)}`" @click.stop="openWeek(w)">{{ weekLabel(w.from, w.to) }}</Button>
                <span
                  v-if="withUsual && (w.basis === 'plan' || w.basis === 'mixed')"
                  class="ml-1.5 rounded bg-primary/10 px-1 text-[10px] text-primary"
                  :title="w.basis === 'plan' ? 'Сверх счетов — по «Плану денег»' : 'Сверх счетов — частью по «Плану денег», частью по средним'"
                >план</span>
              </td>
              <td class="px-2 py-1 text-right" :class="w.income ? 'text-[var(--tone-success-fg)]' : 'text-muted-foreground/50'">{{ w.income ? money(w.income) : '—' }}</td>
              <td v-if="withUsual" class="px-2 py-1 text-right text-muted-foreground">{{ w.usualIncome ? money(w.usualIncome) : '—' }}</td>
              <td class="px-2 py-1 text-right" :class="w.outcome ? 'text-[var(--tone-danger-fg)]' : 'text-muted-foreground/50'">{{ w.outcome ? money(w.outcome) : '—' }}</td>
              <td v-if="withUsual" class="px-2 py-1 text-right text-muted-foreground">{{ w.usualOutcome ? money(w.usualOutcome) : '—' }}</td>
              <td class="px-3 py-1 text-right font-medium" :class="(closingOf(w) ?? 0) < 0 ? 'text-[var(--tone-danger-fg)]' : ''">{{ money(closingOf(w)) }}</td>
            </tr>
            <tr
              class="cursor-pointer text-muted-foreground hover:bg-muted/30"
              tabindex="0"
              @keydown.enter.self.prevent="openLater"
              @keydown.space.self.prevent="openLater"
              @click="openLater"
            >
              <td class="px-3 py-1"><Button type="button" variant="link" size="xs" class="h-auto min-h-6 min-w-6 px-0 py-0 text-sm font-normal text-muted-foreground" @click.stop="openLater">Позже {{ dayLabel(horizonEnd) }}</Button></td>
              <td class="px-2 py-1 text-right">{{ money(report.later.income) }}</td>
              <td v-if="withUsual"></td>
              <td class="px-2 py-1 text-right">{{ money(report.later.outcome) }}</td>
              <td v-if="withUsual"></td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>

      <details v-if="withUsual && report.planCoverage?.length" class="mt-4 rounded-card border border-border bg-card text-sm shadow-card">
        <summary class="cursor-pointer px-4 py-3 font-semibold">Как план денег вошёл в прогноз</summary>
        <p class="px-4 pb-3 text-xs text-muted-foreground">
          Из плана вычитаем факт и открытые счета до конца месяца, включая даты за пределами таблицы.
          В прогноз добавляем только долю положительного остатка за выбранные недели.
          Сверка ведётся по направлению за месяц. В счетах нет статьи ДДС.
        </p>
        <div class="max-h-[70vh] overflow-auto">
          <table aria-label="Сверка плана денег по месяцам, ₽" class="w-full border-collapse text-right text-sm tabular-nums">
            <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card text-xs text-muted-foreground">
              <tr class="border-b border-border">
                <th scope="col" class="px-4 py-2 text-left">Месяц и направление</th>
                <th scope="col" class="px-3 py-2">План, ₽</th>
                <th scope="col" class="px-3 py-2">Факт, ₽</th>
                <th scope="col" class="px-3 py-2">Открытые счета, ₽</th>
                <th scope="col" class="px-3 py-2">Остаток плана, ₽</th>
                <th scope="col" class="px-3 py-2">Добавлено в прогноз, ₽</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in report.planCoverage" :key="row.month + row.side" class="border-t border-border/60 whitespace-nowrap">
                <th scope="row" class="px-4 py-2 text-left font-medium">{{ monthTitle(row.month) }} · {{ sideTitle(row.side) }}</th>
                <td class="px-3 py-2">{{ amount(row.planned) }}</td>
                <td class="px-3 py-2">{{ amount(row.actual) }}</td>
                <td class="px-3 py-2">
                  <Button
                    v-if="row.open" type="button" variant="link" size="xs" class="h-auto min-h-6 min-w-6 justify-end px-0 py-0 text-sm font-normal underline underline-offset-2"
                    :aria-label="`Счета · ${monthTitle(row.month)} · ${sideTitle(row.side)} · ${amount(row.open)} ₽`"
                    @click="openPlanMonth(row.month, row.side)"
                  >{{ amount(row.open) }}</Button>
                  <span v-else>{{ amount(row.open) }}</span>
                </td>
                <td class="px-3 py-2">{{ amount(row.remaining) }}</td>
                <td class="px-3 py-2 font-semibold">{{ amount(row.included) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>

      <!-- просрочено -->
      <section class="mt-4 rounded-card border border-border bg-card shadow-card" aria-labelledby="calendar-overdue">
        <h2 id="calendar-overdue" class="border-b border-border px-4 py-2 text-sm font-semibold">Просрочено — в прогноз не входит</h2>
        <div class="max-h-[70vh] overflow-auto">
          <table class="w-full min-w-[640px] border-collapse text-sm tabular-nums">
            <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
              <tr class="border-b border-border text-xs text-muted-foreground">
                <th class="px-4 py-1.5 text-left font-medium"></th>
                <th v-for="label in AGE_LABELS" :key="label" class="px-2 py-1.5 text-right font-medium">{{ label }}</th>
                <th class="px-4 py-1.5 text-right font-medium">Всего</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="k in (['income', 'outcome'] as const)" :key="k" class="border-b border-border/60">
                <td class="px-4 py-1">{{ k === 'income' ? 'Покупатели не оплатили' : 'Мы не оплатили' }}</td>
                <td v-for="(v, i) in report.overdue[k]" :key="i" class="px-2 py-1 text-right">
                  <Button v-if="v > 0" type="button" variant="link" size="xs" class="h-auto min-h-6 min-w-6 justify-end px-0 py-0 text-sm font-normal text-foreground" @click="openOverdue(k, i)">{{ money(v) }}</Button>
                  <span v-else class="text-muted-foreground/50">—</span>
                </td>
                <td class="px-4 py-1 text-right font-medium">
                  <Button type="button" variant="link" size="xs" class="h-auto min-h-6 min-w-6 justify-end px-0 py-0 text-sm font-medium text-foreground" @click="openOverdue(k, null)">{{ money(overdueSum(report.overdue[k])) }}</Button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="px-4 py-2 text-xs text-muted-foreground">
          Счета, срок которых прошёл, а оплаты нет. Свежие обычно ещё оплатят. Счета старше года, скорее всего, уже не оплатят:
          их стоит закрыть в 1С — это вопрос бухгалтеру.
        </p>
      </section>

      <div v-if="report.usual" class="mt-3 space-y-1 text-xs text-muted-foreground">
        <p v-for="k in (['income', 'outcome'] as const)" :key="k">
          Обычные {{ k === 'income' ? 'поступления' : 'выплаты' }} — в среднем {{ money(report.usual[k].weekly) }} ₽ в неделю по факту за {{ usualMonths }}:
          <template v-for="(u, i) in report.usual[k].items" :key="u.title">{{ i ? ', ' : '' }}{{ u.title }} — {{ money(u.weekly) }}</template>.
        </p>
        <p>Из средней оценки вычитается сумма счетов за эти дни недели. Это оценка: разовые платежи прошлых месяцев в ней тоже есть.</p>
      </div>
      <p v-if="withUsual && !report.invoicesIncomplete" class="mt-1 text-xs text-muted-foreground">
        <template v-if="report.planMonths.length">
          Для {{ report.planMonths.map(monthTitle).join(', ') }} используется «План денег». Из плана поступлений и выплат вычитаются факт и открытые счета месяца. Остаток распределяется по оставшимся дням. Сверка по месяцу без привязки счетов к статьям ДДС.
        </template>
        <template v-else-if="report.usual">Для месяцев без плана берём средние обороты. План вводится во вкладке «План денег».</template>
        <template v-else>Для прогноза доступны только счета.</template>
      </p>
      <p v-for="w in report.planWarnings" :key="`${w.month}:${w.side}`" class="mt-1 flex items-start gap-1.5 text-xs text-[var(--tone-warning-fg)]">
        <AlertTriangle class="mt-0.5 size-3.5 shrink-0" />
        В «Плане денег» на {{ monthTitle(w.month) }} {{ w.side === 'income' ? 'поступлений' : 'выплат' }} {{ money(w.plan) }} ₽,
        а обычно за месяц {{ money(w.usual) }} ₽ — возможно, спланированы не все статьи.
      </p>
      <p class="mt-2 text-[11px] text-muted-foreground">
        Поступления и платежи — неоплаченные счета покупателям и счета поставщиков из 1С:УНФ: остаток — по регистру «Оплата счетов
        и заказов», срок — по этапам оплаты счёта, без них — «Оплатить до» или дата счёта<template v-if="report.undated">: у {{ report.undated }} счетов срока
        нет вовсе, поэтому они числятся просроченными со дня выставления</template>. Заказы покупателей и поставщикам в календарь не входят.
        Зарплаты, налогов и аренды в 1С в плане нет, а счета покупателям выставляют по факту работ — это учитывает оценка обычных
        оборотов. Остаток сейчас — регистр «Денежные средства».
        Нажмите на неделю или сумму, чтобы увидеть счета.
      </p>
    </template>

    <CalendarItems v-if="detail" :items="detail.items" :title="detail.title" :subtitle="detail.subtitle" @close="detail = null" />
  </div>
</template>
