<script setup lang="ts">
import type { ActionHelp } from '../lib/action-help';
import { t } from '@/i18n';
defineProps<ActionHelp>();
</script>

<template>
  <dl class="space-y-1 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
    <div><dt class="inline font-medium text-foreground">{{ t('Что произойдёт:') }}</dt>{{ ' ' }}<dd class="inline">{{ t(effect) }}</dd></div>
    <div><dt class="inline font-medium text-foreground">{{ t('Затронет:') }}</dt>{{ ' ' }}<dd class="inline">{{ t(scope) }}</dd></div>
    <div><dt class="inline font-medium text-foreground">{{ t('Как отменить:') }}</dt>{{ ' ' }}<dd class="inline">{{ t(undo) }}</dd></div>
  </dl>
</template>
