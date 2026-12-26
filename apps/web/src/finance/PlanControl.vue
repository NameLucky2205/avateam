<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { BdrReport, PlanControlAction, PlanControlMonth } from '../api';
import { matchesMonth, needsReason, stateLabels } from './PlanControl';

const props = defineProps<{
  months: PlanControlMonth[];
  report: BdrReport;
  income: string;
  expense: string;
  busy: boolean;
  pending: boolean;
  error: string;
  fillBlocked: boolean;
}>();
const emit = defineEmits<{
  transition: [month: PlanControlMonth, action: PlanControlAction, reason: string];
  retry: [];
}>();

const labels = {
  submit: ['Отправить на согласование', 'Передан на согласование', 'После отправки суммы будут доступны только для просмотра.'],
  approve: ['Утвердить', 'Утверждён', 'Утвердите суммы за выбранный месяц.'],
  return: ['Вернуть на доработку', 'Возвращён на доработку', 'План вернётся в черновик для исправлений.'],
  revise: ['Пересмотреть план', 'Отправлен на пересмотр', 'После изменения сумм потребуется повторное согласование.'],
  close: ['Закрыть месяц', 'Закрыт', 'Закрывается только план выбранного месяца в TeamERP. Данные и период учёта в 1С не изменятся.'],
  requestReopen: ['Запросить открытие', 'Запрошено открытие', 'До принятия решения месяц останется закрытым.'],
  reopen: ['Открыть месяц', 'Открыт', 'Месяц будет открыт для пересмотра плана.'],
  denyReopen: ['Отклонить открытие', 'Открытие отклонено', 'План месяца останется закрытым.'],
} satisfies Record<PlanControlAction, [string, string, string]>;
const monthNames = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const selected = ref(new Date().getMonth() + 1);
const month = computed(() => props.months[selected.value - 1]);
const action = ref<PlanControlAction | null>(null);
const reason = ref('');
const stale = computed(() => month.value && !props.busy && !props.pending && !matchesMonth(props.report, month.value));

function cancel() {
  action.value = null;
  reason.value = '';
}
watch([month, () => props.busy, () => props.pending], cancel, { flush: 'sync' });

function amount(value: string) {
  return value.replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function confirm() {
  if (month.value && action.value) emit('transition', month.value, action.value, reason.value);
}
</script>

<template>
  <section class="mb-3 space-y-2 rounded-card border border-border bg-card p-3 text-sm" aria-label="Согласование плана">
    <div v-if="error || stale" class="flex flex-wrap items-center gap-2" role="alert">
      <span>{{ error || 'Суммы плана изменились. Обновите план перед согласованием.' }}</span>
      <Button type="button" variant="outline" size="xs" :disabled="busy || pending" @click="emit('retry')">
        Обновить план
      </Button>
    </div>
    <p v-if="pending || busy" role="status" class="text-xs text-muted-foreground">
      {{ pending ? 'Обновляю статус плана…' : 'Завершите ввод и дождитесь сохранения ячеек.' }}
    </p>
    <template v-if="month">
      <div class="flex flex-wrap items-center gap-2">
        <div class="inline-flex items-center gap-2">
          <span>Согласование</span>
          <Select :model-value="String(selected)" @update:model-value="(v) => { selected = Number(v); }">
            <SelectTrigger aria-label="Месяц плана" class="h-8 w-auto min-w-[12rem]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="m in months" :key="m.month" :value="String(m.month)">{{ monthNames[m.month - 1] }} · {{ stateLabels[m.state] }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <span aria-live="polite">{{ report.year }} · Редакция {{ month.revision }} · Версия {{ month.version }}</span>
        <span v-if="!stale && !busy && !pending" class="text-xs tabular-nums text-muted-foreground">
          {{ income }} {{ amount(month.income) }} ₽ · {{ expense }} {{ amount(month.expense) }} ₽ · Ячеек {{ month.cells }}
        </span>
        <template v-if="!action && !stale">
          <Button
            v-for="a in month.actions" :key="a" type="button" variant="outline" size="xs"
            :disabled="pending || busy" @click="action = a"
          >{{ labels[a][0] }}</Button>
        </template>
      </div>
      <p v-if="month.hasOtherApprover === false" class="text-sm text-muted-foreground">
        Сейчас доступ к финансам есть только у вас. Чтобы отправить план на согласование
        или запросить открытие месяца, нужен второй сотрудник с правом согласования.
      </p>
      <p v-if="fillBlocked" class="text-xs text-muted-foreground">
        Редактировать можно только черновики. Для заполнения по прошлому году все месяцы должны быть черновиками.
      </p>
      <div v-if="action && !stale" class="space-y-2 rounded-md bg-muted/50 p-2">
        <p><strong>{{ labels[action][0] }} · {{ monthNames[month.month - 1] }} {{ report.year }}</strong></p>
        <p>{{ labels[action][2] }}</p>
        <p v-if="month.hasOtherApprover === false && action === 'close'">
          Пока доступ есть только у вас, открыть закрытый месяц будет невозможно.
        </p>
        <p v-if="month.hasOtherApprover === false && (action === 'revise' || action === 'return')">
          Пока доступ есть только у вас, повторно согласовать черновик будет невозможно.
        </p>
        <label v-if="needsReason(action)" class="block">
          Причина (до 500 символов)
          <textarea v-model="reason" required maxlength="500" rows="2" class="mt-1 block w-full rounded-md border border-border bg-background p-2" />
        </label>
        <div class="flex gap-2">
          <Button
            type="button" variant="default" size="sm" @click="confirm"
            :disabled="pending || busy || (needsReason(action) && !reason.trim()) || reason.trim().length > 500"
          >Подтвердить</Button>
          <Button type="button" variant="outline" size="sm" @click="cancel">Отмена</Button>
        </div>
      </div>
      <details class="text-xs">
        <summary class="cursor-pointer">История согласования ({{ month.history.length }})</summary>
        <ol class="max-h-44 space-y-1 overflow-y-auto pt-2">
          <li v-for="(event, i) in month.history" :key="i" class="break-words">
            {{ new Date(event.at).toLocaleString('ru-RU') }} · {{ labels[event.action][1] }} · Редакция {{ event.revision }}
            · Пользователь №{{ event.userId }} <span v-if="event.reason">— {{ event.reason }}</span>
          </li>
        </ol>
      </details>
    </template>
  </section>
</template>
