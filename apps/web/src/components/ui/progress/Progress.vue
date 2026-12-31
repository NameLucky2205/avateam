<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import { ProgressIndicator, ProgressRoot, type ProgressRootProps } from 'reka-ui';
import { cn } from '@/lib/utils';

const props = defineProps<ProgressRootProps & { class?: HTMLAttributes['class'] }>();

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
</script>

<template>
  <ProgressRoot
    v-bind="delegated"
    :class="cn('relative h-2 w-full overflow-hidden rounded-full border border-control-border/60 bg-secondary [.hc_&]:border-control-border', props.class)"
  >
    <ProgressIndicator
      class="h-full w-full flex-1 bg-primary transition-[transform] duration-200 motion-reduce:transition-none"
      :style="{ transform: `translateX(-${100 - (props.modelValue ?? 0)}%)` }"
    />
  </ProgressRoot>
</template>
