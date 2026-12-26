<script setup lang="ts">
import { computed } from 'vue';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { KEY_TTL_CHOICES, ttlDateBounds, type KeyTtlChoice } from './key-expiry';
import { t } from '@/i18n';

// Выбор срока ключа: 30/90/180/365 дней или конкретная дата. Бессрочного
// варианта нет намеренно — решение владельца от 16.10.2026 (№60679).

const choice = defineModel<KeyTtlChoice>('choice', { required: true });
const date = defineModel<string>('date', { required: true });
defineProps<{ disabled?: boolean; idPrefix: string }>();

const bounds = computed(() => ttlDateBounds());

function setChoice(v: unknown): void {
  if (typeof v === 'string' && KEY_TTL_CHOICES.some((c) => c.value === v)) choice.value = v as KeyTtlChoice;
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-2">
    <Select :model-value="choice" :disabled="disabled" @update:model-value="setChoice">
      <SelectTrigger :id="`${idPrefix}-ttl`" class="h-9 w-[150px]" :aria-label="t('Срок действия ключа')">
        <SelectValue :placeholder="t('Срок')" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem v-for="c in KEY_TTL_CHOICES" :key="c.value" :value="c.value">{{ t(c.label) }}</SelectItem>
      </SelectContent>
    </Select>
    <Input
      v-if="choice === 'date'"
      v-model="date"
      type="date"
      :min="bounds.min"
      :max="bounds.max"
      :disabled="disabled"
      class="h-9 w-[160px]"
      :aria-label="t('Ключ действует до')"
    />
  </div>
</template>
