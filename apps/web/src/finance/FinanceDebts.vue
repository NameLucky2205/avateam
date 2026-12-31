<script setup lang="ts">
import FinanceLoadError from './FinanceLoadError.vue';
import { useFinanceLoad } from './use-finance-load';
// Долги из 1С:УНФ: кто должен нам и кому должны мы — по контрагентам и давности.
// Остаток свёрнут по контрагенту (долг минус аванс), давность — по последним
// начислениям.
import { computed, onMounted, ref } from 'vue';
import { api, type DebtGroup, type DebtSide, type DebtsReport } from '../api';
import { Button } from '@/components/ui/button';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Loader2, RefreshCw } from '@/components/icons';
import { AGE_LABELS, GROUP_ORDER, groupHint, groupTitle, oldShare } from './settlements-view';
import { formatNumber, intlLocale, t } from '@/i18n';

const emit = defineEmits<{ 'open-record': [id: number] }>();

const SIDES: Array<{ id: DebtSide; title: string }> = [
  { id: 'receivable', title: t('Нам должны') }, { id: 'payable', title: t('Мы должны') },
];
/** Цвет колонки давности — от свежего к старому. */
const AGE_TONES = ['bg-[var(--chart-positive)]', 'bg-[var(--color-data-3)]', 'bg-[var(--color-warning-icon)]', 'bg-[var(--chart-negative)]'];
const ROWS_SHOWN = 25;
/** Предупреждать о незакрытых расчётах, когда старше года — заметная доля. */
const OLD_SHARE_WARN = 20;

const side = ref<DebtSide>('receivable');
const group = ref<DebtGroup | null>(null);
const showAll = ref(false);
const { report, loading, refreshing, error, load } = useFinanceLoad<DebtsReport>(
  (fresh) => api.finance.debts(fresh), t('Не удалось загрузить долги из 1С'),
);
onMounted(() => { void load(); });

function choose(s: DebtSide, g: DebtGroup | null = null): void {
  side.value = s;
  group.value = g;
  showAll.value = false;
}

const money = (v: number) => formatNumber(Math.round(v), { maximumFractionDigits: 0 });
const totalOf = (s: DebtSide) => (s === 'receivable' ? report.value?.receivable : report.value?.payable);
const rows = computed(() => (report.value?.rows ?? []).filter((r) => r.side === side.value && (!group.value || r.group === group.value)));
const shown = computed(() => (showAll.value ? rows.value : rows.value.slice(0, ROWS_SHOWN)));
const shownTotal = computed(() => AGE_LABELS.map((_, i) => rows.value.reduce((s, r) => s + (r.byAge[i] ?? 0), 0)));
const asOfLabel = computed(() => {
  const iso = report.value?.asOf;
  if (!iso) return '';
  return t('данные 1С на {v0}', { v0: new Date(iso).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' }) });
});
const width = (part: number, whole: number) => `${whole > 0 ? Math.max(0, (part / whole) * 100) : 0}%`;
</script>

<template>
  <div>
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <span class="text-xs text-muted-foreground">{{ asOfLabel }}</span>
      <span class="flex-1"></span>
      <Button
        type="button"
        variant="default"
        size="sm"
        :disabled="refreshing || loading"
        :title="t('Заново спросить 1С о расчётах с покупателями, поставщиками и прочими. В 1С ничего не меняется.')"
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

      <!-- итоги по сторонам -->
      <div class="mb-4 grid gap-3 md:grid-cols-2">
        <section
          v-for="s in SIDES" :key="s.id" class="rounded-card border bg-card p-4 shadow-card"
          :class="side === s.id ? 'border-primary' : 'border-border'" :aria-labelledby="`debts-${s.id}`"
        >
          <Button type="button" variant="ghost" class="h-auto w-full justify-start items-baseline gap-2 p-0 text-left hover:bg-transparent active:bg-transparent" @click="choose(s.id)">
            <ArrowDownLeft v-if="s.id === 'receivable'" class="size-4 self-center text-[var(--tone-success-fg)]" />
            <ArrowUpRight v-else class="size-4 self-center text-[var(--tone-danger-fg)]" />
            <h2 :id="`debts-${s.id}`" class="text-sm font-semibold">{{ s.title }}</h2>
            <span class="flex-1"></span>
            <span class="text-2xl font-bold tabular-nums">{{ money(totalOf(s.id)?.amount ?? 0) }} ₽</span>
          </Button>
          <!-- давность: доля каждой колонки в итоге -->
          <div class="mt-3 flex h-2 overflow-hidden rounded-full bg-muted" role="img" :aria-label="t('{v0} по давности', { v0: s.title })">
            <div v-for="(v, i) in totalOf(s.id)?.byAge ?? []" :key="i" :class="AGE_TONES[i]" :style="{ width: width(v, totalOf(s.id)?.amount ?? 0) }"></div>
          </div>
          <dl class="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs sm:grid-cols-4">
            <div v-for="(label, i) in AGE_LABELS" :key="label">
              <dt class="flex items-center gap-1 text-muted-foreground"><span class="inline-block size-2 rounded-full" :class="AGE_TONES[i]"></span>{{ t(label) }}</dt>
              <dd class="tabular-nums">{{ money(totalOf(s.id)?.byAge[i] ?? 0) }}</dd>
            </div>
          </dl>
          <ul class="mt-3 space-y-0.5 border-t border-border pt-2 text-sm">
            <li v-for="g in GROUP_ORDER[s.id]" :key="g">
              <Button type="button" variant="ghost" size="xs" class="h-auto min-h-6 w-full justify-start items-baseline gap-2 px-1 py-0.5 text-left text-sm font-normal" :title="groupHint(s.id, g)" @click="choose(s.id, g)">
                <span>{{ groupTitle(s.id, g) }}</span>
                <span v-if="report.missing.includes(g)" class="text-xs text-[var(--tone-warning-fg)]">{{ t('не прочитано') }}</span>
                <span class="flex-1"></span>
                <span class="tabular-nums">{{ money(totalOf(s.id)?.byGroup[g] ?? 0) }}</span>
              </Button>
            </li>
          </ul>
          <p v-if="oldShare(totalOf(s.id)?.byAge ?? [], totalOf(s.id)?.amount ?? 0) >= OLD_SHARE_WARN" class="mt-2 text-xs text-[var(--tone-warning-fg)]"> {{ t('Старше года —') }} {{ oldShare(totalOf(s.id)?.byAge ?? [], totalOf(s.id)?.amount ?? 0) }}{{ t('%. Так обычно выглядят расчёты, не закрытые в 1С: акт или накладная не проведены, оплата не зачтена. Вопрос бухгалтеру.') }} </p>
        </section>
      </div>

      <!-- контрагенты -->
      <div class="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <h2 class="font-semibold">{{ SIDES.find((s) => s.id === side)?.title }}</h2>
        <div class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5" role="group" :aria-label="t('Вид расчётов')">
          <Button
            v-for="g in [null, ...GROUP_ORDER[side]]" :key="g ?? 'all'" type="button"
            variant="ghost" size="xs" :selected="group === g" :aria-pressed="group === g"
            @click="choose(side, g)"
          >{{ g ? groupTitle(side, g) : t('Все') }}</Button>
        </div>
        <span class="text-xs text-muted-foreground">{{ t('контрагентов:') }} {{ rows.length }}</span>
      </div>
      <p v-if="rows.length === 0" class="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
        {{ (group ? report.missing.includes(group) : report.missing.length === 3) ? t('Расчёты из 1С не прочитаны — см. сообщение выше.') : t('Долгов нет.') }}
      </p>
      <div v-else class="max-h-[70vh] overflow-auto rounded-card border border-border bg-card shadow-card">
        <table class="w-full min-w-[720px] border-collapse text-sm tabular-nums">
          <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
            <tr class="border-b border-border text-xs text-muted-foreground">
              <th class="px-3 py-2 text-left font-medium">{{ t('Контрагент') }}</th>
              <th class="px-2 py-2 text-right font-medium">{{ t('Всего') }}</th>
              <th v-for="label in AGE_LABELS" :key="label" class="px-2 py-2 text-right font-medium">{{ t(label) }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in shown" :key="`${r.group}:${r.ref}`" class="border-b border-border/60">
              <td class="max-w-[320px] px-3 py-1">
                <div class="flex min-w-0 items-center gap-1.5">
                  <Button
                    v-if="r.counterpartyId"
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto min-h-6 max-w-full justify-start p-0 text-left text-sm font-normal"
                    :title="t('Открыть карточку контрагента: {v0}', { v0: r.title })"
                    @click="emit('open-record', r.counterpartyId)"
                  >
                    <span class="truncate">{{ r.title }}</span>
                  </Button>
                  <div v-else class="truncate" :title="r.title">{{ r.title }}</div>
                  <Button
                    v-if="r.caseId"
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto min-h-6 shrink-0 p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                    :title="t('Открыть сделку или договор #{v0}', { v0: r.caseId })"
                    @click="emit('open-record', r.caseId)"
                  >#{{ r.caseId }}</Button>
                </div>
                <div v-if="!group" class="text-xs text-muted-foreground">{{ groupTitle(r.side, r.group) }}</div>
              </td>
              <td class="px-2 py-1 text-right font-medium">{{ money(r.amount) }}</td>
              <td
                v-for="(v, i) in r.byAge" :key="i" class="px-2 py-1 text-right"
                :class="v < 1 ? 'text-muted-foreground/50' : i === AGE_LABELS.length - 1 ? 'text-[var(--tone-danger-fg)]' : ''"
              >{{ v < 1 ? '—' : money(v) }}</td>
            </tr>
            <tr v-if="rows.length > shown.length">
              <td :colspan="AGE_LABELS.length + 2" class="px-3 py-1">
                <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs" @click="showAll = true">{{ t('Показать все — ещё') }} {{ rows.length - shown.length }}</Button>
              </td>
            </tr>
            <tr class="font-semibold">
              <td class="px-3 py-1.5">{{ t('Итого') }}</td>
              <td class="px-2 py-1.5 text-right">{{ money(rows.reduce((s, r) => s + r.amount, 0)) }}</td>
              <td v-for="(v, i) in shownTotal" :key="i" class="px-2 py-1.5 text-right">{{ money(v) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="mt-2 text-xs text-muted-foreground"> {{ t('Остатки регистров 1С:УНФ «Расчёты с покупателями», «Расчёты с поставщиками» и «Расчёты с прочими контрагентами» на сегодня, свёрнутые по контрагенту: долг по актам и накладным минус авансы. Давность — по последним начислениям: оплаты гасят самые старые долги, а то, что за год не начислялось, — «старше года». Остатки меньше рубля не показаны.') }} </p>
    </template>
  </div>
</template>
