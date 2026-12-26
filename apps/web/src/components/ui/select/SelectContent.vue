<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import {
  SelectContent,
  type SelectContentEmits,
  type SelectContentProps,
  SelectPortal,
  SelectViewport,
  useForwardPropsEmits,
} from 'reka-ui';
import { cn } from '@/lib/utils';

const props = withDefaults(
  defineProps<SelectContentProps & { class?: HTMLAttributes['class'] }>(),
  { position: 'popper' },
);
const emits = defineEmits<SelectContentEmits>();

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
const forwarded = useForwardPropsEmits(delegated, emits);
</script>

<template>
  <SelectPortal>
    <SelectContent
      v-bind="forwarded"
      :class="cn(
        'relative z-[var(--z-popover,70)] max-h-96 min-w-32 overflow-hidden rounded-popover border border-border-popover bg-surface-popover text-popover-foreground shadow-popover data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
        props.class,
      )"
    >
      <SelectViewport
        class="p-1"
        :class="position === 'popper' ? 'w-full min-w-[var(--reka-select-trigger-width)]' : ''"
      >
        <slot />
      </SelectViewport>
    </SelectContent>
  </SelectPortal>
</template>
