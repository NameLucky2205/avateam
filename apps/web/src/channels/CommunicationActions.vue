<script setup lang="ts">
import type { CommunicationQueueEntry } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { Check, RotateCcw } from '@/components/icons';
import CallButton from './CallButton.vue';
import { t } from '@/i18n';

// «Подробнее» здесь нет: подробности открывает имя клиента и щелчок по строке.
// Третья кнопка переносила действия на вторую строку, и строки журнала
// получались разной высоты.
defineProps<{ entry: CommunicationQueueEntry; busy?: boolean }>();
const emit = defineEmits<{
  (e: 'take', entry: CommunicationQueueEntry): void;
  (e: 'handle', entry: CommunicationQueueEntry): void;
  (e: 'reopen', entry: CommunicationQueueEntry): void;
}>();
</script>

<template>
  <div class="flex flex-nowrap items-center gap-1.5" @click.stop>
    <CallButton v-if="entry.channel === 'phone' && entry.recipient && entry.processing.status !== 'handled'" :record-id="entry.recordId" :phone="entry.recipient" compact />
    <Button v-if="entry.permissions.canTake && entry.processing.status === 'needs_reply'" variant="outline" size="sm" class="h-8 px-2.5" :disabled="busy" @click="emit('take', entry)">{{ t('Взять') }}</Button>
    <Button v-if="entry.permissions.canHandle && entry.processing.status !== 'handled'" variant="outline" size="sm" class="h-8 px-2.5" :disabled="busy" @click="emit('handle', entry)"><Check />{{ t('Обработать') }}</Button>
    <Button v-if="entry.permissions.canHandle && entry.processing.status === 'handled'" variant="outline" size="sm" class="h-8 px-2.5" :disabled="busy" @click="emit('reopen', entry)"><RotateCcw />{{ t('Вернуть в очередь') }}</Button>
  </div>
</template>
