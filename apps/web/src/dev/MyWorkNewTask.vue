<script setup lang="ts">
// «Новая задача» с личного экрана (GitLab #388): выбрать доску и записать. Сама форма —
// та же, что внизу колонки доски: черновик, вложения, исполнители и срок работают как там.
import { computed, ref, watch } from 'vue';
import type { Board } from '../api';
import type { Person } from '../lib/people';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import DevQuickCard from './DevQuickCard.vue';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{ open: boolean; boards: readonly Board[]; users: Person[]; lastBoardId: number | null }>();
const emit = defineEmits<{ (e: 'update:open', open: boolean): void; (e: 'created'): void }>();

/** Вехи заводят в «Релизах», закрытые доски новых задач не ждут. */
const choices = computed(() => props.boards.filter((b) => !b.closedAt && b.kind !== 'milestones' && b.columns.length > 0));
const groups = computed(() => {
  const byProject = new Map<string, Board[]>();
  for (const b of choices.value) {
    const name = b.projectName ?? t('Без проекта');
    byProject.set(name, [...(byProject.get(name) ?? []), b]);
  }
  return [...byProject].sort(([a], [b]) => a.localeCompare(b, intlLocale()));
});
const boardId = ref<number | null>(null);
const board = computed(() => choices.value.find((b) => b.id === boardId.value) ?? null);
/** Новая мысль ложится в начало пути: колонка бэклога, а без неё — первая. */
const column = computed(() => board.value?.columns.find((c) => c.stage === 'backlog') ?? board.value?.columns[0] ?? null);

watch(() => props.open, (open) => {
  if (open && !board.value) boardId.value = (choices.value.find((b) => b.id === props.lastBoardId) ?? choices.value[0])?.id ?? null;
}, { immediate: true });
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ t('Новая задача') }}</DialogTitle>
        <DialogDescription>{{ column ? t('Ляжет в колонку «{v0}»', { v0: column.name }) : t('Нет ни одной открытой доски') }}</DialogDescription>
      </DialogHeader>
      <div v-if="choices.length" class="grid gap-1 text-xs text-muted-foreground">
        <label for="my-work-new-task-board">{{ t('Доска') }}</label>
        <Select
          :model-value="boardId != null ? String(boardId) : undefined"
          @update:model-value="(val) => { boardId = val ? Number(val) : null; }"
        >
          <SelectTrigger id="my-work-new-task-board" data-test="my-work-new-task-board" class="h-9 w-full text-sm text-foreground">
            <SelectValue :placeholder="t('Выберите доску')" />
          </SelectTrigger>
          <SelectContent class="max-h-72">
            <SelectGroup v-for="[project, items] in groups" :key="project">
              <SelectLabel class="text-xs font-medium text-muted-foreground">{{ project }}</SelectLabel>
              <SelectItem v-for="b in items" :key="b.id" :value="String(b.id)">{{ b.name }}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <DevQuickCard
        v-if="board && column" :key="column.id" start-open
        :project-id="board.projectId" :board-id="board.id" :column-id="column.id" :users="users" :sprint-ends-on="board.endsOn"
        @created="emit('created')" @closed="emit('update:open', false)"
      />
    </DialogContent>
  </Dialog>
</template>
