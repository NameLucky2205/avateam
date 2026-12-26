<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, type Funnel, type FunnelStage, type FunnelSource, type FunnelOwner } from './api';
import { openStages, outcomeTotals, stageConversions, stageSumLabel } from './reports/funnel-stages';
import { plural } from './documents/home-model';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import {
  Wallet, TrendingUp, Target, Layers, Trophy, XCircle,
  Filter, Users, GlassIcon,
} from '@/components/icons';

/** «1 сделка», «2 сделки», «5 сделок» — было «1 сделок», «2 сделок» (жучок №211, п. 3). */
const dealsWord = (n: number): string => plural(n, 'сделка', 'сделки', 'сделок');

// ---- props ----
const props = defineProps<{ objectTypeKey: string; teamId?: number | null }>();

// форматирование денег как в KanbanView/RecordsView: «123 456 ₽»
function money(n: number): string {
  return Math.round(n).toLocaleString('ru-RU') + ' ₽';
}
function pct(n: number): string {
  return `${Math.round(n)}%`;
}

// ---- state ----
const funnel = ref<Funnel | null>(null);
const loading = ref(false);
const error = ref('');

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    funnel.value = await api.funnel(props.objectTypeKey, props.teamId);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось загрузить отчёт';
    funnel.value = null;
  } finally {
    loading.value = false;
  }
}

watch(() => [props.objectTypeKey, props.teamId], load, { immediate: true });

// ---- KPI-карточки (иконка + крупное число + подпись) ----
interface Kpi {
  key: string;
  label: string;
  value: string;
  hint: string;
  icon: typeof Wallet;
  tone: 'primary' | 'success' | 'destructive' | 'neutral';
}

/*
 * Деньги — прочерком, если суммы нет ни у одной сделки: «Пайплайн 0 ₽» и
 * «Средний чек 0 ₽ по 0 сделкам» читались как «денег нет», а их просто не
 * вносили (жучок №120). Ноль — только когда суммы есть и в сумме ноль.
 */
function moneyOf(value: number, withAmount: number): string {
  return withAmount > 0 ? money(value) : '—';
}
const withAmountOf = (list: readonly FunnelStage[]): number => list.reduce((n, s) => n + (s.withAmount ?? s.count), 0);

const outcomes = computed(() => outcomeTotals(funnel.value?.byStatus ?? []));

const kpis = computed<Kpi[]>(() => {
  const f = funnel.value;
  if (!f) return [];
  const open = openStages(f.byStatus);
  const openCount = open.reduce((n, s) => n + s.count, 0);
  const openWithAmount = withAmountOf(open);
  const { won, lost, closed } = outcomes.value;
  return [
    {
      key: 'pipeline', label: 'Пайплайн', value: moneyOf(f.pipelineSum, openWithAmount),
      hint: openWithAmount === openCount ? `${dealsWord(openCount)} в работе` : `сумма у ${openWithAmount} из ${openCount} в работе`,
      icon: Wallet, tone: 'primary',
    },
    // Знаменатель называем прямо: средний чек считается по сделкам с суммой,
    // а не по всем подряд — иначе 116 сделок без суммы занижали его вшестеро.
    {
      key: 'avg',
      label: 'Средний чек',
      value: moneyOf(f.avg, f.withAmount ?? f.total.count),
      hint: f.withAmount ? `по ${f.withAmount} сделкам с суммой` : 'сумм у сделок нет',
      icon: TrendingUp,
      tone: 'neutral',
    },
    // Считается доля выигранных среди ЗАКРЫТЫХ сделок: подпись «выиграно / всего»
    // обещала другое, и 100% при двух выигранных из 118 читались как ошибка.
    {
      key: 'conv',
      label: 'Конверсия',
      // null — не закрылось ни одной сделки: «0%» читалось бы как провал.
      value: won.percent == null ? '—' : pct(won.percent),
      hint: closed ? `выиграно ${won.count} из ${closed} закрытых` : 'закрытых сделок нет',
      icon: Target,
      tone: 'primary',
    },
    { key: 'count', label: 'Сделок', value: f.total.count.toLocaleString('ru-RU'), hint: 'всего в воронке', icon: Layers, tone: 'neutral' },
    { key: 'won', label: 'Выиграно', value: stageSumLabel(won, money), hint: 'закрыто успешно', icon: Trophy, tone: 'success' },
    { key: 'lost', label: 'Проиграно', value: stageSumLabel(lost, money), hint: 'потеряно', icon: XCircle, tone: 'destructive' },
  ];
});

const KPI_VALUE_CLASS: Record<Kpi['tone'], string> = {
  primary: 'text-primary',
  success: 'text-[var(--success)]',
  destructive: 'text-destructive',
  neutral: 'text-foreground',
};
const KPI_ICON_WRAP_CLASS: Record<Kpi['tone'], string> = {
  primary: 'bg-primary/10 text-primary',
  success: 'bg-[var(--success)]/12 text-[var(--success)]',
  destructive: 'bg-destructive/10 text-destructive',
  neutral: 'bg-muted text-muted-foreground',
};

// ---- исход стадии — пометка сервера, по ней же считается конверсия (funnel-stages.ts) ----
// активные стадии воронки (без исходов) — центральный «вау»-элемент
const stages = computed<FunnelStage[]>(() => openStages(funnel.value?.byStatus ?? []));

// масштаб полос воронки берём по count верхней стадии (классическая трапеция),
// с запасным расчётом по sum, если все count нулевые
const funnelBasis = computed<'count' | 'sum'>(() => {
  const hasCount = stages.value.some((s) => s.count > 0);
  return hasCount ? 'count' : 'sum';
});
function stageMetric(s: FunnelStage): number {
  return funnelBasis.value === 'count' ? s.count : s.sum;
}
const funnelMax = computed<number>(() => {
  const vals = stages.value.map(stageMetric);
  return vals.length ? Math.max(...vals, 1) : 1;
});

// ширина полосы ∝ метрике относительно максимума; минимум 18% для читаемости трапеции
function stageWidth(s: FunnelStage): number {
  const ratio = stageMetric(s) / funnelMax.value;
  return Math.max(18, Math.round(ratio * 100));
}

// % перехода между стадиями — доля дошедших дальше (stageConversions, жучок №120)
const steps = computed(() => stageConversions(stages.value, outcomes.value.won.count));
function stepConversion(index: number): number | null {
  return steps.value[index]?.percent ?? null;
}
function stepTitle(index: number): string {
  const step = steps.value[index];
  return step ? `Дошли дальше: ${step.next} из ${step.reached} — сделки на следующих стадиях и выигранные` : '';
}

function stageColor(s: FunnelStage): string {
  return s.color || 'var(--primary)';
}

// ---- разбивка по источникам ----
const sources = computed<FunnelSource[]>(() =>
  [...(funnel.value?.bySource ?? [])].sort((a, b) => b.sum - a.sum),
);
const sourceMax = computed<number>(() => {
  const vals = sources.value.map((s) => s.sum);
  return vals.length ? Math.max(...vals, 1) : 1;
});
const sourceTotalSum = computed<number>(() =>
  sources.value.reduce((acc, s) => acc + s.sum, 0),
);
function sourceShare(s: FunnelSource): number {
  if (sourceTotalSum.value <= 0) return 0;
  return Math.round((s.sum / sourceTotalSum.value) * 100);
}
function sourceWidth(s: FunnelSource): number {
  return Math.max(4, Math.round((s.sum / sourceMax.value) * 100));
}
function sourceLabel(s: FunnelSource): string {
  return s.source && s.source.trim() ? s.source : 'Без источника';
}

// палитра для источников (циклическая, в фирменных тонах)
const SOURCE_PALETTE = [
  // ДС v3 · шаг 6в: категориальная палитра графиков — токены --color-data-1…8 (light/dark/HC).
  'var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)', 'var(--color-data-7)', 'var(--color-data-8)',
];
function sourceColor(index: number): string {
  return SOURCE_PALETTE[index % SOURCE_PALETTE.length] ?? 'var(--primary)';
}

// ---- по ответственным (топ) ----
const owners = computed<FunnelOwner[]>(() =>
  [...(funnel.value?.byOwner ?? [])].sort((a, b) => b.sum - a.sum || b.count - a.count).slice(0, 8),
);
const PLANFIX_OWNER_HINT = 'Исполнитель перенесён из Planfix по имени: учётной записи за ним нет, в «Мои» и уведомления эти сделки не попадают. Сопоставить имя с сотрудником — «Настройки → Данные → Исполнители из Planfix».';
const ownerMax = computed<number>(() => {
  const vals = owners.value.map((o) => o.sum);
  return vals.length ? Math.max(...vals, 1) : 1;
});
function ownerWidth(o: FunnelOwner): number {
  return Math.max(4, Math.round((o.sum / ownerMax.value) * 100));
}
function ownerLabel(o: FunnelOwner): string {
  return o.name && o.name.trim() ? o.name : 'Не назначен';
}
function ownerInitials(o: FunnelOwner): string {
  const name = ownerLabel(o);
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
}

// ---- пустое состояние ----
const isEmpty = computed<boolean>(() => {
  const f = funnel.value;
  if (!f) return true;
  return f.total.count === 0 && f.total.sum === 0 && f.wonSum === 0 && f.lostSum === 0;
});
</script>

<template>
  <div class="mx-auto max-w-6xl">
    <!-- Заголовок отчёта -->
    <header class="mb-5 flex items-center gap-3">
      <GlassIcon name="chart" :size="34" />
      <div class="min-w-0">
        <h2 class="text-lg font-semibold leading-tight text-foreground">Отчёт по воронке</h2>
        <p class="text-xs text-muted-foreground">CRM-аналитика продаж и конверсии</p>
      </div>
      <span v-if="loading" class="text-sm text-muted-foreground">обновление…</span>
      <div class="flex-1"></div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        :disabled="loading"
        @click="load"
      >
        <GlassIcon name="refresh" :size="17" :class="{ 'animate-spin': loading }" /> Обновить
      </Button>
    </header>

    <div v-if="error" class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {{ error }}
    </div>

    <!-- Пустое состояние -->
    <Card
      v-else-if="isEmpty && !loading"
      class="grid place-items-center px-6 py-16 text-center"
    >
      <GlassIcon name="chart" :size="44" class="mb-3" />
      <p class="text-base font-medium text-foreground">Пока нет данных для отчёта</p>
      <p class="mt-1 max-w-sm text-sm text-muted-foreground">
        Добавьте сделки с суммой и стадиями — здесь появится визуальная воронка, конверсия и разбивка по источникам.
      </p>
    </Card>

    <template v-else-if="funnel">
      <!-- ===== Верхние KPI-карточки ===== -->
      <section class="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Card
          v-for="k in kpis"
          :key="k.key"
          class="flex flex-col gap-2 p-4 transition-shadow hover:shadow-md"
        >
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{{ k.label }}</span>
            <span :class="['grid size-7 shrink-0 place-items-center rounded-md', KPI_ICON_WRAP_CLASS[k.tone]]">
              <component :is="k.icon" class="size-4" />
            </span>
          </div>
          <span :class="['text-2xl font-bold leading-none tabular-nums', KPI_VALUE_CLASS[k.tone]]">{{ k.value }}</span>
          <span class="text-xs text-muted-foreground">{{ k.hint }}</span>
        </Card>
      </section>

      <div class="grid gap-5 lg:grid-cols-3">
        <!-- ===== Визуальная воронка (центральный элемент) ===== -->
        <Card class="lg:col-span-2 overflow-hidden p-5">
          <div class="mb-4 flex items-center gap-2">
            <h3 class="text-sm font-semibold text-foreground">Воронка продаж</h3>
            <span class="text-xs text-muted-foreground">
              · масштаб по {{ funnelBasis === 'count' ? 'кол-ву сделок' : 'сумме' }}
            </span>
          </div>

          <div v-if="stages.length" class="space-y-2">
            <template v-for="(s, i) in stages" :key="s.statusKey">
              <!-- полоса стадии (сужается сверху вниз → трапеция-воронка) -->
              <div class="mx-auto" :style="{ width: stageWidth(s) + '%' }">
                <div
                  class="group relative overflow-hidden rounded-lg px-4 py-3 text-white shadow-sm transition-transform hover:scale-[1.01]"
                  :style="{
                    background: `linear-gradient(110deg, ${stageColor(s)}, color-mix(in oklch, ${stageColor(s)} 78%, #000 22%))`,
                  }"
                >
                  <div class="flex items-baseline gap-2">
                    <span class="truncate text-sm font-semibold">{{ s.statusName }}</span>
                    <span class="ml-auto shrink-0 rounded bg-white/20 px-1.5 py-0.5 text-xs font-bold tabular-nums">
                      {{ s.count }}
                    </span>
                  </div>
                  <div class="mt-0.5 text-xs font-medium tabular-nums text-white/90">{{ stageSumLabel(s, money) }}</div>
                </div>
              </div>

              <!-- % конверсии перехода между стадиями -->
              <div
                v-if="stepConversion(i) !== null"
                class="flex items-center justify-center"
              >
                <span
                  class="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
                  :title="stepTitle(i)"
                >
                  <TrendingUp class="size-3" :class="(stepConversion(i) ?? 0) >= 50 ? 'text-[var(--success)]' : 'text-muted-foreground'" />
                  {{ stepConversion(i) }}%
                </span>
              </div>
            </template>
          </div>

          <div v-else class="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
            Нет активных стадий воронки
          </div>

          <!-- Исход: выиграно / проиграно -->
          <div v-if="outcomes.won.configured || outcomes.lost.configured" class="mt-5 grid grid-cols-2 gap-3 border-t border-border pt-4">
            <div class="flex items-center gap-3 rounded-lg bg-[var(--success)]/8 px-3 py-2.5">
              <span class="grid size-9 shrink-0 place-items-center rounded-md bg-[var(--success)]/15 text-[var(--success)]">
                <Trophy class="size-4.5" />
              </span>
              <div class="min-w-0">
                <div class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Выиграно</div>
                <div class="text-base font-bold tabular-nums text-[var(--success)]">{{ stageSumLabel(outcomes.won, money) }}</div>
                <div v-if="outcomes.won.configured" class="text-xs text-muted-foreground">
                  {{ dealsWord(outcomes.won.count) }}
                  <span v-if="outcomes.won.percent != null">· {{ pct(outcomes.won.percent) }} закрытых</span>
                </div>
              </div>
            </div>
            <div class="flex items-center gap-3 rounded-lg bg-destructive/8 px-3 py-2.5">
              <span class="grid size-9 shrink-0 place-items-center rounded-md bg-destructive/15 text-destructive">
                <XCircle class="size-4.5" />
              </span>
              <div class="min-w-0">
                <div class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Проиграно</div>
                <div class="text-base font-bold tabular-nums text-destructive">{{ stageSumLabel(outcomes.lost, money) }}</div>
                <div v-if="outcomes.lost.configured" class="text-xs text-muted-foreground">
                  {{ dealsWord(outcomes.lost.count) }}
                  <span v-if="outcomes.lost.percent != null">· {{ pct(outcomes.lost.percent) }} закрытых</span>
                </div>
              </div>
            </div>
          </div>
        </Card>

        <!-- ===== Правая колонка: источники + ответственные ===== -->
        <div class="space-y-5">
          <!-- Разбивка по источникам -->
          <Card class="p-5">
            <div class="mb-4 flex items-center gap-2">
              <Filter class="size-4 text-muted-foreground" />
              <h3 class="text-sm font-semibold text-foreground">Источники</h3>
            </div>

            <ul v-if="sources.length" class="space-y-3">
              <li v-for="(s, i) in sources" :key="s.source || ('src-' + i)" class="space-y-1.5">
                <div class="flex items-center gap-2 text-xs">
                  <span class="size-2.5 shrink-0 rounded-full" :style="{ background: sourceColor(i) }"></span>
                  <span class="truncate font-medium text-foreground">{{ sourceLabel(s) }}</span>
                  <span class="ml-auto shrink-0 tabular-nums text-muted-foreground">{{ s.count }}</span>
                </div>
                <div class="h-2 overflow-hidden rounded-full bg-muted">
                  <div
                    class="h-full rounded-full transition-[width] duration-200"
                    :style="{ width: sourceWidth(s) + '%', background: sourceColor(i) }"
                  ></div>
                </div>
                <div class="flex items-center justify-between text-xs tabular-nums">
                  <span class="font-medium text-foreground">{{ money(s.sum) }}</span>
                  <span class="text-muted-foreground">{{ sourceShare(s) }}%</span>
                </div>
              </li>
            </ul>
            <p v-else class="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
              Нет данных по источникам
            </p>
          </Card>

          <!-- По ответственным -->
          <Card class="p-5">
            <div class="mb-4 flex items-center gap-2">
              <Users class="size-4 text-muted-foreground" />
              <h3 class="text-sm font-semibold text-foreground">Ответственные</h3>
            </div>

            <ul v-if="owners.length" class="space-y-3">
              <li v-for="(o, i) in owners" :key="o.userId ?? ('owner-' + i)" class="flex items-center gap-3">
                <span class="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                  {{ ownerInitials(o) }}
                </span>
                <div class="min-w-0 flex-1">
                  <div class="flex items-baseline gap-2">
                    <span class="truncate text-sm font-medium" :class="o.planfix ? 'text-muted-foreground' : 'text-foreground'" :title="o.planfix ? PLANFIX_OWNER_HINT : undefined">{{ ownerLabel(o) }}</span>
                    <span class="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{{ o.count }}</span>
                  </div>
                  <Progress :model-value="ownerWidth(o)" class="mt-1 h-1.5" />
                  <div class="mt-1 text-xs font-medium tabular-nums text-foreground">{{ o.sum ? money(o.sum) : '—' }}</div>
                </div>
              </li>
            </ul>
            <p v-else class="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
              Нет данных по ответственным
            </p>
          </Card>
        </div>
      </div>
    </template>
  </div>
</template>
