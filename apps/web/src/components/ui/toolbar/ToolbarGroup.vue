<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

const props = withDefaults(defineProps<{
  align?: 'start' | 'end';
  class?: HTMLAttributes['class'];
}>(), {
  align: 'start',
});
</script>

<template>
  <div :class="cn('flex min-w-0 flex-wrap items-center gap-1.5', align === 'end' ? 'ml-auto' : '', props.class)">
    <slot />
  </div>
</template>
