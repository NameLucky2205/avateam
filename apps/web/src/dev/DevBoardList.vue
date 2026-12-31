<script setup lang="ts">
// Режим «Список» — как в Weeek: таблица задач доски с заливкой строк по
// приоритету, зачёркнутыми выполненными и иерархией подзадач отступом.
import { computed } from 'vue';
import type { Board, BoardCard } from '../api';
import { priorityFill, isDueOverdue } from './board-colors';
import { closedStatusBadge, isClosedCard } from './board-closed';
import { boardCardKey, boardNumberTitle } from './board-cards';
import { tagStyle } from './board-avatars';
import PersonAvatar from './PersonAvatar.vue';
import { Button } from '@/components/ui/button';
import { CheckCircle2, Circle, CalendarClock } from '@/components/icons';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  board: Board;
  cards: BoardCard[];
  /**
   * Получены ли карточки. «На доске нет задач» говорим только про
   * загруженную доску: пока едут или после ошибки это была бы неправда
   * (аудит QA 16.10.2026, M9). Ошибку с «Повторить» показывает доска над списком.
   */
  state?: 'loading' | 'error' | 'ready';
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'complete', card: BoardCard): void;
}>();

const PRIORITY_LABELS: Readonly<Record<number, { label: string; cls: string }>> = {
  1: { label: t('высокий'), cls: 'bg-status-danger-bg text-status-danger-fg' },
  2: { label: t('средний'), cls: 'bg-status-warning-bg text-status-warning-fg' },
  3: { label: t('низкий'), cls: 'bg-status-success-bg text-status-success-fg' },
};

function columnName(columnId: number): string {
  return props.board.columns.find((c) => c.id === columnId)?.name ?? '';
}

function columnOf(c: BoardCard): Board['columns'][number] | undefined {
  return props.board.columns.find((x) => x.id === c.columnId);
}

/** Закрыта по колонке или по статусу — как на канбане (жучок №134). */
function isDone(c: BoardCard): boolean {
  return isClosedCard(c, columnOf(c));
}

/** Конечный статус, о котором колонка молчит: «Отменена» в «Бэклоге». */
function statusBadge(c: BoardCard): string | null {
  return closedStatusBadge(c, columnOf(c));
}

// Колонки идут в порядке доски, задачи внутри — по рангу.
const rows = computed<BoardCard[]>(() => {
  const order = new Map(props.board.columns.map((c, i) => [c.id, i]));
  return [...props.cards].sort((a, b) =>
    (order.get(a.columnId) ?? 99) - (order.get(b.columnId) ?? 99) || a.rank - b.rank || a.id - b.id
  );
});

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(intlLocale(), { day: '2-digit', month: 'short', year: 'numeric' });
}
</script>

<template>
  <div class="min-h-0 w-full flex-1 overflow-auto rounded-lg border border-border">
    <table class="w-full border-collapse text-sm">
      <thead class="sticky top-0 bg-background text-left text-xs text-muted-foreground">
        <tr class="border-b border-border">
          <th class="px-3 py-2 font-medium">{{ t('Наименование') }}</th>
          <th class="w-20 px-2 py-2 font-medium">{{ t('Номер') }}</th>
          <th class="w-40 px-2 py-2 font-medium">{{ t('Исполнитель') }}</th>
          <th class="w-36 px-2 py-2 font-medium">{{ t('Колонка') }}</th>
          <th class="w-32 whitespace-nowrap px-2 py-2 font-medium">{{ t('Дата') }}</th>
          <th class="w-28 px-2 py-2 font-medium">{{ t('Приоритет') }}</th>
          <th class="w-44 px-2 py-2 font-medium">{{ t('Теги') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="c in rows"
          :key="c.id"
          class="cursor-pointer border-b border-border/60 transition-colors hover:bg-row-hover"
          :style="priorityFill(c.priority, c.frozen)"
          tabindex="0"
          @keydown.enter.self.prevent="emit('open-record', c.id)"
          @click="emit('open-record', c.id)"
        >
          <td class="px-3 py-1.5">
            <div class="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="group size-6 shrink-0 rounded-full hover:bg-muted/60"
                :aria-label="isDone(c) ? t('Задача выполнена: {v0}', { v0: c.title }) : t('Выполнить задачу: {v0}', { v0: c.title })"
                :title="isDone(c) ? t('Задача закрыта: {v0}', { v0: statusBadge(c) ?? c.statusName ?? t('выполнена') }) : t('Выполнить задачу')"
                @click.stop="isDone(c) ? undefined : emit('complete', c)"
              >
                <CheckCircle2 v-if="isDone(c)" class="size-4 text-status-success-fg" />
                <Circle v-else class="size-4 text-muted-foreground group-hover:text-status-success-fg" />
              </Button>
              <span class="min-w-0 flex-1 truncate" :class="isDone(c) ? 'text-muted-foreground line-through' : ''">
                {{ c.title }}
              </span>
            </div>
          </td>
          <td class="px-2 py-1.5 text-xs tabular-nums text-muted-foreground" :title="boardNumberTitle(c.seq, c.id)">{{ boardCardKey(c.seq, c.id, board.projectTaskKey) }}</td>
          <td class="px-2 py-1.5">
            <div class="flex items-center gap-1">
              <PersonAvatar v-for="a in c.assignees.slice(0, 2)" :key="a.id" :name="a.name" class="size-6 text-xs" :title="a.name" />
              <span class="min-w-0 truncate text-xs text-muted-foreground">
                {{ c.assignees[0]?.name ?? '' }}{{ c.assignees.length > 2 ? ` +${c.assignees.length - 2}` : '' }}
              </span>
            </div>
          </td>
          <td class="px-2 py-1.5 text-xs text-muted-foreground">
            {{ columnName(c.columnId) }}
            <span
              v-if="statusBadge(c)"
              class="ml-1 rounded bg-muted px-1 py-px text-xs font-medium text-foreground/70"
            >{{ statusBadge(c) }}</span>
          </td>
          <td class="whitespace-nowrap px-2 py-1.5 text-xs">
            <span v-if="c.dueAt" class="inline-flex items-center gap-1 whitespace-nowrap" :class="isDueOverdue(c.dueAt, isDone(c)) ? 'text-destructive' : 'text-muted-foreground'">
              <CalendarClock class="size-3 shrink-0" /> {{ shortDate(c.dueAt) }}
            </span>
          </td>
          <td class="px-2 py-1.5">
            <span
              v-if="c.priority != null && PRIORITY_LABELS[c.priority]"
              class="whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium"
              :class="PRIORITY_LABELS[c.priority]!.cls"
            >● {{ PRIORITY_LABELS[c.priority]!.label }}</span>
            <span v-else-if="c.frozen" class="whitespace-nowrap rounded-full bg-status-info-bg px-2 py-0.5 text-xs font-medium text-status-info-fg">{{ t('● заморожен') }}</span>
          </td>
          <td class="px-2 py-1.5">
            <div class="flex flex-wrap gap-1">
              <span
                v-for="t in c.tags.slice(0, 3)"
                :key="t"
                class="rounded px-1.5 py-px text-xs font-medium"
                :style="tagStyle(t)"
              >{{ t }}</span>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="rows.length === 0 && (state ?? 'ready') === 'ready'" class="p-6 text-center text-sm text-muted-foreground"> {{ t('На доске нет задач') }} </p>
    <p v-else-if="rows.length === 0 && state === 'loading'" class="p-6 text-center text-sm text-muted-foreground"> {{ t('Загружаем задачи…') }} </p>
  </div>
</template>
