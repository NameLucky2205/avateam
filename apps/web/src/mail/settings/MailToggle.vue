<script setup lang="ts">
// Кнопочный toggle (switch-аналог) для настроек почты: в ui/* нет Switch, поэтому
// используем доступную кнопку role="switch" с aria-checked. Бренд-токены (primary/
// muted). Иммутабельность: значение не мутируем — эмитим новое через v-model.
import { computed } from 'vue';
import { Button } from '@/components/ui/button';

const props = defineProps<{
  modelValue: boolean;
  label: string;
  hint?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>();

const checked = computed<boolean>(() => props.modelValue);

function toggle(): void {
  if (props.disabled) return;
  emit('update:modelValue', !props.modelValue);
}
</script>

<template>
  <div class="flex items-start justify-between gap-4">
    <div class="min-w-0">
      <p class="text-sm font-medium text-foreground">{{ label }}</p>
      <p v-if="hint" class="mt-0.5 text-xs leading-snug text-muted-foreground">{{ hint }}</p>
    </div>
    <Button
      type="button"
      variant="ghost"
      role="switch"
      :aria-checked="checked"
      :aria-label="label"
      :disabled="disabled"
      class="relative h-6 w-11 shrink-0 justify-start gap-0 rounded-full border-0 p-0 motion-safe:active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50"
      :class="checked ? 'bg-primary hover:bg-primary-hover active:bg-primary-hover' : 'bg-muted-foreground/30 hover:bg-muted-foreground/40 active:bg-muted-foreground/45'"
      @click="toggle"
    >
      <span
        class="inline-block size-5 transform rounded-full bg-background shadow-sm transition-transform"
        :class="checked ? 'translate-x-[22px]' : 'translate-x-0.5'"
      ></span>
    </Button>
  </div>
</template>
