<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

export interface ButtonGroupProps {
  orientation?: 'horizontal' | 'vertical';
  attached?: boolean;
  ariaLabel?: string;
  class?: HTMLAttributes['class'];
}

const props = withDefaults(defineProps<ButtonGroupProps>(), {
  orientation: 'horizontal',
  attached: true,
});

const ATTACHED_HORIZONTAL =
  '[&>*]:relative [&>*:hover]:z-[1] [&>*[data-selected=true]]:z-[2] [&>*[aria-pressed=true]]:z-[2] [&>*:focus-visible]:z-10! [&>*:not(:first-child)]:-ml-px [&>*:not(:first-child)]:rounded-l-none [&>*:not(:last-child)]:rounded-r-none';

const ATTACHED_VERTICAL =
  'flex-col [&>*]:relative [&>*:hover]:z-[1] [&>*[data-selected=true]]:z-[2] [&>*[aria-pressed=true]]:z-[2] [&>*:focus-visible]:z-10! [&>*:not(:first-child)]:-mt-px [&>*:not(:first-child)]:rounded-t-none [&>*:not(:last-child)]:rounded-b-none';
</script>

<template>
  <div
    role="group"
    :aria-label="ariaLabel"
    :data-orientation="orientation"
    :data-attached="attached ? 'true' : 'false'"
    :class="cn(
      'inline-flex items-stretch',
      attached
        ? (orientation === 'vertical' ? ATTACHED_VERTICAL : ATTACHED_HORIZONTAL)
        : (orientation === 'vertical' ? 'flex-col gap-1.5' : 'gap-1.5'),
      props.class,
    )"
  >
    <slot />
  </div>
</template>
