<script setup lang="ts">
// «Решения по задачам» в строке «Истории спринтов»: что решили по каждой незаконченной (GitLab #405).
import { computed } from 'vue';
import type { BoardCard, BoardSprint } from '../api';
import { boardCardKey } from './board-cards';
import { decisionText } from './sprint-close-plan';
import { t } from '@/i18n';

const props = defineProps<{ sprint: BoardSprint; sprints: readonly BoardSprint[]; cards: readonly BoardCard[]; taskKey: string | null }>();

const rows = computed(() => {
  const cards = new Map(props.cards.map((c) => [c.id, c]));
  const target = props.sprints.find((s) => s.id === props.sprint.summary.carryTargetSprintId)?.name ?? null;
  return (props.sprint.summary.decisions ?? []).map((d) => {
    const card = cards.get(d.recordId);
    return { id: d.recordId, key: boardCardKey(card?.seq, d.recordId, props.taskKey), title: card?.title ?? '', text: decisionText(d, target) };
  });
});
</script>

<template>
  <details class="basis-full" :data-test="`sprint-decisions-${sprint.id}`">
    <summary class="inline-flex min-h-6 cursor-pointer items-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"> {{ t('Решения по задачам ·') }} {{ rows.length }}
    </summary>
    <ul class="mt-1 flex flex-col gap-1">
      <li v-for="r in rows" :key="r.id" class="flex flex-wrap gap-x-2">
        <span class="text-muted-foreground">{{ r.key }}</span>
        <span v-if="r.title" class="min-w-0 break-words">{{ r.title }}</span>
        <span class="text-muted-foreground">— {{ r.text }}</span>
      </li>
    </ul>
  </details>
</template>
