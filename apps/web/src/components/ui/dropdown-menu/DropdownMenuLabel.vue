<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import { DropdownMenuLabel, type DropdownMenuLabelProps } from 'reka-ui';
import { cn } from '@/lib/utils';

const props = defineProps<DropdownMenuLabelProps & { class?: HTMLAttributes['class'] }>();

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
</script>

<template>
  <DropdownMenuLabel
    v-bind="delegated"
    :class="cn('px-2 py-1.5 text-xs font-medium text-muted-foreground', props.class)"
  >
    <slot />
  </DropdownMenuLabel>
</template>
