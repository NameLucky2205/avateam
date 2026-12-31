<script setup lang="ts">
// Переключатель настроек почты на базе UI-Kit <Switch>.
// Иммутабельность: значение не мутируем — эмитим новое через v-model.
import { computed } from 'vue';
import { Switch } from '@/components/ui/switch';

const props = defineProps<{
  modelValue: boolean;
  label: string;
  hint?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>();

const checked = computed<boolean>(() => props.modelValue);

function onUpdate(value: boolean): void {
  if (props.disabled) return;
  emit('update:modelValue', value);
}
</script>

<template>
  <div class="flex items-start justify-between gap-4">
    <div class="min-w-0">
      <p class="text-sm font-medium text-foreground">{{ label }}</p>
      <p v-if="hint" class="mt-0.5 text-xs leading-snug text-muted-foreground">{{ hint }}</p>
    </div>
    <Switch
      :model-value="checked"
      :aria-label="label"
      :disabled="disabled"
      @update:model-value="onUpdate"
    />
  </div>
</template>
