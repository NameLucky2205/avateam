<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { ChevronRight } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { PayrollReconciliation } from '../api';
import { sum } from './payroll-view';

const props = defineProps<{ data: PayrollReconciliation }>();
const formatDate = (date: string) => date.slice(0, 10).split('-').reverse().join('.');
const search = ref('');
const balance = ref('all');
const prefix = useId();
const expanded = ref<string | null>(null);
const filtered = computed(() => {
  const query = search.value.trim().toLocaleLowerCase('ru');
  return props.data.rows.filter(row => {
    if (!row.employee.toLocaleLowerCase('ru').includes(query)) return false;
    switch (balance.value) {
      case 'employer': return row.closing != null && row.closing > 0;
      case 'debit': return row.closing != null && row.closing < 0;
      case 'zero': return row.closing === 0;
      case 'unknown': return row.closing == null;
      default: return true;
    }
  }).sort((a, b) => Math.max(0, b.closing ?? 0) - Math.max(0, a.closing ?? 0)
    || a.employee.localeCompare(b.employee, 'ru', { numeric: true }));
});
watch(filtered, () => { expanded.value = null; });
const incomplete = computed(() => props.data.documents !== props.data.matchedDocuments
  || props.data.unallocated == null || props.data.unallocated !== 0);
const groups = [
  {
    label: 'Движение по счёту 70',
    fields: [['opening', 'Сальдо на начало'], ['credit', 'Плюс кредитовый оборот'],
      ['debit', 'Минус дебетовый оборот'], ['closing', 'Сальдо на конец']],
  },
  {
    label: 'Расчёт и банк',
    fields: [['net', 'После удержаний, расчётно'], ['direct', 'Прямые переводы'],
      ['byStatement', 'По ведомостям'], ['paid', 'Подтверждено по банку']],
  },
] as const;
</script>

<template>
  <section class="mb-3 min-w-0 rounded-card border border-border bg-card p-4 shadow-card" aria-label="Сверка выплат">
    <h3 class="text-sm font-semibold">Сверка выплат на <time :datetime="data.through">{{ formatDate(data.through) }}</time></h3>
    <dl class="my-3 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
      <div v-for="[label, value] in [
        ['Компания должна сотрудникам', sum(data.employerOwes)],
        ['Дебетовый остаток у сотрудников', sum(data.employeeOwes)],
        ['Списано банком', sum(data.bankTotal)],
        ['Подтверждено по получателям', sum(data.matched)],
      ]" :key="label" class="min-w-0">
        <dt class="text-muted-foreground">{{ label }}</dt>
        <dd class="mt-1 whitespace-nowrap text-base font-semibold tabular-nums">{{ value }}</dd>
      </div>
    </dl>
    <p class="mb-3 text-xs leading-relaxed text-muted-foreground">
      Сальдо взято из счёта 70 в 1С. Плюс означает долг компании, минус может быть авансом.
      По сальдо нельзя установить просрочку. Банк учитывает переводы по дате списания, в том числе за прошлые месяцы.
    </p>
    <div class="rounded-md bg-muted/50 p-3 text-xs">
      <div class="flex flex-wrap justify-between gap-2 font-medium">
        <span v-if="data.bankTotal != null">Сверено списаний · {{ data.matchedDocuments }} из {{ data.documents }}</span>
        <span v-else>Нет подтверждённого итога по банку</span>
        <span class="tabular-nums" :class="{ 'text-[var(--tone-warning-fg)]': incomplete }">
          Не распределено · {{ sum(data.unallocated) }}
        </span>
      </div>
      <dl class="mt-2 flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
        <div class="flex flex-wrap gap-x-2">
          <dt class="text-muted-foreground">Прямые переводы</dt>
          <dd>{{ sum(data.direct) }}</dd>
        </div>
        <div class="flex flex-wrap gap-x-2">
          <dt class="text-muted-foreground">По ведомостям</dt>
          <dd>{{ sum(data.byStatement) }}</dd>
        </div>
      </dl>
      <p class="mt-1 leading-relaxed text-muted-foreground">
        <template v-if="data.matched != null">
          Сверено групповых списаний · {{ data.statementDocuments }}. Ссылок на ведомости · {{ data.statements }}.
        </template>
        Суммы по получателям подтверждают проводки по дебету счёта 70 и кредиту счёта 51.
      </p>
      <p v-if="incomplete && data.documents" class="mt-1 leading-relaxed text-[var(--tone-warning-fg)]">
        Сверка неполная. Проверьте проводки в 1С. По получателям показаны только подтверждённые выплаты.
      </p>
    </div>
    <details v-if="data.rows.length" class="mt-3 text-sm">
      <summary class="cursor-pointer font-medium">Остатки и выплаты по сотрудникам · {{ data.rows.length }}</summary>
      <p class="my-2 text-xs leading-relaxed text-muted-foreground">
        Карточки одного человека объединены. Сначала показаны долги компании по счёту 70, включая остатки без движения.
        Выберите имя, чтобы посмотреть обороты и даты переводов. Прочерк означает, что сумма не подтверждена.
      </p>
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <input v-model="search" type="search" aria-label="Найти получателя" placeholder="Найти получателя"
          class="min-w-0 flex-auto rounded-md border border-border bg-background px-2 py-1.5">
        <Select :model-value="balance" @update:model-value="(v) => { balance = String(v); }">
          <SelectTrigger aria-label="Сальдо на конец периода" class="w-auto min-w-[12rem]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Все сотрудники</SelectItem>
            <SelectItem value="employer">Компания должна</SelectItem>
            <SelectItem value="debit">Дебетовый остаток</SelectItem>
            <SelectItem value="zero">Без остатка</SelectItem>
            <SelectItem value="unknown">Сальдо неизвестно</SelectItem>
          </SelectContent>
        </Select>
        <span role="status" class="text-xs text-muted-foreground">Показано {{ filtered.length }} из {{ data.rows.length }}</span>
      </div>
      <p v-if="!filtered.length" class="text-xs text-muted-foreground">Совпадений нет. Измените имя или фильтр по сальдо.</p>
      <div v-else class="max-h-[32rem] overflow-auto rounded-md border border-border">
        <table class="w-full text-right tabular-nums">
          <caption class="sr-only">Сальдо и подтверждённые банковские выплаты по получателям</caption>
          <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card text-xs text-muted-foreground">
            <tr>
              <th scope="col" class="px-3 py-2 text-left">Получатель</th>
              <th scope="col" class="hidden px-3 py-2 md:table-cell">После удержаний, расчётно</th>
              <th scope="col" class="hidden px-3 py-2 sm:table-cell">Выплачено по банку</th>
              <th scope="col" class="px-3 py-2">Сальдо на конец</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="(row, i) of filtered" :key="row.id">
              <tr class="border-t border-border hover:bg-muted/40">
                <th scope="row" class="px-3 text-left font-medium">
                  <Button type="button" variant="ghost" class="flex h-auto w-full justify-start gap-1 px-0 py-2.5 text-left [font-weight:inherit] whitespace-normal hover:bg-transparent hover:text-primary active:bg-transparent"
                    :aria-expanded="expanded === row.id" :aria-controls="expanded === row.id ? prefix + '-' + i : undefined"
                    @click="expanded = expanded === row.id ? null : row.id">
                    <ChevronRight class="size-4 shrink-0" :class="{ 'rotate-90': expanded === row.id }" aria-hidden="true" />
                    <span class="break-words">{{ row.employee }}</span>
                  </Button>
                </th>
                <td class="hidden whitespace-nowrap px-3 py-2 md:table-cell">{{ sum(row.net) }}</td>
                <td class="hidden whitespace-nowrap px-3 py-2 sm:table-cell">{{ sum(row.paid) }}</td>
                <td class="whitespace-nowrap px-3 py-2 font-medium">{{ sum(row.closing, true) }}</td>
              </tr>
              <tr v-if="expanded === row.id" :id="prefix + '-' + i">
                <td colspan="4" class="bg-muted/40 p-3 text-left text-xs">
                  <div class="grid gap-3 md:grid-cols-2">
                    <div v-for="group in groups" :key="group.label">
                      <h4 class="mb-1 font-medium">{{ group.label }}</h4>
                      <dl class="space-y-1">
                        <div v-for="[key, label] in group.fields" :key="key" class="flex flex-wrap justify-between gap-x-2">
                          <dt class="text-muted-foreground">{{ label }}</dt>
                          <dd class="font-medium">{{ sum(row[key], key === 'opening' || key === 'closing') }}</dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                  <h4 class="mt-3 font-medium">Подтверждённые выплаты по датам</h4>
                  <ul v-if="row.payments.length" class="mt-1 divide-y divide-border">
                    <li v-for="(payment, j) of row.payments" :key="j" class="flex flex-wrap items-center gap-x-3 py-1">
                      <time :datetime="payment.date">{{ formatDate(payment.date) }}</time>
                      <span>{{ payment.kind === 'statement' ? 'Групповое списание · ведомостей ' + payment.statements : 'Прямой перевод' }}</span>
                      <span class="ml-auto font-medium">{{ sum(payment.amount) }}</span>
                    </li>
                  </ul>
                  <p v-else class="mt-1 text-muted-foreground">За этот период нет подтверждённых переводов по банку.</p>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </details>
    <p v-else class="mt-3 text-xs text-muted-foreground">За этот период нет подтверждённых данных по получателям.</p>
  </section>
</template>
