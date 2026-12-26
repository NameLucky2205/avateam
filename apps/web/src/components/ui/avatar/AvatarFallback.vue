<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import { AvatarFallback, type AvatarFallbackProps } from 'reka-ui';
import { cn } from '@/lib/utils';
import { AVATAR_TONES, type AvatarTone } from './tones';

const props = defineProps<AvatarFallbackProps & {
  class?: HTMLAttributes['class'];
  /** Тон из палитры категорий темы; без него — прежний серый. */
  tone?: AvatarTone;
}>();

const delegated = computed(() => {
  const { class: _ignored, tone: _tone, ...rest } = props;
  return rest;
});
</script>

<template>
  <AvatarFallback
    v-bind="delegated"
    :class="cn(
      'flex size-full items-center justify-center rounded-full bg-tone-neutral-bg text-xs font-medium text-foreground ring-1 ring-inset ring-border/70',
      props.tone && ['ring-0', AVATAR_TONES[props.tone]],
      props.class,
    )"
  >
    <slot />
  </AvatarFallback>
</template>
