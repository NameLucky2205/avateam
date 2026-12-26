<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import { TabsContent, type TabsContentProps, useForwardProps } from 'reka-ui';
import { cn } from '@/lib/utils';

const props = defineProps<TabsContentProps & { class?: HTMLAttributes['class'] }>();

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
const forwarded = useForwardProps(delegated);
</script>

<template>
  <TabsContent
    v-bind="forwarded"
    :class="cn('mt-2 rounded-md outline-none focus-visible:focus-ring', props.class)"
  >
    <slot />
  </TabsContent>
</template>
