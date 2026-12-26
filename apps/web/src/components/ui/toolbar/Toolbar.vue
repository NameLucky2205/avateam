<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';
import { toolbarVariants, type ToolbarVariants } from '.';

const props = withDefaults(defineProps<{
  variant?: ToolbarVariants['variant'];
  ariaLabel?: string;
  sticky?: boolean;
  class?: HTMLAttributes['class'];
}>(), {
  variant: 'default',
  sticky: false,
});
</script>

<template>
  <div
    role="toolbar"
    :aria-label="ariaLabel"
    :data-toolbar-variant="variant"
    :class="cn(
      toolbarVariants({ variant }),
      sticky ? 'sticky top-0 z-[var(--z-sticky-head)]' : '',
      props.class,
    )"
  >
    <slot />
  </div>
</template>
