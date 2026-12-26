<script setup lang="ts">
// Живой блок доски на странице вики: считается при каждом открытии страницы.
// Сводка — очки и прогресс; колонки — текущая раскладка карточек.
import type { WikiBlock } from '../api';
import { KanbanSquare, AlertTriangle } from '@/components/icons';
import { t } from '@/i18n';

defineProps<{ block: Extract<WikiBlock, { type: 'board' }> }>();
const emit = defineEmits<{ (e: 'open-record', id: number): void }>();

function share(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}
</script>

<template>
  <section class="rounded-lg border border-border bg-muted/20 p-3">
    <div class="mb-2 flex items-center gap-2 text-sm">
      <KanbanSquare class="size-4 text-muted-foreground" />
      <template v-if="block.name">
        <span class="font-semibold">{{ block.name }}</span>
        <span v-if="block.closedAt" class="text-xs text-muted-foreground">{{ t('— спринт закрыт') }}</span>
        <span class="flex-1"></span>
        <span class="text-[11px] text-muted-foreground">{{ t('состояние на момент открытия страницы') }}</span>
      </template>
      <span v-else class="inline-flex items-center gap-1.5 text-muted-foreground">
        <AlertTriangle class="size-3.5" /> {{ t('Доска удалена — блок больше ничего не показывает') }} </span>
    </div>

    <template v-if="block.name && block.summary">
      <div class="flex flex-wrap items-baseline gap-x-3 text-sm">
        <span>{{ block.summary.donePoints }} {{ t('из') }} {{ block.summary.totalPoints }} {{ t('очков') }}</span>
        <span class="text-muted-foreground">{{ block.summary.doneCards }} {{ t('из') }} {{ block.summary.totalCards }} {{ t('задач') }}</span>
        <span class="ml-auto font-semibold tabular-nums">
          {{ share(block.summary.donePoints, block.summary.totalPoints) }}%
        </span>
      </div>
      <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          class="h-full rounded-full bg-primary"
          :style="{ width: `${share(block.summary.donePoints, block.summary.totalPoints)}%` }"
        ></div>
      </div>
    </template>

    <div
      v-if="block.view === 'columns' && block.columns.length > 0"
      class="mt-3 flex gap-2 overflow-x-auto"
    >
      <div
        v-for="col in block.columns"
        :key="col.name"
        class="w-52 shrink-0 rounded-md border border-border bg-background p-2"
      >
        <div class="mb-1 flex items-baseline gap-1.5 text-xs font-semibold">
          {{ col.name }}
          <span class="font-normal tabular-nums text-muted-foreground">{{ col.cards.length }}</span>
        </div>
        <ul class="space-y-1">
          <li
            v-for="c in col.cards"
            :key="c.id"
            class="cursor-pointer truncate rounded px-1.5 py-1 text-xs transition-colors hover:bg-muted"
            :title="c.title"
            role="button"
            tabindex="0"
            @keydown.enter.self.prevent="emit('open-record', c.id)"
            @keydown.space.self.prevent="emit('open-record', c.id)"
            @click="emit('open-record', c.id)"
          >
            <span class="tabular-nums text-muted-foreground">#{{ c.seq ?? c.id }}</span>
            {{ c.title }}
          </li>
          <li v-if="col.cards.length === 0" class="px-1.5 py-1 text-xs text-muted-foreground">{{ t('пусто') }}</li>
        </ul>
      </div>
    </div>
  </section>
</template>
