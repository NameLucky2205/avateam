<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

const props = defineProps<{ class?: HTMLAttributes['class'] }>();
const model = defineModel<string | number | null>();
</script>

<template>
  <input
    v-model="model"
    :class="cn(
      'flex h-[var(--v5b-density-control-h,2.25rem)] w-full rounded-lg border border-control bg-surface-card px-3 py-1 text-sm shadow-[0_1px_1px_rgba(15,23,42,0.03)] transition-[border-color,box-shadow,background-color] motion-hover placeholder:text-muted-foreground hover:border-control-hover outline-none focus-visible:focus-ring-field focus-visible:border-focus disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:invalid-field',
      props.class,
    )"
  >
</template>
