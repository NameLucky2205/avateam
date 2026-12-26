<script setup lang="ts" generic="T extends string | number">
// Сегментированный выбор одного значения (radio) для настроек почты
// поверх единого UI-Kit v2.3 SegmentedControl.
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';

defineProps<{
  modelValue: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  label?: string;
  ariaLabel?: string;
}>();

const emit = defineEmits<{ (e: 'update:modelValue', v: T): void }>();
</script>

<template>
  <div class="space-y-1.5">
    <p v-if="label" class="text-sm font-medium text-foreground">{{ label }}</p>
    <SegmentedControl
      :model-value="modelValue"
      :options="options"
      mode="radio"
      size="sm"
      :aria-label="ariaLabel ?? label"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </div>
</template>
