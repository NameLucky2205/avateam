<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

const props = defineProps<{ class?: HTMLAttributes['class'] }>();
const model = defineModel<string | null>();
</script>

<template>
  <textarea
    v-model="model"
    :class="cn(
      'flex min-h-16 w-full rounded-lg border border-control bg-surface-card px-3 py-2 text-sm shadow-[0_1px_1px_rgba(15,23,42,0.03)] transition-[border-color,box-shadow,background-color] motion-hover placeholder:text-muted-foreground hover:border-control-hover outline-none focus-visible:focus-ring-field focus-visible:border-focus disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:invalid-field',
      props.class,
    )"
  />
</template>
