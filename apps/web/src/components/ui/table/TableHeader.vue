<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

const props = defineProps<{ class?: HTMLAttributes['class'] }>();
</script>

<template>
  <thead :class="cn('sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card [&_tr]:border-b [&_tr]:border-table-divider [&_tr:hover]:bg-transparent', props.class)">
    <slot />
  </thead>
</template>
