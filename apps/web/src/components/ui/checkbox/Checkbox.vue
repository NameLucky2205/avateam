<script setup lang="ts">
import { computed, type HTMLAttributes } from 'vue';
import {
  CheckboxIndicator,
  CheckboxRoot,
  type CheckboxRootEmits,
  type CheckboxRootProps,
  useForwardPropsEmits,
} from 'reka-ui';
import { Check } from '@/components/icons';
import { cn } from '@/lib/utils';

const props = defineProps<CheckboxRootProps & { class?: HTMLAttributes['class'] }>();
const emits = defineEmits<CheckboxRootEmits>();

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
const forwarded = useForwardPropsEmits(delegated, emits);
</script>

<template>
  <CheckboxRoot
    v-bind="forwarded"
    :class="cn(
      'peer group inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-50',
      props.class,
    )"
  >
    <span
      class="flex size-4 items-center justify-center rounded border border-control shadow-sm transition-colors group-hover:border-control-hover group-aria-invalid:invalid-field group-data-[state=checked]:border-primary group-data-[state=checked]:bg-primary group-data-[state=checked]:text-primary-foreground group-data-[state=indeterminate]:border-primary group-data-[state=indeterminate]:bg-primary group-data-[state=indeterminate]:text-primary-foreground"
    >
      <CheckboxIndicator class="flex h-full w-full items-center justify-center text-current">
        <!-- mono: галочка одним цветом. Двухцветная рисовала короткую ножку
             акцентом (индиго), и на синей заливке отмеченного флажка та
             пропадала — оставалась «полоска» (жалоба владельца 09.12.2026).
             Правило «на заливке акцент = цвет текста» (index.css, ds-v3:icons)
             заливку data-[state=checked]:bg-primary не видит. -->
        <Check class="size-3.5" variant="mono" />
      </CheckboxIndicator>
    </span>
  </CheckboxRoot>
</template>
