<script setup lang="ts">
// Приоритет не только цветом полосы: стрелка вверх, черта, стрелка вниз (GitLab #402).
import { computed } from 'vue';
import { ArrowDown, ArrowUp, Minus } from '@/components/icons';
import { priorityDef } from '../tasks/task-meta';
import { t } from '@/i18n';

const props = defineProps<{ priority: number | null }>();
const label = computed(() => { const p = priorityDef(props.priority); return p && t('{v0} приоритет', { v0: p.label }); });
const icon = computed(() => (props.priority === 1 ? ArrowUp : props.priority === 2 ? Minus : ArrowDown));
</script>

<template>
  <span v-if="label" class="inline-flex shrink-0 text-foreground" :title="label" data-test="priority-mark">
    <component :is="icon" class="size-3" aria-hidden="true" /><span class="sr-only">{{ label }}</span>
  </span>
</template>
