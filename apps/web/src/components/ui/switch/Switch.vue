<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import {
  SwitchRoot,
  type SwitchRootEmits,
  type SwitchRootProps,
  SwitchThumb,
  useForwardPropsEmits,
} from 'reka-ui';
import { cn } from '@/lib/utils';

export type SwitchSize = 'sm' | 'default';

const props = withDefaults(
  defineProps<
    SwitchRootProps & {
      class?: HTMLAttributes['class'];
      size?: SwitchSize;
    }
  >(),
  { size: 'default' },
);
const emits = defineEmits<SwitchRootEmits>();

const delegated = computed(() => {
  const { class: _ignored, size: _size, ...rest } = props;
  return rest;
});
const forwarded = useForwardPropsEmits(delegated, emits);

const rootSizeClass = computed(() => (props.size === 'sm' ? 'h-6 w-10' : 'h-6 w-11'));
const thumbTranslateClass = computed(() =>
  props.size === 'sm'
    ? 'data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0'
    : 'data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0',
);
</script>

<template>
  <SwitchRoot
    v-bind="forwarded"
    data-slot="switch"
    :data-size="props.size"
    :class="cn(
      'peer inline-flex shrink-0 cursor-pointer items-center rounded-full border border-control-border bg-surface-subtle p-0.5 shadow-xs outline-none transition-[background-color,border-color,box-shadow] motion-hover motion-reduce:transition-none hover:border-control-hover focus-visible:focus-ring aria-invalid:invalid-field disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:hover:border-primary-hover data-[state=checked]:hover:bg-primary-hover',
      rootSizeClass,
      props.class,
    )"
  >
    <SwitchThumb
      data-slot="switch-thumb"
      :class="cn(
        'pointer-events-none block size-[18px] rounded-full bg-foreground/80 shadow-xs ring-0 transition-[transform,background-color] motion-hover motion-reduce:transition-none data-[state=checked]:bg-primary-foreground',
        thumbTranslateClass,
      )"
    />
  </SwitchRoot>
</template>
