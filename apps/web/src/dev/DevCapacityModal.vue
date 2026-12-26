<script setup lang="ts">
// Модальное окно настройки недельной ёмкости, отпуска и дежурств исполнителя (#344).

import { reactive, ref, watch } from 'vue';
import { api, type AssigneeWorkloadForecast, type CapacityMode } from '../api';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import DevSelect from './DevSelect.vue';
import { t } from '@/i18n';

const MODE_OPTIONS: ReadonlyArray<{ value: CapacityMode; label: string }> = [
  { value: 'tasks', label: t('По задачам в неделю') },
  { value: 'hours', label: t('По часам в неделю') },
];

const props = defineProps<{
  person: Pick<AssigneeWorkloadForecast, 'userId' | 'name' | 'capacity'> | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'saved'): void;
}>();

const saving = ref(false);
const error = ref('');

const form = reactive<{
  mode: CapacityMode;
  weeklyTasks: number;
  weeklyHours: number;
  dutyHoursPerWeek: number;
  vacationFrom: string;
  vacationTo: string;
}>({
  mode: 'tasks',
  weeklyTasks: 8,
  weeklyHours: 40,
  dutyHoursPerWeek: 0,
  vacationFrom: '',
  vacationTo: '',
});

watch(
  () => props.person,
  (p) => {
    if (!p) return;
    error.value = '';
    form.mode = p.capacity.mode;
    form.weeklyTasks = p.capacity.weeklyTasks;
    form.weeklyHours = p.capacity.weeklyHours;
    form.dutyHoursPerWeek = p.capacity.dutyHoursPerWeek;
    form.vacationFrom = p.capacity.vacationFrom ?? '';
    form.vacationTo = p.capacity.vacationTo ?? '';
  },
  { immediate: true },
);

function clearVacation(): void {
  form.vacationFrom = '';
  form.vacationTo = '';
}

function handleClose(): void {
  if (saving.value) return;
  emit('close');
}

async function handleSubmit(): Promise<void> {
  if (!props.person) return;
  error.value = '';
  if ((form.vacationFrom && !form.vacationTo) || (!form.vacationFrom && form.vacationTo)) {
    error.value = t('Укажите обе даты отпуска (начало и окончание) или очистите обе');
    return;
  }
  if (form.vacationFrom && form.vacationTo && form.vacationFrom > form.vacationTo) {
    error.value = t('Дата окончания отпуска не может быть раньше начала');
    return;
  }
  saving.value = true;
  try {
    await api.devForecast.saveCapacity(props.person.userId, {
      mode: form.mode,
      weeklyTasks: Number(form.weeklyTasks),
      weeklyHours: Number(form.weeklyHours),
      dutyHoursPerWeek: Number(form.dutyHoursPerWeek),
      vacationFrom: form.vacationFrom || null,
      vacationTo: form.vacationTo || null,
    });
    emit('saved');
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось сохранить ёмкость');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog :open="person !== null" @update:open="(v) => { if (!v) handleClose(); }">
    <DialogContent
      v-if="person"
      class="sm:max-w-md"
      :description="t('Настройка недельной ёмкости, часов дежурств и отпуска исполнителя')"
      @interact-outside="(e) => { if (saving) e.preventDefault(); }"
      @escape-key-down="(e) => { if (saving) e.preventDefault(); }"
    >
      <div data-test="capacity-modal" class="space-y-3">
        <DialogHeader>
          <DialogTitle> {{ t('Недельная ёмкость:') }} {{ person.name }}
          </DialogTitle>
          <DialogDescription class="text-xs"> {{ t('Отпуск и часы дежурств автоматически уменьшают эффективную ёмкость и сдвигают даты прогноза.') }} </DialogDescription>
        </DialogHeader>

        <form class="space-y-3" @submit.prevent="handleSubmit">
        <div>
          <label for="cap-mode" class="mb-1 block text-xs font-medium text-foreground">{{ t('Режим учёта нагрузки') }}</label>
          <DevSelect
            id="cap-mode"
            v-model="form.mode"
            :options="MODE_OPTIONS"
            data-test="capacity-mode-select"
            :aria-label="t('Режим учёта нагрузки')"
            class="h-8 w-full text-xs"
          />
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label for="cap-tasks" class="mb-1 block text-xs font-medium text-foreground">{{ t('Задач в неделю') }}</label>
            <input
              id="cap-tasks"
              v-model.number="form.weeklyTasks"
              data-test="capacity-weekly-tasks"
              type="number"
              min="0"
              max="500"
              step="0.5"
              class="h-8 w-full rounded-md border border-control bg-background px-2.5 text-xs tabular-nums outline-none focus:border-primary"
            />
          </div>
          <div>
            <label for="cap-hours" class="mb-1 block text-xs font-medium text-foreground">{{ t('Часов в неделю') }}</label>
            <input
              id="cap-hours"
              v-model.number="form.weeklyHours"
              data-test="capacity-weekly-hours"
              type="number"
              min="0"
              max="168"
              step="0.5"
              class="h-8 w-full rounded-md border border-control bg-background px-2.5 text-xs tabular-nums outline-none focus:border-primary"
            />
          </div>
        </div>

        <div>
          <label for="cap-duty" class="mb-1 block text-xs font-medium text-foreground"> {{ t('Дежурства и поддержка (часов в неделю)') }} </label>
          <input
            id="cap-duty"
            v-model.number="form.dutyHoursPerWeek"
            data-test="capacity-duty-hours"
            type="number"
            min="0"
            max="168"
            step="0.5"
            class="h-8 w-full rounded-md border border-control bg-background px-2.5 text-xs tabular-nums outline-none focus:border-primary"
          />
        </div>

        <div>
          <div class="mb-1 flex items-center justify-between">
            <span class="text-xs font-medium text-foreground">{{ t('Отпуск (с — по)') }}</span>
            <Button
              v-if="form.vacationFrom || form.vacationTo"
              type="button"
              variant="link"
              size="xs"
              class="h-auto border-0 p-0 text-xs font-normal"
              @click="clearVacation"
            > {{ t('Очистить отпуск') }} </Button>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label for="cap-vac-from" class="sr-only">{{ t('Начало отпуска') }}</label>
              <input
                id="cap-vac-from"
                v-model="form.vacationFrom"
                data-test="capacity-vacation-from"
                type="date"
                class="h-8 w-full rounded-md border border-control bg-background px-2.5 text-xs outline-none focus:border-primary"
              />
            </div>
            <div>
              <label for="cap-vac-to" class="sr-only">{{ t('Окончание отпуска') }}</label>
              <input
                id="cap-vac-to"
                v-model="form.vacationTo"
                data-test="capacity-vacation-to"
                type="date"
                class="h-8 w-full rounded-md border border-control bg-background px-2.5 text-xs outline-none focus:border-primary"
              />
            </div>
          </div>
        </div>

        <div
          v-if="error"
          role="alert"
          class="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
        >
          {{ error }}
        </div>

        <DialogFooter class="pt-2">
          <Button type="button" variant="ghost" size="sm" :disabled="saving" @click="handleClose"> {{ t('Отмена') }} </Button>
          <Button type="submit" variant="default" size="sm" data-test="capacity-save-btn" :disabled="saving">
            {{ saving ? t('Сохраняем…') : t('Сохранить') }}
          </Button>
        </DialogFooter>
        </form>
      </div>
    </DialogContent>
  </Dialog>
</template>
