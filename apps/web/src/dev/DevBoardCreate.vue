<script setup lang="ts">
// Создание доски. Доска-спринт идёт с первого дня, отдельного запуска у неё нет,
// поэтому даты, цель и ёмкость нужны сразу (GitLab #391): без них не посчитать
// ни сгорание, ни прогноз. У обычной доски дат и ёмкости не спрашиваем.
import { computed, ref, watch } from 'vue';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/sonner';
import { api, type Board } from '../api';
import BoardKindPicker from './BoardKindPicker.vue';
import type { BoardKindValue } from './board-kind';
import { missingText, parseCapacity, sprintMissing } from './sprint-view';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  /** Проект, из которого создают доску: доска привязывается к его записи. */
  projectId?: number | null;
  /** Название этого проекта — только чтобы человек видел, куда попадёт доска. */
  projectName?: string | null;
}>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'created', board: Board): void;
}>();

const name = ref('');
// 'standard' — значение API; прежнее 'board' сервер отклонял 400-кой,
// поэтому «Постоянную доску» вообще нельзя было создать.
const kind = ref<BoardKindValue>('sprint');
const startsOn = ref('');
const endsOn = ref('');
const goal = ref('');
const capacity = ref<string | number>('');
const moveOnStatus = ref(true);
const saving = ref(false);

const problem = computed<string>(() => {
  if (name.value.trim().length < 2) return t('Назовите доску');
  if (kind.value !== 'sprint') return '';
  if (startsOn.value && endsOn.value && endsOn.value < startsOn.value) return t('Окончание раньше начала');
  const points = parseCapacity(capacity.value);
  if (points === undefined) return t('Ёмкость — число больше нуля, не больше 10 000');
  const missing = sprintMissing({ startsOn: startsOn.value || null, endsOn: endsOn.value || null, goal: goal.value, capacity: points });
  return missing.length > 0 ? t('Чтобы начать спринт, заполните: {v0}', { v0: missingText(missing) }) : '';
});

watch(() => props.open, (v) => {
  if (!v) return;
  name.value = '';
  kind.value = 'sprint';
  startsOn.value = '';
  endsOn.value = '';
  goal.value = '';
  capacity.value = '';
  moveOnStatus.value = true;
});

async function save(): Promise<void> {
  if (problem.value) return;
  saving.value = true;
  try {
    // Доска, созданная внутри проекта, остаётся в нём по ссылке projectId.
    // Прежде проект жил префиксом в названии («Проект · Доска»), и доска без
    // префикса уезжала в общую группу — не туда, где её создавали.
    const board = await api.boards.create({
      name: name.value.trim(),
      kind: kind.value,
      projectId: props.projectId ?? null,
      startsOn: kind.value === 'sprint' ? startsOn.value : null,
      endsOn: kind.value === 'sprint' ? endsOn.value : null,
      goal: goal.value.trim() || null,
      ...(kind.value === 'sprint' ? { capacity: parseCapacity(capacity.value) ?? null } : {}),
      moveOnStatus: moveOnStatus.value,
    });
    toast.success(t('Доска создана'));
    emit('created', board);
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось создать доску'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-md">
      <DialogHeader><DialogTitle>{{ t('Новая доска') }}</DialogTitle></DialogHeader>

      <div class="space-y-3">
        <div class="space-y-1.5">
          <Label for="board-name">{{ t('Название') }}</Label>
          <Input id="board-name" v-model="name" :placeholder="t('Спринт 2')" autofocus />
          <!-- Куда попадёт доска, видно до создания: раньше это решал префикс
               в названии, и понять заранее было нельзя. -->
          <p class="text-xs text-muted-foreground">
            {{ projectName ? t('Проект: {v0}', { v0: projectName }) : t('Без проекта — доска встанет в общую группу') }}
          </p>
        </div>

        <div class="space-y-1.5">
          <Label>{{ t('Вид') }}</Label>
          <BoardKindPicker v-model="kind" />
        </div>

        <div v-if="kind === 'sprint'" class="grid grid-cols-2 gap-3">
          <div class="space-y-1.5">
            <Label for="board-from">{{ t('Начало') }}</Label>
            <Input id="board-from" v-model="startsOn" type="date" />
          </div>
          <div class="space-y-1.5">
            <Label for="board-to">{{ t('Окончание') }}</Label>
            <Input id="board-to" v-model="endsOn" type="date" />
          </div>
        </div>

        <div class="space-y-1.5">
          <Label for="board-goal">{{ t('Цель') }} <span v-if="kind !== 'sprint'" class="text-muted-foreground">{{ t('— необязательно') }}</span></Label>
          <Input id="board-goal" v-model="goal" :placeholder="t('Что должно быть сделано к концу')" />
        </div>

        <div v-if="kind === 'sprint'" class="space-y-1.5">
          <Label for="board-capacity">{{ t('Ёмкость, очков') }}</Label>
          <Input id="board-capacity" v-model="capacity" inputmode="decimal" placeholder="40" />
          <p class="text-xs text-muted-foreground">{{ t('Сколько очков команда может взять за весь спринт.') }}</p>
        </div>

        <label class="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2.5 text-sm">
          <input
            id="board-move-on-status"
            v-model="moveOnStatus"
            type="checkbox"
            class="mt-0.5 size-4 rounded border-border"
            data-test="bc-move-on-status"
          />
          <span class="leading-snug">
            <span class="block font-medium">{{ t('Связь «статус ↔ колонка»') }}</span>
            <span class="block text-xs text-muted-foreground"> {{ t('Переносить карточку в колонку статуса при смене статуса задачи.') }} </span>
          </span>
        </label>

        <p v-if="problem" class="text-xs text-muted-foreground">{{ problem }}</p>
      </div>

      <DialogFooter>
        <Button variant="ghost" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
        <Button :disabled="!!problem || saving" @click="save">{{ t('Создать') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
