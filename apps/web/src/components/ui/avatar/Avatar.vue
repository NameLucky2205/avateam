<script setup lang="ts">
import { computed, defineAsyncComponent, type HTMLAttributes } from 'vue';
import { AvatarRoot, type AvatarRootProps } from 'reka-ui';
import { cn } from '@/lib/utils';

const HolidayBadge = defineAsyncComponent(() => import('@/holidays/HolidayBadge.vue'));
const props = defineProps<AvatarRootProps & { class?: HTMLAttributes['class']; holidayIcon?: string }>();

const delegated = computed(() => {
  const { class: _ignored, holidayIcon: _icon, ...rest } = props;
  return rest;
});
</script>

<template>
  <AvatarRoot
    v-bind="delegated"
    :class="cn('relative flex size-9 shrink-0 overflow-hidden rounded-full', props.holidayIcon && 'overflow-visible', props.class)"
  >
    <slot />
    <HolidayBadge v-if="holidayIcon" :icon="holidayIcon" />
  </AvatarRoot>
</template>
