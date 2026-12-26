<script setup lang="ts">
import FinanceLoadError from './FinanceLoadError.vue';
import { useFinanceLoad } from './use-finance-load';
// Оценка покрытия всех обязательств, включая старые остатки до сверки.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api, type LiquidityReport } from '../api';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Check, ClipboardCopy, Loader2, RefreshCw } from '@/components/icons';
import { NORMS, issuesText, percent, tone } from './liquidity-view';
import { formatNumber, intlLocale, t } from '@/i18n';

const copied = ref<'' | 'ok' | 'fail'>('');
const { report, loading, refreshing, error, load } = useFinanceLoad<LiquidityReport>(
  (fresh) => api.finance.liquidity(fresh), t('Не удалось загрузить данные из 1С'),
);
onMounted(() => { void load(); });

const money = (v: number | null) => (v === null ? '—' : formatNumber(v, { maximumFractionDigits: 2 }));
const TONE = { ok: 'text-[var(--tone-success-fg)]', low: 'text-[var(--tone-warning-fg)]', none: 'text-muted-foreground' };
const asOfLabel = computed(() => {
  const iso = report.value?.asOf;
  return iso ? t('данные 1С на {v0}', { v0: new Date(iso).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' }) }) : '';
});

let copiedTimer: ReturnType<typeof setTimeout> | undefined;
async function copyIssues(): Promise<void> {
  if (!report.value) return;
  try {
    await navigator.clipboard.writeText(issuesText(report.value.issues, report.value.today, (v) => money(v)));
    copied.value = 'ok';
  } catch {
    copied.value = 'fail';
  }
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copied.value = ''; }, 3000);
}
onBeforeUnmount(() => clearTimeout(copiedTimer));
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
        :title="t('Заново спросить 1С об остатках денег, расчётах, зарплате, налогах, запасах и кредитах. В 1С ничего не меняется.')"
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

      <!-- главный ответ -->
      <section class="mb-4 rounded-card border border-border bg-card p-4 shadow-card" aria-labelledby="liq-answer">
        <h2 id="liq-answer" class="text-base"> {{ t('Денег сейчас') }} <b class="tabular-nums">{{ money(report.totals.cash) }} ₽</b>{{ t('. Всего обязательств по данным 1С') }} <b class="tabular-nums">{{ money(report.totals.debts) }} ₽</b>.
          <template v-if="report.ratios.absolute !== null"> {{ t('Сегодняшних денег хватит на') }} <b :class="TONE[tone(report.ratios.absolute, NORMS.absolute)]">{{ percent(report.ratios.absolute) }}</b> {{ t('этих долгов, а вместе с тем, что должны покупатели, — на') }} <b :class="TONE[tone(report.ratios.quick, NORMS.quick)]">{{ percent(report.ratios.quick) }}</b>.
          </template>
          <template v-else-if="report.missing.length">{{ t('Не всё прочитано из 1С — на сколько хватит денег, сейчас не считаем, чтобы не успокоить зря.') }}</template>
        </h2>
        <div class="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <div class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{{ t('Денег хватит на') }}</div>
            <div class="text-2xl font-bold tabular-nums" :class="TONE[tone(report.ratios.absolute, NORMS.absolute)]">{{ percent(report.ratios.absolute) }}</div>
            <div class="text-xs text-muted-foreground"><span v-if="tone(report.ratios.absolute, NORMS.absolute) === 'low'" class="text-[var(--tone-warning-fg)]">{{ t('ниже обычного ·') }} </span>{{ t('обязательств · обычно от 20% · абсолютная ликвидность') }}</div>
          </div>
          <div>
            <div class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{{ t('С долгами покупателей') }}</div>
            <div class="text-2xl font-bold tabular-nums" :class="TONE[tone(report.ratios.quick, NORMS.quick)]">{{ percent(report.ratios.quick) }}</div>
            <div class="text-xs text-muted-foreground"><span v-if="tone(report.ratios.quick, NORMS.quick) === 'low'" class="text-[var(--tone-warning-fg)]">{{ t('ниже обычного ·') }} </span>{{ t('обычно от 100% · быстрая ликвидность') }}</div>
          </div>
          <div>
            <div class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{{ t('С авансами поставщикам') }}</div>
            <div class="text-2xl font-bold tabular-nums" :class="TONE[tone(report.ratios.current, NORMS.current)]">{{ percent(report.ratios.current) }}</div>
            <div class="text-xs text-muted-foreground"><span v-if="tone(report.ratios.current, NORMS.current) === 'low'" class="text-[var(--tone-warning-fg)]">{{ t('ниже обычного ·') }} </span>{{ t('обычно от 150% · текущая ликвидность') }}</div>
          </div>
          <div>
            <div class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{{ t('Запас прочности') }}</div>
            <div class="text-2xl font-bold tabular-nums" :class="report.totals.workingCapital < 0 ? 'text-[var(--tone-danger-fg)]' : ''">{{ money(report.totals.workingCapital) }} ₽</div>
            <div class="text-xs text-muted-foreground">{{ t('всё, что у нас есть, минус обязательства · оборотный капитал') }}</div>
          </div>
        </div>
        <p v-if="report.missing.length" class="mt-3 text-xs text-[var(--tone-warning-fg)]"> {{ t('Из 1С не прочитано:') }} {{ report.missing.join(', ') }} {{ t('— цифры неполные.') }} </p>
        <p class="mt-2 text-xs text-muted-foreground"> {{ t('Оценка включает все открытые обязательства и кредиты целиком. График платежей неизвестен.') }}<template v-if="report.noAccruals"> {{ t('Зарплаты и налогов в обязательствах нет: в 1С их не начисляют, поэтому на деле денег хватит на меньшую долю.') }}</template>
        </p>
      </section>

      <!-- есть и должны -->
      <div class="mb-4 grid gap-3 md:grid-cols-2">
        <section v-for="side in ([['assets', t('Что у нас есть'), report.totals.current], ['liabilities', t('Наши обязательства'), report.totals.debts]] as const)"
          :key="side[0]" class="rounded-card border border-border bg-card shadow-card" :aria-labelledby="`liq-${side[0]}`">
          <h2 :id="`liq-${side[0]}`" class="flex items-baseline border-b border-border px-4 py-2 text-sm font-semibold">
            {{ side[1] }}<span class="flex-1"></span><span class="tabular-nums">{{ money(side[2]) }} ₽</span>
          </h2>
          <ul class="divide-y divide-border/60 text-sm">
            <li v-for="l in report[side[0]]" :key="l.key" class="flex items-baseline gap-2 px-4 py-1.5">
              <span class="min-w-0">
                {{ l.title }}
                <span class="block text-xs text-muted-foreground">{{ l.hint }}</span>
              </span>
              <span class="flex-1"></span>
              <span class="tabular-nums" :class="l.amount < 1 ? 'text-muted-foreground/60' : ''">{{ l.amount < 1 ? '—' : money(l.amount) }}</span>
            </li>
          </ul>
        </section>
      </div>

      <!-- не закрыто в 1С -->
      <section class="rounded-card border border-[var(--tone-warning-border)] bg-card shadow-card" aria-labelledby="liq-issues">
        <div class="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <h2 id="liq-issues" class="text-sm font-semibold">{{ t('Что нужно сверить в 1С') }}</h2>
          <span class="text-sm tabular-nums text-muted-foreground">{{ money(report.issuesTotal) }} ₽</span>
          <span class="flex-1"></span>
          <Button
            v-if="report.issues.length" type="button"
            variant="outline" size="xs"
            :title="t('Скопировать список, чтобы отправить бухгалтеру')"
            @click="copyIssues"
          >
            <Check v-if="copied === 'ok'" class="size-3.5 text-[var(--tone-success-fg)]" />
            <ClipboardCopy v-else class="size-3.5" />
            <span aria-live="polite">{{ copied === 'ok' ? t('Скопировано') : copied === 'fail' ? t('Не удалось скопировать') : t('Скопировать для бухгалтера') }}</span>
          </Button>
        </div>
        <p v-if="report.issues.length === 0" class="px-4 py-6 text-center text-sm text-muted-foreground">{{ t('Всё закрыто.') }}</p>
        <div v-else class="max-h-[70vh] overflow-auto">
          <table class="w-full min-w-[640px] border-collapse text-sm">
            <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
              <tr class="border-b border-border text-xs text-muted-foreground">
                <th class="px-4 py-1.5 text-left font-medium">{{ t('Что') }}</th>
                <th class="px-2 py-1.5 text-right font-medium">{{ t('Сумма') }}</th>
                <th class="px-4 py-1.5 text-left font-medium">{{ t('Что сделать в 1С') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="i in report.issues" :key="i.key" class="border-b border-border/60 align-top">
                <td class="px-4 py-1.5">{{ i.title }}</td>
                <td class="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">{{ money(i.amount) }}</td>
                <td class="px-4 py-1.5 text-muted-foreground">{{ i.action }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="px-4 py-2 text-xs text-muted-foreground"> {{ t('Наши долги старше года уже учтены в обязательствах. Долги нам старше года исключены из активов до сверки.') }} </p>
      </section>

      <p v-if="report.dividends" class="mt-3 text-sm"> {{ t('Выплачено собственникам (статьи ДДС «дивиденды»):') }} <template v-for="(d, n) in report.dividends" :key="d.year">{{ n ? ', ' : '' }}{{ d.year }} — <b class="tabular-nums">{{ money(d.amount) }} ₽</b></template>.
      </p>
      <p class="mt-2 text-[11px] text-muted-foreground"> {{ t('Деньги — регистр «Денежные средства» на сегодня. В активах учтены расчёты до года, в обязательствах — все открытые остатки. Возраст начисления не определяет срок оплаты или просрочку. Кредиты — основной долг и проценты по регистру кредитов и займов.') }} <template v-if="report.noAccruals">{{ t('Зарплаты и налогов к уплате в 1С нет — их там не начисляют, поэтому в обязательствах их нет; обычные выплаты по ним видны в «Календаре».') }}</template> {{ t('Запасы в расчёт не взяты: в деньги они превращаются не сразу, а суммы по ним в 1С требуют сверки.') }} </p>
    </template>
  </div>
</template>
