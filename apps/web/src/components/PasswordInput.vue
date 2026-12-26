<script setup lang="ts">
// Поле пароля с «глазиком»: кнопка показать/скрыть введённый пароль.
// Обёртка над ui/Input, v-model как у обычного инпута.
import { ref } from 'vue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Eye, EyeOff } from '@/components/icons';
import { t } from '@/i18n';

defineProps<{
  modelValue: string;
  placeholder?: string;
  id?: string;
  autocomplete?: string;
  disabled?: boolean;
  required?: boolean;
}>();
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>();

const visible = ref(false);
</script>

<template>
  <div class="relative">
    <Input
      :id="id"
      :model-value="modelValue"
      :type="visible ? 'text' : 'password'"
      :autocomplete="autocomplete ?? 'new-password'"
      :placeholder="placeholder"
      :disabled="disabled"
      :required="required"
      class="pr-9"
      @update:model-value="emit('update:modelValue', String($event))"
    />
    <!-- Enter на кнопке не должен запускать обработчик входа на обёртке.
         Нативное нажатие Enter и пробелом сохраняется. -->
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      class="absolute inset-y-0 right-0 h-auto w-9 rounded-l-none border-0 text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0 disabled:pointer-events-auto disabled:cursor-not-allowed"
      :title="visible ? t('Скрыть пароль') : t('Показать пароль')"
      :aria-label="visible ? t('Скрыть пароль') : t('Показать пароль')"
      :disabled="disabled"
      @keydown.enter.stop
      @click="visible = !visible"
    >
      <EyeOff v-if="visible" class="size-4" />
      <Eye v-else class="size-4" />
    </Button>
  </div>
</template>
