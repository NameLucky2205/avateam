<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import { TabsList, type TabsListProps, useForwardProps } from 'reka-ui';
import { cn } from '@/lib/utils';

const props = defineProps<TabsListProps & { class?: HTMLAttributes['class'] }>();

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
const forwarded = useForwardProps(delegated);
</script>

<template>
  <TabsList
    v-bind="forwarded"
    :class="cn(
      'inline-flex h-9 items-center justify-center rounded-lg border border-border/55 bg-muted/75 p-1 text-muted-foreground',
      props.class,
    )"
  >
    <slot />
  </TabsList>
</template>
