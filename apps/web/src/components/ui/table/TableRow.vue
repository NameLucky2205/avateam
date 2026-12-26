<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

const props = defineProps<{ class?: HTMLAttributes['class'] }>();
</script>

<template>
  <tr :class="cn('border-b border-table-divider transition-colors hover:bg-row-hover data-[state=selected]:bg-row-selected data-[state=selected]:shadow-[inset_2px_0_0_var(--table-row-selected-edge)]', props.class)">
    <slot />
  </tr>
</template>
