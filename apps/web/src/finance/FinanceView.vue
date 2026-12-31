<script setup lang="ts">
import FinanceLoadError from './FinanceLoadError.vue';
import { useFinanceLoad } from './use-finance-load';
// Управленческая отчётность строится по 1С:УНФ. Выписка Бухгалтерии открывается
// отдельно. «Обзор»: остатки по счетам, денежный поток за 12 месяцев,
// крупные статьи, зарплата и налоги, прибыль с начала года из БДР.
// Доступ к финансам проверяет сервер с учётом аккаунта, роли и логина.
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, type FinanceOverview } from '../api';
import { readHash, writeHash } from '../records/view-hash';
import { Button } from '@/components/ui/button';
import {
  Loader2, RefreshCw, Wallet, TrendingUp, TrendingDown, ArrowLeftRight, AlertTriangle,
  Users, Landmark, PiggyBank,
} from '@/components/icons';
import { formatNumber, t as tr, intlLocale } from '@/i18n';

// Собственный БДР на данных 1С (GitLab #208) и деньги из 1С — отдельными вкладками, грузятся по требованию.
// План рядом с фактом из 1С: БДР и «План денег» — один экран с разным kind.
const FinancePlan = defineAsyncComponent(() => import('./FinancePlan.vue'));
const FinanceMoney = defineAsyncComponent(() => import('./FinanceMoney.vue'));
const FinanceBank = defineAsyncComponent(() => import('./FinanceBank.vue'));
const FinanceControl = defineAsyncComponent(() => import('./FinanceControl.vue'));
const FinancePayroll = defineAsyncComponent(() => import('./FinancePayroll.vue'));
const FinanceDebts = defineAsyncComponent(() => import('./FinanceDebts.vue'));
const FinanceCalendar = defineAsyncComponent(() => import('./FinanceCalendar.vue'));
const FinanceLiquidity = defineAsyncComponent(() => import('./FinanceLiquidity.vue'));
const emit = defineEmits<{ 'open-record': [id: number] }>();
defineProps<{ prepareTask?: (title: string) => void }>();
type FinanceTab = 'overview' | 'control' | 'payroll' | 'bdr' | 'money' | 'bank' | 'moneyPlan' | 'debts' | 'calendar' | 'liquidity';
type FinanceGroupId = 'cash' | 'planning' | 'settlements' | 'control';
interface FinanceTabMeta { id: FinanceTab; label: string; hint?: string }
interface FinanceGroup { id: FinanceGroupId; label: string; tabs: readonly FinanceTab[] }

const TAB_IDS: ReadonlyArray<FinanceTab> = ['overview', 'money', 'bank', 'calendar', 'bdr', 'moneyPlan', 'liquidity', 'debts', 'payroll', 'control'];
const TABS = computed<ReadonlyArray<FinanceTabMeta>>(() => [
  { id: 'overview', label: tr('Обзор') },
  { id: 'money', label: tr('Деньги · УНФ') },
  { id: 'bank', label: tr('Банк · Бухгалтерия') },
  { id: 'calendar', label: tr('Календарь'), hint: tr('Платёжный календарь') },
  { id: 'bdr', label: tr('БДР') },
  { id: 'moneyPlan', label: tr('План денег'), hint: tr('Финплан (план движения денег)') },
  { id: 'liquidity', label: tr('Хватит ли денег'), hint: tr('Ликвидность') },
  { id: 'debts', label: tr('Долги'), hint: tr('Дебиторка и кредиторка') },
  { id: 'payroll', label: tr('Зарплата и премии') },
  { id: 'control', label: tr('Контроль 1С') },
]);
const TAB_BY_ID = computed<Readonly<Record<FinanceTab, FinanceTabMeta>>>(() => Object.fromEntries(
  TABS.value.map((t) => [t.id, t]),
) as Record<FinanceTab, FinanceTabMeta>);

const GROUPS = computed<ReadonlyArray<FinanceGroup>>(() => [
  { id: 'cash', label: tr('Деньги и сводка'), tabs: ['overview', 'money', 'bank', 'calendar'] },
  { id: 'planning', label: tr('Прибыль и планы'), tabs: ['bdr', 'moneyPlan', 'liquidity'] },
  { id: 'settlements', label: tr('Расчёты'), tabs: ['debts', 'payroll'] },
  { id: 'control', label: tr('Контроль'), tabs: ['control'] },
]);

const TAB_KEY = 'avateam.finance.tab';
const WIDE_TABS = new Set<FinanceTab>(['bdr', 'money', 'moneyPlan', 'debts', 'calendar']);
function tabFromHash(): FinanceTab | null {
  const raw = readHash('ftab');
  return raw ? (TAB_IDS.find((id) => id === raw) ?? null) : null;
}
function savedTab(): FinanceTab {
  try {
    const t = localStorage.getItem(TAB_KEY);
    return TAB_IDS.find((id) => id === t) ?? 'overview';
  } catch { return 'overview'; }
}
const tab = ref<FinanceTab>(tabFromHash() ?? savedTab());
const isWideTab = computed(() => WIDE_TABS.has(tab.value));
const payrollAllowed = ref(false);
const accessError = ref(false);
const editing = ref(false);
const lastTabByGroup = reactive<Partial<Record<FinanceGroupId, FinanceTab>>>({
  [groupOf(tab.value).id]: tab.value,
});

function groupOf(t: FinanceTab): FinanceGroup {
  return GROUPS.value.find((g) => g.tabs.includes(t)) ?? GROUPS.value[0]!;
}
const activeGroup = computed<FinanceGroup>(() => groupOf(tab.value));
function visibleTabsOfGroup(group: FinanceGroup): FinanceTabMeta[] {
  return group.tabs
    .filter((id) => id !== 'payroll' || payrollAllowed.value)
    .map((id) => TAB_BY_ID.value[id]);
}
const activeGroupTabs = computed<FinanceTabMeta[]>(() => visibleTabsOfGroup(activeGroup.value));

function selectTab(next: FinanceTab): void {
  if (tab.value === next) return;
  tab.value = next;
  writeHash('ftab', next === 'overview' ? null : next, { push: true });
}
function selectGroup(group: FinanceGroup): void {
  if (activeGroup.value.id === group.id) return;
  const available = visibleTabsOfGroup(group);
  const remembered = lastTabByGroup[group.id];
  const target = remembered && available.some((t) => t.id === remembered)
    ? remembered
    : available[0]?.id;
  if (target) selectTab(target);
}
function syncTabFromHash(): void {
  const view = readHash('view');
  if (view && view !== 'finance') return;
  const next = tabFromHash() ?? 'overview';
  if (next === 'payroll' && !payrollAllowed.value) {
    tab.value = 'overview';
    return;
  }
  if (tab.value !== next) tab.value = next;
}

const { report: data, loading, refreshing, error, load, rejectIfDenied } = useFinanceLoad<FinanceOverview>(
  (fresh) => api.finance.overview(fresh), tr('Не удалось загрузить финансы'),
);

// Сохранённая вкладка могла остаться от другого пользователя. Пока сервер
// не подтвердит право, даже компонент персональных начислений не загружаем.
function revokePayroll() {
  payrollAllowed.value = false;
  if (lastTabByGroup.settlements === 'payroll') delete lastTabByGroup.settlements;
  if (tab.value === 'payroll') {
    tab.value = 'overview';
    if (readHash('ftab') === 'payroll') writeHash('ftab', null);
  }
}
async function checkAccess() {
  accessError.value = false;
  try {
    const granted = await api.finance.access();
    if (granted.canReadPayroll) payrollAllowed.value = true;
    else revokePayroll();
  } catch (e) {
    revokePayroll();
    if (!rejectIfDenied(e)) accessError.value = true;
  }
}
watch(tab, (t) => {
  lastTabByGroup[groupOf(t).id] = t;
  try { localStorage.setItem(TAB_KEY, t); } catch { /* приватный режим — вкладка просто не запомнится */ }
  if (t === 'overview' && !data.value && !loading.value) void load();
});

onMounted(() => {
  if (tab.value !== 'overview' && !tabFromHash()) {
    writeHash('ftab', tab.value);
  }
  window.addEventListener('popstate', syncTabFromHash);
  window.addEventListener('hashchange', syncTabFromHash);
  void checkAccess();
  if (tab.value === 'overview') void load();
  else loading.value = false;
});
onBeforeUnmount(() => {
  window.removeEventListener('popstate', syncTabFromHash);
  window.removeEventListener('hashchange', syncTabFromHash);
});

// ── форматирование денег ──
function money(v: number | null): string { return v === null ? '—' : formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

const cur = computed(() => data.value?.currency === 'RUB' ? '₽' : (data.value?.currency ?? ''));

function moneyCur(v: number | null): string {
  if (v === null) return '—';
  const formatted = money(v);
  return cur.value ? `${formatted} ${cur.value}` : formatted;
}

const monthNet = computed(() => {
  const overview = data.value;
  const month = overview?.cashflow.find((p) => p.month === overview.month);
  if (month) return month.net;
  return overview?.monthIncome == null || overview.monthOutcome == null ? null : overview.monthIncome - overview.monthOutcome;
});

function fmtMonth(m: string): string {
  const [y, mm] = m.split('-');
  const names = [tr('янв'), tr('фев'), tr('мар'), tr('апр'), tr('май'), tr('июн'), tr('июл'), tr('авг'), tr('сен'), tr('окт'), tr('ноя'), tr('дек')];
  return `${names[Number(mm) - 1] ?? mm} ${String(y).slice(2)}`;
}

function fmtMonthShort(m: string): string {
  const [, mm] = m.split('-');
  const names = [tr('янв'), tr('фев'), tr('мар'), tr('апр'), tr('май'), tr('июн'), tr('июл'), tr('авг'), tr('сен'), tr('окт'), tr('ноя'), tr('дек')];
  return names[Number(mm) - 1] ?? mm ?? m;
}

// Масштаб столбиков денежного потока — по максимальному обороту месяца.
/*
 * Месяц называем по имени, а не «за месяц»: цифры считаются с начала текущего
 * календарного месяца (по поясу организации — его присылает сервер), и в первые
 * дни месяца нули читаются как «денег нет», если не сказать, о каком месяце речь.
 */
const monthLabel = computed(() => {
  const [y, m] = (data.value?.month ?? '').split('-').map(Number);
  const d = y && m ? new Date(y, m - 1, 15) : new Date();
  const locale = intlLocale();
  const formatted = d.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
  return locale.startsWith('ru') ? formatted.replace(/\s+г\.$/u, '\u00A0г.') : formatted;
});

const cashflowMax = computed(() => {
  const cf = data.value?.cashflow ?? [];
  return Math.max(1, ...cf.map((p) => Math.max(p.income ?? 0, p.outcome ?? 0)));
});

const payrollMax = computed(() => {
  const bm = data.value?.payroll.byMonth ?? [];
  return Math.max(1, ...bm.map((p) => Math.max(p.salary ?? 0, p.taxes ?? 0)));
});

function asOfLabel(iso: string | null): string {
  if (!iso) return tr('данных 1С ещё нет');
  const d = new Date(iso);
  const time = d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return tr('данные 1С на {v0}', { v0: time });
  return tr('данные 1С на {v0}, {v1}', { v0: d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' }), v1: time });
}

// Доля статьи для полоски (относительно крупнейшей в списке).
function catShare(list: { value: number }[], v: number): number {
  const max = Math.max(1, ...list.map((c) => c.value));
  return Math.round((v / max) * 100);
}
</script>

<template>
  <div class="mx-auto min-w-0" :class="isWideTab ? 'w-full max-w-[1680px]' : 'max-w-6xl'">
    <!-- шапка: 2-уровневая навигация (4 логические группы → подвкладки) -->
    <div class="mb-2 flex flex-wrap items-center gap-3">
      <h1 class="text-xl font-semibold">{{ tr('Финансы') }}</h1>
      <div class="inline-flex min-w-0 flex-wrap gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5" role="tablist" :aria-label="tr('Группы разделов финансов')">
        <Button
          v-for="g in GROUPS" :key="g.id" type="button" role="tab"
          variant="ghost" size="xs"
          :selected="activeGroup.id === g.id"
          :disabled="editing && activeGroup.id !== g.id"
          :aria-selected="activeGroup.id === g.id"
          class="text-sm"
          @click="selectGroup(g)"
        >{{ g.label }}</Button>
      </div>
      <span v-if="tab === 'overview'" class="text-xs text-muted-foreground">{{ asOfLabel(data?.asOf ?? null) }}</span>
      <span class="flex-1"></span>
      <Button
        v-if="tab === 'overview'"
        type="button"
        variant="default"
        size="sm"
        :disabled="refreshing || loading"
        :title="tr('Заново спросить 1С об остатках, движении денег и прибыли. В 1С ничего не меняется.')"
        @click="load(true)"
      >
        <Loader2 v-if="refreshing" class="size-4 animate-spin" />
        <RefreshCw v-else class="size-4" /> {{ tr('Обновить из 1С') }} </Button>
    </div>
    <div class="mb-4 flex min-w-0 flex-wrap items-center gap-1 border-b border-border" role="tablist" :aria-label="tr('Раздел финансов')">
      <Button
        v-for="t in activeGroupTabs" :key="t.id" type="button" role="tab"
        variant="ghost" size="sm"
        :disabled="editing && tab !== t.id"
        :aria-selected="tab === t.id"
        :title="t.hint"
        class="-mb-px rounded-none border-0 border-b-2 px-3 py-1.5 text-sm"
        :class="tab === t.id ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:border-border hover:text-foreground'"
        @click="selectTab(t.id)"
      >{{ t.label }}</Button>
    </div>

    <p v-if="accessError" role="status" class="mb-3 text-sm text-muted-foreground"> {{ tr('Не удалось проверить доступ к дополнительным отчётам.') }} <Button type="button" variant="link" size="xs" class="h-auto px-1 py-0" @click="checkAccess">{{ tr('Повторить') }}</Button>
    </p>
    <FinanceControl
      v-if="tab === 'control'" :prepare-task="prepareTask"
      @open-record="emit('open-record', $event)" @editing="editing = $event"
    />
    <template v-else-if="tab === 'payroll'">
      <FinancePayroll v-if="payrollAllowed" @denied="revokePayroll" @editing="editing = $event" />
      <p v-else role="status" class="py-12 text-center text-muted-foreground">{{ tr('Проверяем доступ…') }}</p>
    </template>
    <FinancePlan v-else-if="tab === 'bdr'" key="bdr" kind="bdr" @editing="editing = $event" />
    <FinancePlan v-else-if="tab === 'moneyPlan'" key="money" kind="money" @editing="editing = $event" />
    <FinanceMoney v-else-if="tab === 'money'" @open-record="emit('open-record', $event)" />
    <FinanceBank v-else-if="tab === 'bank'" />
    <FinanceDebts v-else-if="tab === 'debts'" @open-record="emit('open-record', $event)" />
    <FinanceCalendar v-else-if="tab === 'calendar'" @open-record="emit('open-record', $event)" />
    <FinanceLiquidity v-else-if="tab === 'liquidity'" />
    <div v-else-if="loading" class="grid place-items-center py-20 text-muted-foreground">
      <Loader2 class="size-6 animate-spin" />
    </div>

    <FinanceLoadError v-else-if="error" :error="error" />

    <template v-else-if="data">
      <div v-if="data.error" class="mb-3 flex items-start gap-2 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3 text-sm text-[var(--tone-warning-fg)]">
        <AlertTriangle class="mt-0.5 size-4 shrink-0" /> {{ data.error }}
      </div>

        <!-- KPI -->
        <div class="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div class="min-w-0 rounded-card border border-border bg-card p-4 shadow-card">
            <div class="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <!-- Настоящий остаток из 1С (регистр «Денежные средства»). ПланФакт
                   остатка не отдавал, и раньше здесь стояло движение за период. -->
              <Wallet class="size-3.5 shrink-0" /> {{ tr('Остаток на счетах') }}
            </div>
            <div class="whitespace-nowrap text-xl font-bold tabular-nums xl:text-2xl">{{ moneyCur(data.totalBalance) }}</div>
          </div>
          <div class="min-w-0 rounded-card border border-border bg-card p-4 shadow-card">
            <div class="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <TrendingUp class="size-3.5 shrink-0 text-[var(--tone-success-fg)]" /> <span>{{ tr('Поступления ·') }} <span class="whitespace-nowrap">{{ monthLabel }}</span></span>
            </div>
            <div class="whitespace-nowrap text-xl font-bold tabular-nums text-[var(--tone-success-fg)] xl:text-2xl">{{ moneyCur(data.monthIncome) }}</div>
          </div>
          <div class="min-w-0 rounded-card border border-border bg-card p-4 shadow-card">
            <div class="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <TrendingDown class="size-3.5 shrink-0 text-[var(--tone-danger-fg)]" /> <span>{{ tr('Выплаты ·') }} <span class="whitespace-nowrap">{{ monthLabel }}</span></span>
            </div>
            <div class="whitespace-nowrap text-xl font-bold tabular-nums text-[var(--tone-danger-fg)] xl:text-2xl">{{ moneyCur(data.monthOutcome) }}</div>
          </div>
          <div class="min-w-0 rounded-card border border-border bg-card p-4 shadow-card">
            <div class="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <ArrowLeftRight class="size-3.5 shrink-0" /> <span>{{ tr('Чистый поток ·') }} <span class="whitespace-nowrap">{{ monthLabel }}</span></span>
            </div>
            <div class="whitespace-nowrap text-xl font-bold tabular-nums xl:text-2xl" :class="monthNet === null ? '' : monthNet >= 0 ? 'text-[var(--tone-success-fg)]' : 'text-[var(--tone-danger-fg)]'">
              {{ monthNet !== null && monthNet >= 0 ? '+' : '' }}{{ moneyCur(monthNet) }}
            </div>
          </div>
          <div class="min-w-0 rounded-card border border-border bg-card p-4 shadow-card">
            <div class="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <PiggyBank class="size-3.5 shrink-0" /> <span>{{ tr('Прибыль ·') }} <span class="whitespace-nowrap">{{ data.profit ? tr('{v0} год', { v0: data.profit.year }) : tr('год') }}</span></span>
            </div>
            <div
              class="whitespace-nowrap text-xl font-bold tabular-nums xl:text-2xl"
              :class="data.profit === null ? 'text-muted-foreground' : data.profit.profit >= 0 ? 'text-[var(--tone-success-fg)]' : 'text-[var(--tone-danger-fg)]'"
              :title="data.profit ? tr('Доходы {v0}, расходы {v1} — по начислению, из БДР', { v0: moneyCur(data.profit.income), v1: moneyCur(data.profit.expense) }) : tr('БДР не собран')"
            >{{ moneyCur(data.profit?.profit ?? null) }}</div>
          </div>
        </div>

        <div class="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-3">
          <!-- денежный поток по месяцам -->
          <section class="rounded-card border border-border bg-card p-4 shadow-card lg:col-span-2">
            <h2 class="mb-3 text-sm font-semibold">{{ tr('Денежный поток по месяцам') }}</h2>
            <div v-if="data.cashflow.length === 0" class="py-8 text-center text-sm text-muted-foreground">{{ tr('Нет операций за период') }}</div>
            <div v-else class="flex items-end gap-2" style="height: 200px">
              <div v-for="p in data.cashflow" :key="p.month" class="flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
                <span v-if="p.income === null || p.outcome === null" :title="tr('Нет данных за месяц')">—</span>
                <div v-else class="flex w-full items-end justify-center gap-0.5" style="height: 160px">
                  <div
                    class="w-1/2 rounded-t bg-[var(--chart-positive)]"
                    :style="{ height: `${(p.income / cashflowMax) * 100}%` }"
                    :title="tr('Поступления: {v0} {v1}', { v0: money(p.income), v1: cur })"
                  ></div>
                  <div
                    class="w-1/2 rounded-t bg-[var(--chart-negative)]"
                    :style="{ height: `${(p.outcome / cashflowMax) * 100}%` }"
                    :title="tr('Выплаты: {v0} {v1}', { v0: money(p.outcome), v1: cur })"
                  ></div>
                </div>
                <span class="max-w-full truncate text-xs tabular-nums text-muted-foreground">{{ fmtMonth(p.month) }}</span>
              </div>
            </div>
            <div class="mt-2 flex gap-4 text-xs text-muted-foreground">
              <span class="flex items-center gap-1"><i class="size-2 rounded-sm bg-[var(--chart-positive)]"></i> {{ tr('поступления') }}</span>
              <span class="flex items-center gap-1"><i class="size-2 rounded-sm bg-[var(--chart-negative)]"></i> {{ tr('выплаты') }}</span>
            </div>
          </section>

          <!-- счета -->
          <section class="rounded-card border border-border bg-card p-4 shadow-card">
            <h2 class="mb-3 text-sm font-semibold"> {{ tr('Счета и кассы') }} <span class="ml-1 text-xs font-normal text-muted-foreground">{{ tr('остаток сейчас') }}</span>
            </h2>
            <p v-if="data.accounts.length === 0" class="py-8 text-center text-sm text-muted-foreground" data-test="accounts-empty">
              {{ data.asOf ? tr('Нет данных по счетам из 1С') : tr('Нет данных — подключите 1С в настройках') }}
            </p>
            <ul v-else class="space-y-2">
              <li v-for="a in data.accounts" :key="`${a.kind}:${a.ref}`" class="flex items-baseline gap-2 text-sm">
                <span class="min-w-0 flex-1 truncate" :title="a.title">
                  {{ a.title }}
                  <span v-if="a.kind === 'cash'" class="text-xs text-muted-foreground">{{ tr('· касса') }}</span>
                </span>
                <span
                  class="shrink-0 font-medium tabular-nums"
                  :class="(a.balance ?? 0) < 0 ? 'text-[var(--tone-danger-fg)]' : ''"
                  :title="(a.balance ?? 0) < 0 ? tr('Отрицательный остаток в 1С: похоже, загружены не все выписки по счёту') : ''"
                >{{ moneyCur(a.balance) }}</span>
              </li>
            </ul>
          </section>
        </div>

        <!-- зарплаты и налоги -->
        <section class="mt-4 rounded-card border border-border bg-card p-4 shadow-card">
          <h2 class="mb-3 text-sm font-semibold">{{ tr('Зарплаты и налоги') }}</h2>
          <div class="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[auto_1fr] lg:items-start">
            <div class="flex flex-wrap gap-3">
              <div class="rounded-lg bg-muted/50 p-3">
                <div class="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <Users class="size-3.5" /> {{ tr('Зарплата за 12 месяцев') }}
                </div>
                <div class="whitespace-nowrap text-xl font-bold tabular-nums">{{ moneyCur(data.payroll.salaryTotal) }}</div>
                <div class="text-xs text-muted-foreground">{{ tr('статья ДДС «Зарплата»; самозанятые — в оплате поставщикам') }}</div>
              </div>
              <div class="rounded-lg bg-muted/50 p-3">
                <div class="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <Landmark class="size-3.5" /> {{ tr('Налоги за 12 месяцев') }}
                </div>
                <div class="whitespace-nowrap text-xl font-bold tabular-nums">{{ moneyCur(data.payroll.taxTotal) }}</div>
                <div class="text-xs text-muted-foreground">{{ tr('налоги и взносы государству') }}</div>
              </div>
            </div>
            <!-- помесячно: зарплата и налоги столбиками -->
            <div v-if="data.payroll.byMonth.length" class="min-w-0">
              <div class="flex items-end gap-1.5" style="height: 120px">
                <div v-for="p in data.payroll.byMonth" :key="p.month" class="flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
                  <span v-if="p.salary === null || p.taxes === null" :title="tr('Нет данных за месяц')">—</span>
                  <div v-else class="flex w-full items-end justify-center gap-0.5" style="height: 96px">
                    <div class="w-1/2 rounded-t bg-[var(--color-data-7)]" :style="{ height: `${(p.salary / payrollMax) * 100}%` }" :title="tr('Зарплата: {v0} {v1}', { v0: money(p.salary), v1: cur })"></div>
                    <div class="w-1/2 rounded-t bg-[var(--color-data-3)]" :style="{ height: `${(p.taxes / payrollMax) * 100}%` }" :title="tr('Налоги: {v0} {v1}', { v0: money(p.taxes), v1: cur })"></div>
                  </div>
                  <span class="max-w-full whitespace-nowrap text-xs tabular-nums text-muted-foreground" :title="fmtMonth(p.month)">{{ fmtMonthShort(p.month) }}</span>
                </div>
              </div>
              <div class="mt-1 flex gap-4 text-xs text-muted-foreground">
                <span class="flex items-center gap-1"><i class="size-2 rounded-sm bg-[var(--color-data-7)]"></i> {{ tr('зарплата') }}</span>
                <span class="flex items-center gap-1"><i class="size-2 rounded-sm bg-[var(--color-data-3)]"></i> {{ tr('налоги') }}</span>
              </div>
            </div>
          </div>
        </section>

        <!-- топ статей -->
        <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section class="rounded-card border border-border bg-card p-4 shadow-card">
            <h2 class="mb-3 text-sm font-semibold">{{ tr('Поступления по статьям —') }} {{ data.cashflow.filter((m) => m.income !== null).length }} {{ tr('из 12 мес.') }}</h2>
            <ul class="space-y-2">
              <li v-for="c in data.topIncomeCategories" :key="c.title" class="text-sm">
                <div class="mb-0.5 flex items-baseline gap-2">
                  <span class="min-w-0 flex-1 truncate">{{ c.title }}</span>
                  <span class="shrink-0 tabular-nums text-muted-foreground">{{ money(c.value) }} {{ cur }}</span>
                </div>
                <div class="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div class="h-full rounded-full bg-[var(--chart-positive)]" :style="{ width: `${catShare(data.topIncomeCategories, c.value)}%` }"></div>
                </div>
              </li>
              <li v-if="data.topIncomeCategories.length === 0" class="text-sm text-muted-foreground">{{ tr('Нет данных') }}</li>
            </ul>
          </section>
          <section class="rounded-card border border-border bg-card p-4 shadow-card">
            <h2 class="mb-3 text-sm font-semibold">{{ tr('Выплаты по статьям —') }} {{ data.cashflow.filter((m) => m.outcome !== null).length }} {{ tr('из 12 мес.') }}</h2>
            <ul class="space-y-2">
              <li v-for="c in data.topOutcomeCategories" :key="c.title" class="text-sm">
                <div class="mb-0.5 flex items-baseline gap-2">
                  <span class="min-w-0 flex-1 truncate">{{ c.title }}</span>
                  <span class="shrink-0 tabular-nums text-muted-foreground">{{ money(c.value) }} {{ cur }}</span>
                </div>
                <div class="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div class="h-full rounded-full bg-[var(--chart-negative)]" :style="{ width: `${catShare(data.topOutcomeCategories, c.value)}%` }"></div>
                </div>
              </li>
              <li v-if="data.topOutcomeCategories.length === 0" class="text-sm text-muted-foreground">{{ tr('Нет данных') }}</li>
            </ul>
          </section>
        </div>

        <p class="mt-4 text-xs text-muted-foreground"> {{ tr('Источник — 1С:УНФ. Остатки — на текущий момент, движение — по дате платежа за последние 12 месяцев, переводы между своими счетами в поступления и выплаты не входят. Зарплата и налоги — по статьям ДДС с такими названиями. Прибыль — по начислению, как во вкладке «БДР».') }} </p>
    </template>
  </div>
</template>
