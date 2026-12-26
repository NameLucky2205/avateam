<script setup lang="ts">
// Диалог «Подключить календарь» — тонкая обёртка над CalendarAccountsManager
// (тот же блок показывается в разделе Настройки → Календари).
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Link2 } from '@/components/icons';
import CalendarAccountsManager from './CalendarAccountsManager.vue';
import { t } from '@/i18n';

defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'changed'): void;
}>();
</script>

<template>
  <Dialog :open="open" @update:open="(v: boolean) => emit('update:open', v)">
    <DialogContent class="sm:max-w-lg" :description="t('Подключить календарь')">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Link2 class="size-4" />
          </span> {{ t('Подключить календарь') }} </DialogTitle>
        <DialogDescription> {{ t('Внешние календари показываются вместе с задачами и встречами в виджете.') }} </DialogDescription>
      </DialogHeader>

      <div class="max-h-[70vh] overflow-y-auto pr-1">
        <CalendarAccountsManager @changed="emit('changed')" />
      </div>
    </DialogContent>
  </Dialog>
</template>
