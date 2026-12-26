<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { BdrReport, PlanControlAction, PlanControlMonth } from '../api';
import { matchesMonth, needsReason, stateLabels } from './PlanControl';
import { t, intlLocale } from '@/i18n';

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
  submit: [t('Отправить на согласование'), t('Передан на согласование'), t('После отправки суммы будут доступны только для просмотра.')],
  approve: [t('Утвердить'), t('Утверждён'), t('Утвердите суммы за выбранный месяц.')],
  return: [t('Вернуть на доработку'), t('Возвращён на доработку'), t('План вернётся в черновик для исправлений.')],
  revise: [t('Пересмотреть план'), t('Отправлен на пересмотр'), t('После изменения сумм потребуется повторное согласование.')],
  close: [t('Закрыть месяц'), t('Закрыт'), t('Закрывается только план выбранного месяца в TeamERP. Данные и период учёта в 1С не изменятся.')],
  requestReopen: [t('Запросить открытие'), t('Запрошено открытие'), t('До принятия решения месяц останется закрытым.')],
  reopen: [t('Открыть месяц'), t('Открыт'), t('Месяц будет открыт для пересмотра плана.')],
  denyReopen: [t('Отклонить открытие'), t('Открытие отклонено'), t('План месяца останется закрытым.')],
} satisfies Record<PlanControlAction, [string, string, string]>;
const monthNames = [t('Январь'), t('Февраль'), t('Март'), t('Апрель'), t('Май'), t('Июнь'), t('Июль'), t('Август'), t('Сентябрь'), t('Октябрь'), t('Ноябрь'), t('Декабрь')];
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
  <section class="mb-3 space-y-2 rounded-card border border-border bg-card p-3 text-sm" :aria-label="t('Согласование плана')">
    <div v-if="error || stale" class="flex flex-wrap items-center gap-2" role="alert">
      <span>{{ error || t('Суммы плана изменились. Обновите план перед согласованием.') }}</span>
      <Button type="button" variant="outline" size="xs" :disabled="busy || pending" @click="emit('retry')"> {{ t('Обновить план') }} </Button>
    </div>
    <p v-if="pending || busy" role="status" class="text-xs text-muted-foreground">
      {{ pending ? t('Обновляю статус плана…') : t('Завершите ввод и дождитесь сохранения ячеек.') }}
    </p>
    <template v-if="month">
      <div class="flex flex-wrap items-center gap-2">
        <div class="inline-flex items-center gap-2">
          <span>{{ t('Согласование') }}</span>
          <Select :model-value="String(selected)" @update:model-value="(v) => { selected = Number(v); }">
            <SelectTrigger :aria-label="t('Месяц плана')" class="h-8 w-auto min-w-[12rem]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="m in months" :key="m.month" :value="String(m.month)">{{ monthNames[m.month - 1] ? t(monthNames[m.month - 1]!) : '' }} · {{ t(stateLabels[m.state]) }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <span aria-live="polite">{{ report.year }} {{ t('· Редакция') }} {{ month.revision }} {{ t('· Версия') }} {{ month.version }}</span>
        <span v-if="!stale && !busy && !pending" class="text-xs tabular-nums text-muted-foreground">
          {{ income }} {{ amount(month.income) }} ₽ · {{ expense }} {{ amount(month.expense) }} {{ t('₽ · Ячеек') }} {{ month.cells }}
        </span>
        <template v-if="!action && !stale">
          <Button
            v-for="a in month.actions" :key="a" type="button" variant="outline" size="xs"
            :disabled="pending || busy" @click="action = a"
          >{{ labels[a][0] }}</Button>
        </template>
      </div>
      <p v-if="month.hasOtherApprover === false" class="text-sm text-muted-foreground"> {{ t('Сейчас доступ к финансам есть только у вас. Чтобы отправить план на согласование или запросить открытие месяца, нужен второй сотрудник с правом согласования.') }} </p>
      <p v-if="fillBlocked" class="text-xs text-muted-foreground"> {{ t('Редактировать можно только черновики. Для заполнения по прошлому году все месяцы должны быть черновиками.') }} </p>
      <div v-if="action && !stale" class="space-y-2 rounded-md bg-muted/50 p-2">
        <p><strong>{{ labels[action][0] }} · {{ monthNames[month.month - 1] }} {{ report.year }}</strong></p>
        <p>{{ labels[action][2] }}</p>
        <p v-if="month.hasOtherApprover === false && action === 'close'"> {{ t('Пока доступ есть только у вас, открыть закрытый месяц будет невозможно.') }} </p>
        <p v-if="month.hasOtherApprover === false && (action === 'revise' || action === 'return')"> {{ t('Пока доступ есть только у вас, повторно согласовать черновик будет невозможно.') }} </p>
        <label v-if="needsReason(action)" class="block"> {{ t('Причина (до 500 символов)') }} <textarea v-model="reason" required maxlength="500" rows="2" class="mt-1 block w-full rounded-md border border-border bg-background p-2" />
        </label>
        <div class="flex gap-2">
          <Button
            type="button" variant="default" size="sm" @click="confirm"
            :disabled="pending || busy || (needsReason(action) && !reason.trim()) || reason.trim().length > 500"
          >{{ t('Подтвердить') }}</Button>
          <Button type="button" variant="outline" size="sm" @click="cancel">{{ t('Отмена') }}</Button>
        </div>
      </div>
      <details class="text-xs">
        <summary class="cursor-pointer">{{ t('История согласования (') }}{{ month.history.length }})</summary>
        <ol class="max-h-44 space-y-1 overflow-y-auto pt-2">
          <li v-for="(event, i) in month.history" :key="i" class="break-words">
            {{ new Date(event.at).toLocaleString(intlLocale()) }} · {{ labels[event.action][1] }} {{ t('· Редакция') }} {{ event.revision }} {{ t('· Пользователь №') }}{{ event.userId }} <span v-if="event.reason">— {{ event.reason }}</span>
          </li>
        </ol>
      </details>
    </template>
  </section>
</template>
