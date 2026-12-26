<script setup lang="ts">
// Окно спринта: завести, изменить или дозаполнить перед запуском (GitLab #391).
// Запустить можно только с датами, целью и ёмкостью; завести — с одним названием.
import { computed, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { missingText, parseCapacity, sprintMissing } from './sprint-view';
import { t } from '@/i18n';

export interface SprintForm { name: string; startsOn: string | null; endsOn: string | null; goal: string; capacity: number | null }

const props = defineProps<{
  open: boolean;
  mode: 'create' | 'edit' | 'start';
  /** С чего начать; у нового спринта — только название. */
  initial: SprintForm;
  saving: boolean;
  boardName?: string;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'submit', value: SprintForm): void }>();

const name = ref('');
const startsOn = ref('');
const endsOn = ref('');
const goal = ref('');
const capacity = ref<string | number>('');
watch(() => props.open, (open) => {
  if (!open) return;
  name.value = props.initial.name;
  startsOn.value = props.initial.startsOn ?? '';
  endsOn.value = props.initial.endsOn ?? '';
  goal.value = props.initial.goal;
  capacity.value = props.initial.capacity == null ? '' : String(props.initial.capacity);
}, { immediate: true });

const form = computed<SprintForm>(() => ({
  name: name.value.trim(), startsOn: startsOn.value || null, endsOn: endsOn.value || null, goal: goal.value.trim(),
  capacity: parseCapacity(capacity.value) ?? null,
}));
const missing = computed(() => sprintMissing(form.value));
const problem = computed(() => {
  if (!form.value.name) return t('Назовите спринт');
  if (startsOn.value && endsOn.value && endsOn.value < startsOn.value) return t('Конец раньше начала');
  if (parseCapacity(capacity.value) === undefined) return t('Ёмкость — число больше нуля, не больше 10 000');
  return props.mode === 'start' && missing.value.length > 0 ? t('Чтобы запустить, заполните: {v0}', { v0: missingText(missing.value) }) : '';
});
const title = computed(() => ({
  create: props.boardName ? t('Новый спринт на доске «{v0}»', { v0: props.boardName }) : t('Новый спринт'),
  edit: t('Даты, цель и ёмкость спринта'),
  start: t('Запустить «{v0}»', { v0: props.initial.name }),
})[props.mode]);
const action = computed(() => ({ create: t('Создать спринт'), edit: t('Сохранить'), start: t('Запустить') })[props.mode]);

function submit(): void {
  if (!problem.value && !props.saving) emit('submit', form.value);
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => { if (!v) emit('close'); }">
    <DialogContent class="sm:max-w-md">
      <DialogHeader><DialogTitle>{{ title }}</DialogTitle></DialogHeader>
      <form id="dev-sprint-form" class="flex flex-col gap-3 text-sm" data-test="sprint-create-dialog" @submit.prevent="submit">
        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Название') }}</span>
          <Input v-model="name" maxlength="200" data-test="sprint-create-name" :placeholder="t('Спринт 1')" />
        </label>
        <div class="flex flex-wrap gap-3">
          <label class="flex flex-1 flex-col gap-1">
            <span class="text-xs font-medium text-muted-foreground">{{ t('Начало') }}</span>
            <Input v-model="startsOn" type="date" data-test="sprint-create-starts" />
          </label>
          <label class="flex flex-1 flex-col gap-1">
            <span class="text-xs font-medium text-muted-foreground">{{ t('Конец') }}</span>
            <Input v-model="endsOn" type="date" data-test="sprint-create-ends" />
          </label>
        </div>
        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Цель') }}</span>
          <textarea
            v-model="goal" rows="2" maxlength="2000" data-test="sprint-create-goal"
            :placeholder="t('Что команда получит к концу спринта')"
            class="w-full rounded-lg border border-control bg-background px-3 py-2 text-sm outline-none focus-visible:focus-ring"
          ></textarea>
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Ёмкость, очков') }}</span>
          <Input v-model="capacity" inputmode="decimal" data-test="sprint-create-capacity" placeholder="40" />
          <span class="text-xs text-muted-foreground">{{ t('Сколько очков команда может взять за весь спринт.') }}</span>
        </label>
        <p v-if="problem" class="text-xs text-muted-foreground" data-test="sprint-form-problem">{{ problem }}</p>
        <p v-else-if="mode === 'create' && missing.length > 0" class="text-xs text-muted-foreground"> {{ t('Завести можно и так. Для запуска понадобятся:') }} {{ missingText(missing) }}.
        </p>
      </form>
      <DialogFooter>
        <Button type="button" variant="outline" @click="emit('close')">{{ t('Отмена') }}</Button>
        <Button type="submit" form="dev-sprint-form" data-test="sprint-create-submit" :disabled="!!problem || saving" @click.prevent="submit">
          {{ saving ? t('Сохраняем…') : action }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
