<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import { SelectIcon, SelectTrigger, type SelectTriggerProps, useForwardProps } from 'reka-ui';
import { ChevronDown } from '@/components/icons';
import { cn } from '@/lib/utils';

const props = defineProps<SelectTriggerProps & { class?: HTMLAttributes['class'] }>();

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
const forwarded = useForwardProps(delegated);
</script>

<template>
  <SelectTrigger
    v-bind="forwarded"
    :class="cn(
      'flex h-[var(--v5b-density-control-h,2.25rem)] w-full items-center justify-between gap-2 rounded-lg border border-control bg-surface-card px-3 py-1 text-sm shadow-[0_1px_1px_rgba(15,23,42,0.03)] whitespace-nowrap transition-[border-color,box-shadow,background-color] motion-hover data-[placeholder]:text-muted-foreground hover:border-control-hover outline-none focus-visible:focus-ring-field focus-visible:border-focus data-[state=open]:border-focus disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:invalid-field [&>span]:line-clamp-1',
      props.class,
    )"
  >
    <slot />
    <SelectIcon as-child>
      <ChevronDown class="size-4 opacity-50" />
    </SelectIcon>
  </SelectTrigger>
</template>
