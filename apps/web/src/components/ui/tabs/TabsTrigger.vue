<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import { TabsTrigger, type TabsTriggerProps, useForwardProps } from 'reka-ui';
import { cn } from '@/lib/utils';

const props = defineProps<TabsTriggerProps & { class?: HTMLAttributes['class'] }>();

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
const forwarded = useForwardProps(delegated);
</script>

<template>
  <TabsTrigger
    v-bind="forwarded"
    :class="cn(
      'inline-flex items-center justify-center whitespace-nowrap rounded-md border border-transparent px-3 py-1 text-sm font-medium transition-[color,background-color,border-color,box-shadow] motion-hover hover:text-foreground outline-none focus-visible:focus-ring disabled:pointer-events-none disabled:opacity-50 data-[state=active]:border-border/70 data-[state=active]:bg-surface-card data-[state=active]:text-foreground data-[state=active]:shadow-card',
      props.class,
    )"
  >
    <slot />
  </TabsTrigger>
</template>
