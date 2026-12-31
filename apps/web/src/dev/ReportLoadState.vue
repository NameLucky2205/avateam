<script setup lang="ts">
// Пока отчёт считается или не посчитался: одинаково для всех частей экрана.
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';

defineProps<{ loading: boolean; error: string }>();
defineEmits<{ retry: [] }>();
</script>

<template>
  <div v-if="error" role="alert" class="flex flex-wrap items-center gap-3 rounded-card border border-status-danger-border bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">
    <span class="min-w-0 flex-1">{{ error }}</span>
    <Button type="button" variant="link" size="xs" class="h-auto min-h-6 shrink-0 border-0 p-0 text-sm font-medium text-status-danger-fg underline" @click="$emit('retry')">{{ t('Повторить') }}</Button>
  </div>
  <div v-else-if="loading" class="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ t('Считаем…') }}</div>
</template>
