<script setup lang="ts">
/**
 * «Ответить» из строки списка обращений (AVA-61486).
 *
 * Окно с последними сообщениями переписки и тем же полем ответа, что в
 * карточке (ClientReplyBox): шаблоны, подпись канала, права — всё оттуда.
 * Отвечать, не видя, что написал клиент, бессмысленно, поэтому сверху — три
 * последних письма. Ленту грузим только по нажатию: список не платит запросом
 * за каждую строку.
 */
import { ref, watch } from 'vue';
import { api } from '../api';
import { Reply } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import ClientReplyBox from './ClientReplyBox.vue';
import { conversationTail, type ConversationLine, type FeedAction } from './ticket-contact';
import { stampLabel } from './ticket-list';
import { t } from '@/i18n';

const props = defineProps<{ recordId: number; channel: string; clientName?: string | null; title?: string | null; sourceActionId?: number }>();
const emit = defineEmits<{ (e: 'sent'): void }>();

/** Курсор «до» для последней страницы ленты: больше любого id действия (int4). */
const LATEST = 2_147_483_647;
/** Сколько действий ленты просмотреть: в обращении между письмами бывают комментарии и смены статуса. */
const FEED_PAGE = 30;

const open = ref(false);
const loading = ref(false);
const error = ref<string | null>(null);
const lines = ref<ConversationLine[]>([]);

async function loadConversation(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    const page = await api.recordActions(props.recordId, LATEST, FEED_PAGE);
    lines.value = conversationTail(page.actions as FeedAction[]);
  } catch (e) {
    lines.value = [];
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить переписку');
  } finally {
    loading.value = false;
  }
}
watch(open, (isOpen) => { if (isOpen) void loadConversation(); });

function onSent(): void {
  open.value = false;
  emit('sent');
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        class="h-auto w-auto shrink-0 rounded-md px-2 py-1 text-primary shadow-none [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :aria-label="t('Ответить клиенту: обращение №{v0}', { v0: recordId })"
        :title="t('Ответить клиенту ({v0}), не открывая обращение', { v0: channel })"
        @click.stop
      ><Reply class="size-3.5" aria-hidden="true" /></Button>
    </PopoverTrigger>
    <PopoverContent class="w-[28rem] max-w-[calc(100vw-2rem)] p-3" align="end">
      <div class="space-y-3" @click.stop>
        <p class="truncate text-xs text-muted-foreground">№{{ recordId }}<template v-if="title"> · {{ title }}</template></p>
        <div class="max-h-64 space-y-2 overflow-y-auto" role="region" :aria-label="t('Последние сообщения переписки')">
          <p v-if="loading" class="text-xs text-muted-foreground" role="status">{{ t('Загружаю переписку…') }}</p>
          <p v-else-if="error" class="text-xs text-destructive" role="alert">{{ t('Переписка не загрузилась:') }} {{ error }}</p>
          <p v-else-if="!lines.length" class="text-xs text-muted-foreground">{{ t('В обращении нет писем клиента — откройте его, чтобы посмотреть ленту.') }}</p>
          <div
            v-for="line in lines"
            :key="line.id"
            class="rounded-md border px-2.5 py-1.5 text-sm"
            :class="line.direction === 'in' ? 'border-border bg-muted/40' : 'border-primary/20 bg-primary/5'"
          >
            <div class="flex items-baseline gap-2 text-xs text-muted-foreground">
              <span class="truncate font-medium text-foreground">{{ line.author }}</span>
              <span class="shrink-0">{{ stampLabel(line.at) }}</span>
            </div>
            <p v-if="line.subject" class="truncate text-xs font-medium">{{ line.subject }}</p>
            <p class="line-clamp-4 whitespace-pre-line break-words">{{ line.text }}</p>
          </div>
        </div>
        <ClientReplyBox :record-id="recordId" :channel="channel" :source-action-id="sourceActionId" :client-name="clientName" compact @sent="onSent" />
      </div>
    </PopoverContent>
  </Popover>
</template>
