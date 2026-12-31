<script setup lang="ts">
import { computed } from 'vue';
import type { CommunicationQueueEntry } from '@avateam/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ArrowDownLeft, ArrowUpRight, MessageSquare, UserRound } from '@/components/icons';
import { CHANNEL_ICONS } from './channel-icons';
import CommunicationActions from './CommunicationActions.vue';
import {
  COMMUNICATION_CHANNELS, communicationAnsweredBy, communicationClientName, communicationHasRecording, communicationRecordCaption, communicationRecordLabels,
  communicationSummary, exactCommunicationTime, processingLabel, shortCommunicationTime, visibleCommunicationResult,
} from './communication-view';
import { t } from '@/i18n';

const props = defineProps<{ entry: CommunicationQueueEntry; busy?: boolean; showProcessing?: boolean }>();
const emit = defineEmits<{
  (e: 'details', entry: CommunicationQueueEntry): void;
  (e: 'open-record', id: number): void;
  (e: 'take', entry: CommunicationQueueEntry): void;
  (e: 'handle', entry: CommunicationQueueEntry): void;
  (e: 'reopen', entry: CommunicationQueueEntry): void;
}>();

const channel = computed(() => COMMUNICATION_CHANNELS.find((item) => item.key === props.entry.channel));
const channelIcon = computed(() => CHANNEL_ICONS[props.entry.channel] ?? MessageSquare);
const channelText = computed(() => `${channel.value ? t(channel.value.label) : t('Обращение')}, ${props.entry.direction === 'in' ? t('входящее') : t('исходящее')}`);
const client = computed(() => communicationClientName(props.entry));
const clientDetails = computed(() => [props.entry.companyTitle, props.entry.bot?.title].filter(Boolean).join(' · '));
const summary = computed(() => communicationSummary(props.entry));
const result = computed(() => visibleCommunicationResult(props.entry));
const recordLabel = computed(() => `${communicationRecordLabels(props.entry.recordTypeKey).label} №${props.entry.recordId}`);
const caption = computed(() => communicationRecordCaption(props.entry));
const assignees = computed(() => props.entry.processing.assignees.map((person) => person.name).join(', '));
const answeredBy = computed(() => communicationAnsweredBy(props.entry));
const hasRecording = computed(() => communicationHasRecording(props.entry));

// Щелчок по строке открывает подробности, но не тогда, когда человек выделяет
// текст, чтобы скопировать номер или адрес.
function openFromRow(): void {
  if (window.getSelection()?.toString()) return;
  emit('details', props.entry);
}
</script>

<template>
  <!-- Щелчок по строке — только удобство для мыши. С клавиатуры подробности
       открывает кнопка с именем клиента, первая в строке. -->
  <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions, vuejs-accessibility/click-events-have-key-events -->
  <li
    class="grid cursor-pointer grid-cols-[2rem_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 px-4 py-3 transition-colors hover:bg-muted/30 lg:grid-cols-[2rem_minmax(0,12rem)_minmax(0,1fr)_2.75rem_12rem] lg:items-center"
    @click="openFromRow"
  >
    <span class="relative col-start-1 row-start-1 flex size-8 items-center justify-center rounded-full" :style="{ backgroundColor: `${channel?.color ?? '#888888'}1f`, color: channel?.color }" :title="channelText">
      <component :is="channelIcon" class="size-4" aria-hidden="true" />
      <span class="absolute -bottom-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full border bg-background text-muted-foreground" aria-hidden="true">
        <ArrowDownLeft v-if="entry.direction === 'in'" class="size-2.5" /><ArrowUpRight v-else class="size-2.5" />
      </span>
      <span class="sr-only">{{ channelText }}</span>
    </span>

    <div class="col-start-2 row-start-1 min-w-0 lg:col-start-auto lg:row-start-auto">
      <Button
        type="button"
        variant="link"
        size="xs"
        class="inline-flex h-auto min-h-6 max-w-full justify-start truncate rounded-sm px-0 py-0.5 text-left text-sm font-medium text-foreground hover:text-primary"
        @click.stop="emit('details', entry)"
      >{{ client }}</Button>
      <p v-if="clientDetails" class="truncate text-xs text-muted-foreground">{{ clientDetails }}</p>
    </div>

    <div class="col-span-2 col-start-2 min-w-0 lg:col-span-1 lg:col-start-auto">
      <p class="flex min-w-0 items-center gap-2 text-sm">
        <Badge v-if="showProcessing" variant="secondary" class="shrink-0 whitespace-nowrap text-xs">{{ processingLabel(entry.processing.status) }}</Badge>
        <span v-if="result" class="shrink-0 whitespace-nowrap rounded-md border px-1.5 py-px text-xs font-medium" :class="result.tone">{{ result.label }}</span>
        <span class="truncate" :title="entry.text">{{ summary }}</span>
        <span v-if="hasRecording" class="shrink-0 whitespace-nowrap rounded-md border border-border px-1.5 py-px text-xs text-muted-foreground" :title="t('Запись разговора сохранена — откройте подробности, чтобы прослушать')" data-test="row-has-recording">{{ t('есть запись') }}</span>
      </p>
      <p class="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground lg:flex-nowrap">
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto min-h-6 shrink-0 rounded-sm px-0 py-0.5 text-xs font-medium"
          @click.stop="emit('open-record', entry.recordId)"
        >{{ recordLabel }}</Button>
        <span v-if="caption" class="min-w-0 shrink-[10] truncate" :title="caption">· {{ caption }}</span>
        <span v-if="entry.ticketStatus" class="shrink-0">· {{ entry.ticketStatus.title }}</span>
        <span class="inline-flex min-w-0 max-w-48 items-center gap-1 lg:shrink-0" :title="assignees ? t('Ответственный: {v0}', { v0: assignees }) : t('Ответственный не назначен')">
          · <UserRound class="size-3 shrink-0" aria-hidden="true" /><span class="truncate">{{ assignees || t('Не назначен') }}</span>
        </span>
        <span v-if="answeredBy" class="shrink-0">· {{ answeredBy }}</span>
        <span v-if="showProcessing && entry.processing.handledBy" class="shrink-0">{{ t('· обработал') }} {{ entry.processing.handledBy.name }}</span>
      </p>
    </div>

    <time class="col-start-3 row-start-1 pt-0.5 text-right text-xs tabular-nums text-muted-foreground lg:col-start-auto lg:row-start-auto lg:pt-0 lg:text-sm" :datetime="entry.occurredAt" :title="exactCommunicationTime(entry.occurredAt)">{{ shortCommunicationTime(entry.occurredAt) }}</time>

    <div class="col-span-2 col-start-2 min-w-0 lg:col-span-1 lg:col-start-auto lg:flex lg:justify-end">
      <CommunicationActions :entry="entry" :busy="busy" @take="emit('take', $event)" @handle="emit('handle', $event)" @reopen="emit('reopen', $event)" />
    </div>
  </li>
</template>
