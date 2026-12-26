<script setup lang="ts">
// Тонкая модальная обёртка над RecordDetailPanel — для открытия карточки
// «поверх любого экрана» (палитра/недавние/поиск/уведомления). Основной
// трёхпанельный режим использует RecordDetailPanel напрямую как боковую колонку.
import { computed } from 'vue';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import RecordDetailPanel from './RecordDetailPanel.vue';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean; recordId: number | null }>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'updated'): void;
  (e: 'open-record', id: number): void;
  (e: 'open-mail', payload: { messageId: number; reply: boolean }): void;
}>();

const openProxy = computed({
  get: () => props.open,
  set: (v: boolean) => emit('update:open', v),
});
</script>

<template>
  <Sheet v-model:open="openProxy">
    <SheetContent
      side="right"
      class="flex w-full flex-col p-0 sm:max-w-[min(68rem,94vw)]"
      overlay-class="bg-transparent backdrop-blur-0"
      :show-close="false"
      :description="t('Карточка записи')"
    >
      <SheetTitle class="sr-only">{{ t('Карточка записи') }}</SheetTitle>
      <RecordDetailPanel
        :record-id="recordId"
        embedded
        @updated="emit('updated')"
        @close="openProxy = false"
        @open-record="(id: number) => emit('open-record', id)"
        @open-mail="(payload) => emit('open-mail', payload)"
      />
    </SheetContent>
  </Sheet>
</template>
