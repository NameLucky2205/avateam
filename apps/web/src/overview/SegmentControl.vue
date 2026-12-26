<script setup lang="ts" generic="T extends string">
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';

// Сегментированный переключатель (период / срез) поверх единого UI-Kit v2.3 SegmentedControl.
export type SegmentOption<V extends string> = SegmentedOption<V>;

defineProps<{ options: readonly SegmentOption<T>[]; ariaLabel?: string }>();
const model = defineModel<T>({ required: true });
</script>

<template>
  <SegmentedControl
    v-model="model"
    :options="options"
    mode="tab"
    size="sm"
    :aria-label="ariaLabel"
  />
</template>
