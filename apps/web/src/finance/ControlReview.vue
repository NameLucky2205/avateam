<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type ControlFinding, type FinanceReview } from '../api';
import { useSingleFlight } from '../records/single-flight';
import { monthTitle } from './money-view';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  finding: ControlFinding; month: string; review?: FinanceReview;
  canReview: boolean; prepareTask?: (title: string) => void;
}>();
const emit = defineEmits<{
  'open-record': [id: number]; editing: [value: boolean]; denied: [error: unknown]; close: []; saved: [review: FinanceReview];
  compared: [review: FinanceReview | undefined];
}>();
const base = ref(props.review);
const status = ref<FinanceReview['status']>(props.review?.status ?? 'open');
const comment = ref(props.review?.comment ?? '');
const error = ref('');
const taskNumber = ref('');
const linked = computed(() => base.value?.hasTask || !!base.value?.taskId);
// В обычной задаче могут быть другие читатели. Передаём в диалог только
// общую тему и месяц. Создание и отправка остаются в штатной форме.
const names = {
  reconciliation: t('Сверить платёж в двух базах'), duplicate: t('Проверить возможный дубль оплаты'),
  closing: t('Проверить закрывающие документы'), agreement: t('Проверить договор'), recurring: t('Проверить регулярную оплату'),
};
const statusNames = { open: t('К проверке'), in_progress: t('В работе'), done: t('Проверено') };
const taskTitle = computed(() => names[props.finding.kind] + ' · ' + monthTitle(props.month));
const validTask = computed(() => !taskNumber.value || (/^[1-9]\d*$/.test(taskNumber.value) && Number.isSafeInteger(Number(taskNumber.value))));
const dirty = computed(() => !!taskNumber.value || status.value !== (base.value?.status ?? 'open') || comment.value !== (base.value?.comment ?? ''));
let mounted = true;
onScopeDispose(() => { mounted = false; });
const conflict = ref(false);
const conflictNotice = ref('');
// При конфликте читаем новую версию отдельно. Сотрудник сравнивает
// с ней свой комментарий и решает, нужно ли повторное сохранение.
const { busy: reading, run: compare } = useSingleFlight(async () => {
  try {
    const report = await api.finance.control(props.month);
    if (!mounted) return;
    if (!report.canReview || !report.findings.some(f => f.id === props.finding.id)) {
      error.value = t('Проверка уже недоступна для изменения. Скопируйте нужные данные и обновите отчёт.');
      return;
    }
    const current = report.reviews[props.finding.id];
    // Сохраняем только локальные правки. Нетронутые поля берём из новой версии.
    if (status.value === (base.value?.status ?? 'open')) status.value = current?.status ?? 'open';
    if (comment.value === (base.value?.comment ?? '')) comment.value = current?.comment ?? '';
    base.value = current;
    emit('compared', current);
    conflictNotice.value = current
      ? t('Сохранено в ERP · ') + statusNames[current.status] + ' · ' + (current.comment || t('Без комментария'))
      : t('В ERP больше нет отметки об этой проверке.');
    if ((current?.hasTask || current?.taskId) && taskNumber.value) {
      taskNumber.value = '';
      conflictNotice.value += t(' Другой сотрудник уже привязал задачу.');
    }
    conflict.value = false;
    error.value = '';
  } catch (e) {
    if ((e as { status?: number }).status === 403) emit('denied', e);
    else error.value = t('Не удалось прочитать изменения. Попробуйте ещё раз.');
  }
});
const { busy, run: save } = useSingleFlight(async () => {
  if (!props.canReview || !dirty.value || conflict.value || !validTask.value) return;
  error.value = '';
  try {
    const result = await api.finance.saveReview({
      month: props.month, id: props.finding.id, status: status.value, comment: comment.value.trim(),
      version: base.value?.version ?? null, ...(taskNumber.value ? { taskId: Number(taskNumber.value) } : {}),
    });
    if (mounted) emit('saved', result);
  } catch (e) {
    if (!mounted) return;
    const code = (e as { status?: number }).status;
    if (code === 403) { emit('denied', e); return; }
    conflict.value = code === 409;
    error.value = conflict.value ? t('Эту проверку уже изменили. Сравните с сохранённой версией.')
      : (e instanceof Error ? e.message : t('Не удалось сохранить проверку. Попробуйте ещё раз.'));
  }
});
watch(() => props.review, (next) => {
  if (!dirty.value && !conflict.value) {
    base.value = next;
    status.value = next?.status ?? 'open';
    comment.value = next?.comment ?? '';
  }
});
watch(() => dirty.value || busy.value || reading.value, value => emit('editing', value), { flush: 'sync' });
</script>

<template>
  <div class="space-y-3 border-t border-border bg-muted/30 p-3 text-sm [overflow-wrap:anywhere]">
    <p>{{ finding.description }}</p>
    <p v-if="finding.party" class="font-medium">{{ finding.party }}</p>
    <p v-if="finding.purpose" class="text-muted-foreground">{{ finding.purpose }}</p>
    <Button v-if="base?.taskId" type="button" variant="link" size="sm" class="h-auto px-0 py-0 underline" @click="emit('open-record', base.taskId)"> {{ t('Открыть задачу №') }}{{ base.taskId }}
    </Button>
    <p v-else-if="base?.hasTask" class="text-muted-foreground">{{ t('Задача уже привязана. Нет доступа к её карточке.') }}</p>
    <p v-if="base?.updatedAt" class="text-xs text-muted-foreground"> {{ t('Изменено') }} {{ new Date(base.updatedAt).toLocaleString(intlLocale()) }}
    </p>
    <form v-if="canReview" class="space-y-3" @submit.prevent="save()">
      <fieldset :disabled="busy || reading" class="grid min-w-0 gap-3 md:grid-cols-[10rem_minmax(0,1fr)]">
        <div class="flex flex-col gap-1">
          <span>{{ t('Статус') }}</span>
          <Select :model-value="status" :disabled="busy || reading" @update:model-value="(v) => { status = String(v) as FinanceReview['status']; }">
            <SelectTrigger :aria-label="t('Статус')" class="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="(label, value) in statusNames" :key="value" :value="value">{{ label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label class="flex min-w-0 flex-col gap-1"> {{ t('Комментарий к проверке') }} <textarea v-model="comment" rows="2" maxlength="1000" class="rounded-md border border-border bg-background px-2 py-1.5" />
        </label>
        <div v-if="!linked" class="space-y-2 md:col-span-2">
          <div class="flex flex-wrap items-center gap-3">
            <label class="flex flex-wrap items-center gap-2"> {{ t('Привязать задачу по номеру') }} <input v-model="taskNumber" type="text" inputmode="numeric" pattern="[1-9][0-9]*" maxlength="16" :placeholder="t('Номер задачи')"
                :aria-invalid="!validTask" class="w-40 rounded-md border border-border bg-background px-2 py-1.5">
            </label>
            <Button v-if="prepareTask" type="button" variant="link" size="sm" :disabled="dirty" class="h-auto px-0 py-0 underline" @click="prepareTask(taskTitle)"> {{ t('Открыть форму новой задачи') }} </Button>
          </div>
          <p v-if="!validTask" class="text-destructive">{{ t('Введите номер задачи цифрами без пробелов.') }}</p>
          <p v-if="prepareTask" class="text-xs text-muted-foreground"> {{ t('Сохраните правки перед переходом. В черновик попадут только тема и месяц. После создания вернитесь к проверке и укажите номер задачи.') }} </p>
        </div>
      </fieldset>
      <p v-if="conflictNotice" role="status" class="whitespace-pre-wrap rounded border border-border p-2">{{ conflictNotice }}</p>
      <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
      <div class="flex flex-wrap items-center gap-3">
        <Button v-if="conflict" type="button" variant="link" size="sm" :disabled="reading" class="h-auto px-0 py-0 underline" @click="compare()">{{ t('Показать изменения') }}</Button>
        <Button v-else type="submit" variant="default" size="sm" :disabled="!dirty || busy || reading || !validTask">
          {{ busy ? t('Сохраняем…') : t('Сохранить проверку') }}
        </Button>
        <Button type="button" variant="ghost" size="sm" :disabled="busy || reading" class="text-muted-foreground" @click="emit('close')">
          {{ dirty ? t('Отменить правку') : t('Закрыть') }}
        </Button>
        <span class="text-xs text-muted-foreground">{{ t('Статус и комментарий сохраняются только в ERP.') }}</span>
      </div>
    </form>
    <p v-else-if="review?.comment" class="whitespace-pre-wrap">{{ review.comment }}</p>
  </div>
</template>
