<script setup lang="ts">
// Полноэкранное окно ВЕТКИ переписки (двойной клик по строке списка, как Outlook).
// Переиспользует MailThreadReader внутри большого Dialog — разметку не дублируем,
// прокидываем :messages/:loading/:labels/:folder и все её emits, чтобы действия
// (ответить/переслать/звезда/прочитано/переместить/метка/архив/корзина/
// конвертация/открыть контакт/закрыть) работали и в окне. close закрывает окно.
import type { MailFolderKey, MailLabel, MailMessageDetail } from '../api';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import MailThreadReader from './MailThreadReader.vue';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  messages: MailMessageDetail[];
  loading: boolean;
  labels: MailLabel[];
  folder: MailFolderKey;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'replyMessage', base: MailMessageDetail): void;
  (e: 'replyAllMessage', base: MailMessageDetail): void;
  (e: 'forwardMessage', base: MailMessageDetail): void;
  (e: 'toggleStarMessage', payload: { id: number; starred: boolean }): void;
  (e: 'toggleReadMessage', payload: { id: number; unread: boolean }): void;
  (e: 'moveMessage', payload: { id: number; folder: MailFolderKey }): void;
  (e: 'labelMessage', payload: { id: number; labelId: number; on: boolean; current: number[] }): void;
  (e: 'archiveThread'): void;
  (e: 'deleteThread'): void;
  (e: 'moveThread', folder: MailFolderKey): void;
  (e: 'convert', target: 'task' | 'lead' | 'deal' | 'contract' | 'ticket'): void;
  (e: 'openContact', contactId: number): void;
  (e: 'stepCreated'): void;
}>();

function close(): void {
  emit('update:open', false);
}
</script>

<template>
  <Dialog :open="props.open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="flex h-[82vh] max-h-[82vh] w-[94vw] max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
      :description="t('Просмотр переписки в отдельном окне')"
    >
      <DialogHeader class="sr-only">
        <DialogTitle>{{ messages[0]?.subject || t('Переписка') }}</DialogTitle>
      </DialogHeader>

      <MailThreadReader
        :messages="messages"
        :loading="loading"
        :labels="labels"
        :folder="folder"
        class="min-h-0 flex-1 rounded-none border-0 shadow-none"
        @reply-message="(m) => emit('replyMessage', m)"
        @reply-all-message="(m) => emit('replyAllMessage', m)"
        @forward-message="(m) => emit('forwardMessage', m)"
        @toggle-star-message="(p) => emit('toggleStarMessage', p)"
        @toggle-read-message="(p) => emit('toggleReadMessage', p)"
        @move-message="(p) => emit('moveMessage', p)"
        @label-message="(p) => emit('labelMessage', p)"
        @archive-thread="emit('archiveThread')"
        @delete-thread="emit('deleteThread')"
        @move-thread="(f) => emit('moveThread', f)"
        @convert="(t) => emit('convert', t)"
        @open-contact="(id) => emit('openContact', id)"
        @step-created="emit('stepCreated')"
        @close="close"
      />
    </DialogContent>
  </Dialog>
</template>
