<script setup lang="ts">
// «Доска: Спринт 24 ▾» — что открыто: спринты доски, все её карточки или
// карточки вне спринтов, и остальные доски проекта (GitLab #391).
import { computed } from 'vue';
import type { BoardSprint } from '../api';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Check, ChevronDown } from '@/components/icons';
import { sprintDates } from './backlog-rows';
import { t } from '@/i18n';

export type SprintSelection = { mode: 'all' | 'backlog' } | { mode: 'sprint'; id: number };

const props = defineProps<{
  boardId: number;
  boardName: string;
  sprints: BoardSprint[];
  selection: SprintSelection;
  /** Сколько карточек доски не входит ни в один открытый спринт. */
  outside: number;
  boards: ReadonlyArray<{ id: number; short: string }>;
}>();
const emit = defineEmits<{
  (e: 'select', value: SprintSelection): void;
  (e: 'board', id: number): void;
  (e: 'history'): void;
}>();

const open = computed(() => props.sprints.filter((s) => s.state !== 'closed'));
const closedCount = computed(() => props.sprints.length - open.value.length);
const selected = computed(() => {
  const s = props.selection;
  return s.mode === 'sprint' ? props.sprints.find((x) => x.id === s.id) ?? null : null;
});
const label = computed(() => {
  if (selected.value) return selected.value.name;
  return props.selection.mode === 'backlog' ? t('Вне спринта') : props.sprints.length > 0 ? t('Все карточки') : props.boardName;
});
const others = computed(() => props.boards.filter((b) => b.id !== props.boardId));
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button size="sm" variant="outline" class="max-w-full" data-test="sprint-picker">
        <span class="truncate">{{ t('Доска:') }} {{ label }}</span> <ChevronDown class="!size-3 opacity-60" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" class="max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto">
      <template v-if="sprints.length > 0">
        <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">{{ boardName }}</DropdownMenuLabel>
        <DropdownMenuItem
          v-for="s in open" :key="s.id" :data-test="`sprint-pick-${s.id}`" @select="emit('select', { mode: 'sprint', id: s.id })"
        >
          <Check class="size-3.5 shrink-0" :class="selected?.id === s.id ? '' : 'invisible'" />
          <span class="min-w-0 flex-1 truncate">{{ s.name }}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{{ s.state === 'active' ? t('идёт') : sprintDates(s) || t('без дат') }}</span>
        </DropdownMenuItem>
        <DropdownMenuItem data-test="sprint-pick-all" @select="emit('select', { mode: 'all' })">
          <Check class="size-3.5 shrink-0" :class="selection.mode === 'all' ? '' : 'invisible'" /> {{ t('Все карточки') }} </DropdownMenuItem>
        <DropdownMenuItem data-test="sprint-pick-backlog" @select="emit('select', { mode: 'backlog' })">
          <Check class="size-3.5 shrink-0" :class="selection.mode === 'backlog' ? '' : 'invisible'" />
          <span class="min-w-0 flex-1 truncate">{{ t('Вне спринта (бэклог)') }}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{{ outside }}</span>
        </DropdownMenuItem>
        <DropdownMenuItem v-if="closedCount > 0" data-test="sprint-pick-history" @select="emit('history')">
          <span class="size-3.5 shrink-0"></span>
          <span class="min-w-0 flex-1 truncate">{{ t('История спринтов') }}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{{ closedCount }}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator v-if="others.length > 0" />
      </template>
      <template v-if="others.length > 0">
        <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">{{ t('Доски проекта') }}</DropdownMenuLabel>
        <DropdownMenuItem v-for="b in others" :key="b.id" :data-test="`sprint-pick-board-${b.id}`" @select="emit('board', b.id)">
          <span class="size-3.5 shrink-0"></span><span class="min-w-0 flex-1 truncate">{{ b.short }}</span>
        </DropdownMenuItem>
      </template>
      <p v-if="sprints.length === 0 && others.length === 0" class="px-2 py-1.5 text-xs text-muted-foreground">{{ t('Других открытых досок в проекте нет') }}</p>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
