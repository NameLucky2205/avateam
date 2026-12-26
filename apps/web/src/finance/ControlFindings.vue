<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { ControlFinding, FinanceControlReport, FinanceReview } from '../api';
import { monthTitle } from './money-view';
import ControlReview from './ControlReview.vue';

const ALL = '__all__';

const props = defineProps<{ report: FinanceControlReport; prepareTask?: (title: string) => void }>();
const emit = defineEmits<{ 'open-record': [id: number]; editing: [value: boolean]; denied: [error: unknown] }>();
const reviews = ref<Partial<Record<string, FinanceReview>>>({ ...props.report.reviews });
const labels = {
  reconciliation: 'Сверка баз', duplicate: 'Возможные дубли', closing: 'Закрывающие документы',
  agreement: 'Без договора', recurring: 'Регулярные платежи',
} as const;
const stateNames = { open: 'К проверке', in_progress: 'В работе', done: 'Проверено' };
const recurringNames = { paid: 'Оплачено', missing: 'Не найдено', expected: 'Ожидается', check: 'Сверьте сумму' };
const selected = ref('');
const locked = ref(false);
function setLocked(value: boolean) {
  locked.value = value;
  emit('editing', value);
}
onScopeDispose(() => { if (locked.value) emit('editing', false); });
const mode = ref<'findings' | 'recurring'>('findings');
const kind = ref<ControlFinding['kind'] | ''>('');
const state = ref<'active' | FinanceReview['status'] | ''>('active');
const source = ref<ControlFinding['source'] | ''>('');
const search = ref('');
const query = computed(() => search.value.trim().toLocaleLowerCase('ru'));
const stateOf = (id: string) => reviews.value[id]?.status ?? 'open';
const active = computed(() => props.report.findings.filter(f => stateOf(f.id) !== 'done').length);
const history = computed(() => props.report.recurring.filter(item => [item.party, item.label].some(matches)));
const historyMonths = computed(() => [...new Set(props.report.recurring.flatMap(r => r.history.map(h => h.month)))].sort());
const PAGE = 30;
const limit = ref(PAGE);
function matches(text: string) { return !query.value || text.toLocaleLowerCase('ru').includes(query.value); }
const visible = computed(() => props.report.findings.filter(f => {
  // После сверки версий держим черновик открытым даже при смене статуса в ERP.
  if (f.id === selected.value) return true;
  if ((kind.value && f.kind !== kind.value) || (source.value && source.value !== f.source)) return false;
  const current = stateOf(f.id);
  if (state.value && (state.value === 'active' ? current === 'done' : current !== state.value)) return false;
  return [f.label, f.description, f.party, f.document, f.purpose, reviews.value[f.id]?.comment ?? ''].some(matches);
}).sort((a, b) => Number(b.severity === 'high') - Number(a.severity === 'high') || b.date.localeCompare(a.date)));
const hasFilters = computed(() => query.value || (mode.value === 'findings' && (kind.value || source.value || state.value !== 'active')));
function reset() { kind.value = ''; state.value = 'active'; source.value = ''; search.value = ''; }
watch([mode, kind, source, state, search], () => { limit.value = PAGE; selected.value = ''; });
function selectMode(next: 'findings' | 'recurring') { mode.value = next; search.value = ''; }
const saved = ref('');
function onSave(id: string, value: FinanceReview) {
  reviews.value[id] = value;
  selected.value = '';
  setLocked(false);
  saved.value = 'Сохранено в ERP · ' + stateNames[value.status] + (value.taskId ? ' · Задача №' + value.taskId : '');
}
const nf = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (n: number | null, currency: string) => n == null ? '—' : nf.format(n) + ' ' + (currency === 'RUB' ? '₽' : currency);
const date = (d: string) => d.slice(0, 10).split('-').reverse().join('.');
const summary = computed(() => {
  const s = props.report.summary;
  return [
    ['Бухгалтерия', s.accounting], ['УНФ', s.unf], ['Подтверждено пар', s.matched],
    ['Без пары в УНФ', s.accountingOnly], ['Без пары в Бухгалтерии', s.unfOnly],
  ] as const;
});
</script>

<template>
  <h2 class="mb-2 text-base font-semibold">Сверка банковских операций</h2>
  <div v-if="report.configured === false" role="status" class="rounded-card border border-border bg-card p-6 text-center text-sm text-muted-foreground shadow-card">
    Сверка банковских операций станет доступна после настройки подключения к 1С:Бухгалтерии.
  </div>
  <template v-else>
  <dl class="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
    <div v-for="[title, value] in summary" :key="title" class="rounded-card border border-border bg-card p-3 shadow-card">
      <dt class="text-xs text-muted-foreground">{{ title }}</dt>
      <dd class="mt-1 text-xl font-semibold tabular-nums">{{ value ?? '—' }}</dd>
    </div>
  </dl>
  <p v-if="report.summary.exactPayments != null && report.summary.matched != null && report.summary.exactPayments > report.summary.matched"
    class="mb-1 text-sm text-muted-foreground">
    Совпадений по дате, направлению, сумме, валюте и назначению — {{ report.summary.exactPayments }}.
    Из них нужно дополнительно сверить контрагента — {{ report.summary.exactPayments - report.summary.matched }}.
  </p>
  <p class="mb-4 text-sm text-muted-foreground">
    Операции двух баз не складываются. В список без пары попадают и неоднозначные совпадения.
    Один платёж может требовать нескольких проверок. Прочерк означает, что данных нет.
  </p>
  <div class="mb-3 flex flex-wrap items-center gap-2">
    <div class="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5">
      <Button v-for="name in (['findings', 'recurring'] as const)" :key="name" type="button" :disabled="locked"
        variant="ghost" size="xs" :selected="mode === name" :aria-pressed="mode === name"
        @click="selectMode(name)">
        {{ name === 'findings' ? 'Требуют проверки · ' + active : 'Регулярные платежи · ' + report.recurring.length }}
      </Button>
    </div>
    <p v-if="!report.canReview" class="text-xs text-muted-foreground">Доступ только для просмотра</p>
  </div>
  <fieldset :disabled="locked" class="mb-3 flex min-w-0 flex-wrap gap-2 text-sm disabled:opacity-60">
    <legend class="sr-only">Фильтры</legend>
    <input v-model="search" type="search" aria-label="Поиск по проверкам" :placeholder="mode === 'findings' ? 'Контрагент, номер, назначение или комментарий' : 'Контрагент или платёж'"
      class="min-w-0 flex-auto rounded-md border border-border bg-background px-3 py-1.5">
    <template v-if="mode === 'findings'">
      <Select
        :model-value="kind || ALL"
        :disabled="locked"
        @update:model-value="(v) => { kind = v === ALL ? '' : (String(v) as ControlFinding['kind']); }"
      >
        <SelectTrigger aria-label="Вид проверки" class="w-auto min-w-[11rem]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="ALL">Все виды проверок</SelectItem>
          <SelectItem v-for="(label, key) in labels" :key="key" :value="key">{{ label }}</SelectItem>
        </SelectContent>
      </Select>
      <Select
        :model-value="source || ALL"
        :disabled="locked"
        @update:model-value="(v) => { source = v === ALL ? '' : (String(v) as ControlFinding['source']); }"
      >
        <SelectTrigger aria-label="Источник" class="w-auto min-w-[9rem]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="ALL">Обе базы</SelectItem>
          <SelectItem value="accounting">Бухгалтерия</SelectItem>
          <SelectItem value="unf">УНФ</SelectItem>
        </SelectContent>
      </Select>
      <Select
        :model-value="state || ALL"
        :disabled="locked"
        @update:model-value="(v) => { state = v === ALL ? '' : (String(v) as 'active' | FinanceReview['status']); }"
      >
        <SelectTrigger aria-label="Статус проверки" class="w-auto min-w-[10rem]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="active">Незакрытые</SelectItem>
          <SelectItem :value="ALL">Все статусы</SelectItem>
          <SelectItem v-for="(label, key) in stateNames" :key="key" :value="key">{{ label }}</SelectItem>
        </SelectContent>
      </Select>
    </template>
    <Button v-if="hasFilters" type="button" variant="link" size="sm" class="h-auto px-0 py-0" @click="reset">Сбросить фильтры</Button>
  </fieldset>
  <template v-if="mode === 'findings'">
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground" aria-live="polite">
      <span>Найдено {{ visible.length }} из {{ report.findings.length }}</span>
      <span v-if="saved" class="font-medium text-[var(--tone-success-fg)]">{{ saved }}</span>
    </div>
    <p v-if="!visible.length" class="py-12 text-center text-sm text-muted-foreground" role="status">
      {{ hasFilters ? 'По этим условиям проверок нет.' : report.warnings.length ? 'По доступным данным открытых вопросов нет. Проверьте предупреждения.' : 'Нет открытых вопросов за этот месяц.' }}
    </p>
    <div v-else class="space-y-2">
      <article v-for="f in visible.slice(0, limit)" :key="f.id" class="rounded-card border border-border bg-card shadow-card">
        <Button type="button" variant="ghost" :disabled="locked" :aria-expanded="selected === f.id" :aria-controls="selected === f.id ? 'finance-review' : undefined"
          class="grid h-auto w-full grid-cols-1 items-center gap-1.5 rounded-[var(--radius-surface-card)] px-3 py-2.5 text-left text-sm font-normal whitespace-normal md:grid-cols-[minmax(9rem,1fr)_minmax(0,1.3fr)_auto_auto]"
          @click="selected = selected === f.id ? '' : f.id; saved = ''">
          <span>
            <span v-if="f.severity === 'high' && stateOf(f.id) !== 'done'" class="mr-1 text-xs font-medium text-[var(--tone-danger-fg)]">Важно</span>
            <span class="font-medium">{{ f.label }}</span>
            <span class="mt-0.5 block text-xs text-muted-foreground">
              {{ f.source === 'accounting' ? 'Бухгалтерия' : 'УНФ' }} · {{ date(f.date) }} {{ f.document ? '· № ' + f.document : '' }}
            </span>
          </span>
          <span class="truncate md:px-2">{{ f.party || f.purpose || 'Контрагент не указан' }}</span>
          <span class="whitespace-nowrap tabular-nums">
            <span class="block text-xs text-muted-foreground">{{ f.kind === 'recurring' ? 'Последняя оплата' : f.direction === 'income' ? 'Поступление' : 'Списание' }}</span>
            {{ sum(f.amount, f.currency) }}
          </span>
          <span class="flex items-center justify-between gap-3 text-xs md:ml-4 md:min-w-28">
            <span>{{ stateNames[stateOf(f.id)] }}</span>
            <span aria-hidden="true">{{ selected === f.id ? '−' : '+' }}</span>
          </span>
        </Button>
        <ControlReview v-if="selected === f.id" id="finance-review" :finding="f" :month="report.month" :review="reviews[f.id]"
          :can-review="report.canReview" :prepare-task="prepareTask" @editing="setLocked" @close="selected = ''; setLocked(false)"
          @compared="reviews[f.id] = $event"
          @saved="onSave(f.id, $event)" @denied="emit('denied', $event)" @open-record="emit('open-record', $event)" />
      </article>
    </div>
    <Button v-if="visible.length > limit" type="button" variant="link" size="sm" class="mt-3 h-auto px-0 py-0" @click="limit += PAGE">
      Показать ещё {{ Math.min(PAGE, visible.length - limit) }}
    </Button>
  </template>
  <template v-else>
    <p v-if="!history.length" role="status" class="py-12 text-center text-sm text-muted-foreground">
      {{ query ? 'Платежи не найдены.' : 'По доступной истории регулярные платежи не определены.' }}
    </p>
    <div v-else class="max-h-[70vh] overflow-auto rounded-card border border-border bg-card">
      <table class="w-full text-right text-sm tabular-nums">
        <caption class="sr-only">История регулярных платежей по месяцам</caption>
        <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 text-left" scope="col">Контрагент и платёж</th>
            <th v-for="m in historyMonths" :key="m" class="whitespace-nowrap px-3 py-2" scope="col">{{ monthTitle(m) }}</th>
            <th class="px-3 py-2" scope="col">Статус</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in history" :key="item.id" class="border-t border-border">
            <th scope="row" class="min-w-44 px-3 py-2 text-left font-medium">{{ item.party }}
              <span class="block text-xs font-normal text-muted-foreground">{{ item.label }}</span>
            </th>
            <td v-for="m in historyMonths" :key="m" class="whitespace-nowrap px-3 py-2">{{ sum(item.history.find(h => h.month === m)?.amount ?? null, item.currency) }}</td>
            <td class="whitespace-nowrap px-3 py-2" :class="['missing', 'check'].includes(item.status) ? 'text-[var(--tone-warning-fg)]' : ''">{{ recurringNames[item.status] }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
  </template>
</template>
