<script setup lang="ts">
/**
 * Лента общения в карточке контрагента (GitLab #293).
 *
 * Было: письма только из своих ящиков, одним списком без дат-разделителей.
 * Стало: письма, сообщения и звонки всей команды по контактам контрагента —
 * с фильтром по каналу и сотруднику и разбивкой по дням. Письмо из своего ящика
 * открывается в «Почте»; письмо коллеги разворачивается здесь же — только
 * чтение, отметка «прочитано» у владельца ящика не меняется.
 */
import { computed, ref, watch } from 'vue';
import { ArrowDownLeft, ArrowUpRight, Paperclip } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Toolbar } from '@/components/ui/toolbar';
import { api, type ContactHistory, type ContactHistoryAction, type ContactMailFile, type ContactMailMessage } from '../api';
import CallRecordingPlayer from '../channels/CallRecordingPlayer.vue';
import { shortCommunicationTime } from '../channels/communication-view';
import { channelMeta } from './record-detail';
import { solidBadgeColors } from './status-contrast';
import FeedLink from './FeedLink.vue';
import ClientSummaryPanel from './ClientSummaryPanel.vue';
import {
  feedChannels, feedEmployees, fileSizeLabel, filterFeed, groupFeedByDay, isLinkable, mailParticipants, type FeedChannel,
} from './contact-feed';
import { t } from '@/i18n';

/*
 * recordFeed — лента договора или сделки (GitLab #292): те же строки, но только
 * привязанное к этой записи общение; фильтр «Все события» там не нужен.
 */
const props = defineProps<{ contactId: number; history: ContactHistory | null; recordFeed?: boolean }>();
const emit = defineEmits<{ 'open-mail': [payload: { messageId: number; reply: boolean }]; 'open-record': [id: number] }>();

const RECORD_TYPE_LABELS: Readonly<Record<string, string>> = {
  deal: t('Сделка'),
  contract: t('Договор'),
  ticket: t('Обращение'),
  task: t('Задача'),
  project: t('Проект'),
  contact: t('Контакт'),
  counterparty: t('Контрагент'),
  company: t('Компания'),
  lead: t('Лид'),
};
function recordTypeLabel(key: string): string {
  const label = RECORD_TYPE_LABELS[key];
  return label ? t(label) : key;
}

const channel = ref<FeedChannel>('talk');
const userId = ref<number | null>(null);
const items = computed(() => props.history?.items ?? []);
const channels = computed(() => feedChannels(items.value));
const employees = computed(() => feedEmployees(items.value));
const groups = computed(() => groupFeedByDay(filterFeed(items.value, { channel: channel.value, userId: userId.value })));
const talkCount = computed(() => channels.value.reduce((sum, c) => sum + c.count, 0));
const channelOptions = computed<SegmentedOption<FeedChannel>[]>(() => [
  { value: 'talk', label: t('Всё общение'), badge: talkCount.value, testId: 'feed-channel-talk' },
  ...channels.value.map((c) => ({
    value: c.key as FeedChannel,
    label: c.label,
    badge: c.count,
    testId: `feed-channel-${c.key}`,
  })),
  ...(props.recordFeed ? [] : [{ value: 'all' as FeedChannel, label: t('Все события'), testId: 'feed-channel-all' }]),
]);

/** Развёрнутое письмо коллеги: null — свёрнуто. */
const openedId = ref<number | null>(null);
const openedContact = ref<number | null>(null);
const opened = ref<ContactMailMessage | null>(null);
const openError = ref<string | null>(null);
const opening = ref(false);

// Другая карточка — другой набор писем: развёрнутое чужое письмо не переносим.
watch(() => props.contactId, () => {
  channel.value = 'talk'; userId.value = null;
  openedId.value = null; opened.value = null; openError.value = null;
});
// Выбранный сотрудник или канал исчез из ленты после обновления — снимаем фильтр.
watch([channels, employees], () => {
  if (channel.value !== 'talk' && channel.value !== 'all' && !channels.value.some(c => c.key === channel.value)) channel.value = 'talk';
  if (userId.value != null && !employees.value.some(e => e.key === userId.value)) userId.value = null;
});

async function toggleMail(item: ContactHistoryAction): Promise<void> {
  if (item.messageId == null) return;
  if (item.mine !== false) { emit('open-mail', { messageId: item.messageId, reply: false }); return; }
  if (openedId.value === item.messageId) { openedId.value = null; opened.value = null; opening.value = false; return; }
  // Письмо открываем через карточку его контакта: в ленте договора это не сама запись.
  const messageId = item.messageId; const contactId = item.recordId; const feed = props.contactId;
  openedId.value = messageId; openedContact.value = contactId; opened.value = null; openError.value = null; opening.value = true;
  try {
    const message = await api.contactMail(contactId, messageId);
    // Пока шёл запрос, открыли другое письмо или другую карточку — ответ уже не нужен.
    if (openedId.value === messageId && props.contactId === feed) opened.value = message;
  } catch (e) {
    if (openedId.value === messageId) openError.value = e instanceof Error ? e.message : t('Не удалось открыть письмо');
  } finally {
    if (openedId.value === messageId) opening.value = false;
  }
}

async function download(file: ContactMailFile): Promise<void> {
  const messageId = openedId.value;
  if (messageId == null) return;
  try {
    const blob = await api.contactMailFile(openedContact.value ?? props.contactId, messageId, file.id);
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = file.filename; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    openError.value = e instanceof Error ? e.message : t('Не удалось скачать вложение');
  }
}
</script>

<template>
  <div data-test="contact-feed">
    <!-- Сводка перед звонком — только в карточке клиента, не в ленте договора (GitLab #294) -->
    <ClientSummaryPanel v-if="!recordFeed" :contact-id="contactId" @open-record="emit('open-record', $event)" @open-mail="emit('open-mail', $event)" />
    <Toolbar variant="plain" :aria-label="t('Фильтры ленты общения')" class="mb-2">
      <SegmentedControl
        v-model="channel"
        :options="channelOptions"
        mode="radio"
        size="sm"
        :aria-label="t('Фильтр ленты по каналу')"
      />
      <Select
        v-if="employees.length > 1"
        :model-value="userId == null ? '__all__' : String(userId)"
        @update:model-value="userId = $event === '__all__' ? null : Number($event)"
      >
        <SelectTrigger
          class="ml-auto h-8 w-auto min-w-36 text-xs"
          :aria-label="t('Фильтр ленты по сотруднику')"
          data-test="feed-employee"
        >
          <SelectValue :placeholder="t('Все сотрудники')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__all__">{{ t('Все сотрудники') }}</SelectItem>
          <SelectItem v-for="e in employees" :key="e.key" :value="String(e.key)">{{ e.label }} · {{ e.count }}</SelectItem>
        </SelectContent>
      </Select>
    </Toolbar>
    <p v-if="recordFeed" class="mb-3 text-xs text-muted-foreground"> {{ t('Письма, сообщения и звонки, привязанные к этой записи. Единственный действующий договор или открытая сделка клиента получают общение сами; если их несколько, событие ждёт выбора в карточке контрагента с пометкой «уточнить».') }} </p>
    <p v-else class="mb-3 text-xs text-muted-foreground"> {{ t('Письма, сообщения и звонки всей команды по этому контрагенту и его контактам. Письма — из ваших ящиков и рабочих ящиков коллег; личные ящики коллег сюда не попадают.') }} </p>

    <div v-if="groups.length" class="flex flex-col gap-4">
      <section v-for="group in groups" :key="group.key" :aria-label="group.label">
        <h4 class="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground" data-test="feed-day">{{ group.label }}</h4>
        <div class="flex flex-col gap-3">
          <div v-for="(it, i) in group.items" :key="`${it.kind}-${it.id}-${i}`" class="flex gap-3 text-sm" data-test="feed-item">
            <span class="w-12 shrink-0 text-xs tabular-nums text-muted-foreground">{{ shortCommunicationTime(it.createdAt) }}</span>
            <div class="min-w-0 flex-1">
              <template v-if="it.kind === 'record'">
                <div class="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" class="font-normal">{{ recordTypeLabel(it.objectTypeKey) }}</Badge>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto min-h-6 justify-start whitespace-normal p-0 text-left text-sm font-medium text-foreground hover:text-primary"
                    @click="emit('open-record', it.id)"
                  >{{ it.title || t('(без названия)') }}</Button>
                  <span v-if="it.statusName" class="text-xs text-muted-foreground">· {{ it.statusName }}</span>
                </div>
              </template>
              <template v-else>
                <div class="flex flex-wrap items-center gap-2">
                  <Badge v-if="it.channel" class="gap-1 border-transparent text-xs" :style="solidBadgeColors(channelMeta(it.channel).color)">
                    <ArrowDownLeft v-if="it.direction === 'in'" class="size-3" />
                    <ArrowUpRight v-else-if="it.direction === 'out'" class="size-3" />
                    {{ channelMeta(it.channel).label }}
                  </Badge>
                  <span class="text-xs text-muted-foreground">{{ it.recordTitle }}</span>
                  <span v-if="it.userName" class="text-xs text-muted-foreground" data-test="feed-employee-name">· {{ it.userName }}</span>
                  <span v-if="it.mine === false" class="rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground" :title="t('Письмо из рабочего ящика {v0}', { v0: it.mailbox ?? '' })">{{ t('ящик коллеги') }}</span>
                  <span v-if="it.attachments" class="inline-flex items-center gap-0.5 text-xs text-muted-foreground" :title="t('Вложений: {v0}', { v0: it.attachments })">
                    <Paperclip class="size-3" />{{ it.attachments }}
                  </span>
                  <CallRecordingPlayer v-if="it.type === 'call' && it.recording" :action-id="it.id" :state="it.recording" />
                  <FeedLink v-if="isLinkable(it)" :item="it" :card-id="recordFeed ? it.recordId : contactId" @open-record="emit('open-record', $event)" />
                </div>
                <Button
                  v-if="it.messageId"
                  type="button"
                  variant="link"
                  size="xs"
                  class="mt-1 block h-auto justify-start whitespace-normal p-0 text-left text-sm font-medium"
                  :aria-expanded="it.mine === false ? openedId === it.messageId : undefined"
                  :aria-controls="it.mine === false ? `feed-mail-body-${it.messageId}` : undefined"
                  :data-test="`feed-mail-${it.messageId}`"
                  @click="toggleMail(it)"
                >{{ it.subject || t('Без темы') }}</Button>

                <div v-if="it.messageId && openedId === it.messageId" :id="`feed-mail-body-${it.messageId}`" class="mt-2 rounded-lg border bg-muted/30 p-3" data-test="feed-mail-opened">
                  <p v-if="opening" class="text-xs text-muted-foreground">{{ t('Открываем письмо…') }}</p>
                  <p v-if="openError" class="text-xs text-destructive" role="alert">{{ openError }}</p>
                  <template v-if="opened">
                    <dl class="mb-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <dt>{{ t('От') }}</dt><dd class="break-words text-foreground">{{ mailParticipants(opened).from }}</dd>
                      <dt>{{ t('Кому') }}</dt><dd class="break-words text-foreground">{{ mailParticipants(opened).to || '—' }}</dd>
                      <template v-if="mailParticipants(opened).cc"><dt>{{ t('Копия') }}</dt><dd class="break-words text-foreground">{{ mailParticipants(opened).cc }}</dd></template>
                      <dt>{{ t('Ящик') }}</dt><dd class="break-words text-foreground">{{ opened.mailbox }} · {{ opened.userName }}</dd>
                    </dl>
                    <p class="whitespace-pre-wrap break-words">{{ opened.text || t('Текста в письме нет.') }}</p>
                    <ul v-if="opened.files.length" class="mt-2 flex flex-wrap gap-2">
                      <li v-for="file in opened.files" :key="file.id">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          class="h-auto gap-1 rounded-md bg-background px-2 py-1 text-xs font-normal shadow-none [&_svg:not(.v5b-glass-icon)]:size-3"
                          :aria-label="t('Скачать вложение {v0}', { v0: file.filename })"
                          :data-test="`feed-file-${file.id}`"
                          @click="download(file)"
                        ><Paperclip class="size-3" />{{ file.filename }} <span class="text-muted-foreground">{{ fileSizeLabel(file.sizeBytes) }}</span></Button>
                      </li>
                    </ul>
                    <p class="mt-2 text-xs text-muted-foreground">{{ t('Только чтение: у владельца ящика письмо не помечается прочитанным.') }}</p>
                  </template>
                </div>
                <p v-else-if="it.text" class="mt-0.5 line-clamp-6 whitespace-pre-wrap break-words">{{ it.text }}</p>
              </template>
            </div>
          </div>
        </div>
      </section>
    </div>
    <div v-else class="py-8 text-center text-sm text-muted-foreground" data-test="feed-empty">
      {{ items.length ? t('По выбранным фильтрам ничего нет') : recordFeed ? t('К этой записи общение пока не привязано') : t('История пуста') }}
    </div>
  </div>
</template>
