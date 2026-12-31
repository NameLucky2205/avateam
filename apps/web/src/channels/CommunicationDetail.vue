<script setup lang="ts">
import { computed } from 'vue';
import type { CommunicationQueueDetail, CommunicationQueueEntry } from '@avateam/shared';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { AlertCircle, ArrowDownLeft, ArrowUpRight, Loader2, MessageSquare, Phone } from '@/components/icons';
import CallRecordingPlayer from './CallRecordingPlayer.vue';
import CallButton from './CallButton.vue';
import QuickContactForm from '../records/QuickContactForm.vue';
import { callRouteState, communicationChannelLabel, communicationDuration, communicationRecordLabels, communicationResult, exactCommunicationTime, processingLabel } from './communication-view';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{ open: boolean; detail: CommunicationQueueDetail | null; loading: boolean; error: string; busy?: boolean }>();
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
  (e: 'retry'): void;
  (e: 'open-record', id: number): void;
  (e: 'take', entry: CommunicationQueueEntry): void;
  (e: 'handle', entry: CommunicationQueueEntry): void;
  (e: 'reopen', entry: CommunicationQueueEntry): void;
}>();
const entry = computed(() => props.detail?.entry ?? null);
const call = computed(() => entry.value?.call ?? null);
const answerer = computed(() => call.value?.answeredBy?.employeeName || call.value?.answeredBy?.displayName || t('Сотрудник не определён'));
const deliveryLabel = (value: string | null) => value === 'sent' ? t('Отправлено') : value === 'queued' ? t('В очереди отправки') : value === 'failed' ? t('Не отправлено') : value === 'unknown' ? t('Доставка неизвестна') : '';
const protocolElapsed = (value: number) => Number.isFinite(value) && value >= 0 ? t('{v0} с', { v0: value.toLocaleString(intlLocale(), { maximumFractionDigits: 3 }) }) : t('Время неизвестно');
</script>

<template>
  <Sheet :open="open" @update:open="(value) => emit('update:open', value)">
    <SheetContent class="w-full max-w-none gap-0 overflow-hidden p-0 sm:w-[min(760px,95vw)] sm:max-w-none" :description="t('История общения с клиентом, результат обработки и маршрут звонка')">
      <SheetHeader class="border-b px-5 pb-4 pt-5 pr-12">
        <p class="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ t('Подробности коммуникации') }}</p>
        <SheetTitle class="break-words text-lg">{{ entry?.contact?.title || entry?.recordTitle || t('Обращение клиента') }}</SheetTitle>
        <div v-if="entry" class="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{{ communicationChannelLabel(entry.channel) }}</span><span aria-hidden="true">·</span>
          <span>{{ entry.direction === 'in' ? t('Входящее') : t('Исходящее') }}</span><span aria-hidden="true">·</span>
          <time :datetime="entry.occurredAt">{{ exactCommunicationTime(entry.occurredAt) }}</time>
        </div>
      </SheetHeader>

      <div class="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div v-if="loading" role="status" class="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" />{{ t('Загрузка истории…') }}</div>
        <Banner v-else-if="error" tone="danger">
          {{ error }}
          <template #actions>
            <Button type="button" variant="outline" size="sm" @click="emit('retry')">{{ t('Повторить загрузку') }}</Button>
          </template>
        </Banner>
        <template v-else-if="entry">
          <div class="mb-5 flex flex-wrap items-center gap-2">
            <span class="rounded-md border px-2.5 py-1 text-xs font-semibold" :class="communicationResult(entry).tone">{{ communicationResult(entry).label }}</span>
            <Badge variant="secondary">{{ processingLabel(entry.processing.status) }}</Badge>
          </div>
          <dl class="grid grid-cols-1 gap-x-6 gap-y-4 border-b pb-5 text-sm sm:grid-cols-2">
            <div><dt class="text-xs text-muted-foreground">{{ communicationRecordLabels(entry.recordTypeKey).label }}</dt><dd class="mt-1"><Button type="button" variant="link" size="xs" class="h-auto min-h-6 whitespace-normal px-0 py-0.5 text-left text-sm font-medium" @click="emit('open-record', entry.recordId)">№{{ entry.recordId }} · {{ entry.recordTitle }}</Button></dd></div>
            <div v-if="entry.contact && entry.contact.id !== entry.recordId"><dt class="text-xs text-muted-foreground">{{ t('Контакт') }}</dt><dd class="mt-1"><Button type="button" variant="link" size="xs" class="h-auto min-h-6 whitespace-normal px-0 py-0.5 text-left text-sm font-medium" @click="emit('open-record', entry.contact.id)">{{ entry.contact.title }}</Button></dd></div>
            <div><dt class="text-xs text-muted-foreground">{{ t('Ответственный') }}</dt><dd class="mt-1 font-medium">{{ entry.processing.assignees.map((person) => person.name).join(', ') || t('Не назначен') }}</dd></div>
            <div><dt class="text-xs text-muted-foreground">{{ t('Получено в ERP') }}</dt><dd class="mt-1"><time :datetime="entry.receivedAt">{{ exactCommunicationTime(entry.receivedAt) }}</time></dd></div>
            <div v-if="entry.bot"><dt class="text-xs text-muted-foreground">{{ t('Бот') }}</dt><dd class="mt-1 font-medium">{{ entry.bot.title }}<span v-if="entry.bot.username" class="ml-1 text-xs font-normal text-muted-foreground">@{{ entry.bot.username.replace(/^@/, '') }}</span></dd></div>
            <div v-if="entry.via"><dt class="text-xs text-muted-foreground">{{ t('Линия / почтовый ящик') }}</dt><dd class="mt-1 break-all">{{ entry.via }}</dd></div>
            <div v-if="entry.recipient"><dt class="text-xs text-muted-foreground">{{ t('Получатель') }}</dt><dd class="mt-1 break-all font-mono text-xs">{{ entry.recipient }}</dd></div>
            <div v-if="entry.response.answeredBy"><dt class="text-xs text-muted-foreground">{{ t('Кто ответил клиенту') }}</dt><dd class="mt-1 font-medium">{{ entry.response.answeredBy.name }}<time v-if="entry.response.answeredAt" class="mt-1 block text-xs font-normal text-muted-foreground">{{ exactCommunicationTime(entry.response.answeredAt) }}</time></dd></div>
          </dl>

          <!-- Клиент без организации (звонок или сообщение с незнакомого номера): оформить, не уходя из очереди. -->
          <section v-if="entry.contact && !entry.companyTitle && entry.permissions.canHandle" class="border-b py-5" :aria-label="t('Оформить контакт')" data-test="communication-quick-contact">
            <h3 class="text-sm font-semibold">{{ t('Оформить контакт') }}</h3>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('Организация запишется клиенту и перейдёт во все его открытые обращения.') }}</p>
            <QuickContactForm class="mt-3" :contact-id="entry.contact.id" :contact-title="entry.contact.title" @saved="emit('retry')" />
          </section>

          <section v-if="entry.processing.note" class="border-b py-5" :aria-label="t('Зафиксированный результат обработки')">
            <h3 class="text-sm font-semibold">{{ t('Результат обработки') }}</h3>
            <p class="mt-2 whitespace-pre-wrap break-words text-sm">{{ entry.processing.note }}</p>
            <p v-if="entry.processing.handledBy || entry.processing.handledAt" class="mt-2 text-xs text-muted-foreground">{{ entry.processing.handledBy?.name }}<span v-if="entry.processing.handledAt"> · {{ exactCommunicationTime(entry.processing.handledAt) }}</span></p>
          </section>

          <section v-if="call" class="border-b py-5" :aria-label="t('Подробности звонка')">
            <h3 class="flex items-center gap-2 text-sm font-semibold"><Phone class="size-4 text-muted-foreground" />{{ t('Маршрут звонка') }}</h3>
            <div v-if="call.enrichmentStatus === 'unavailable' || call.enrichmentStatus === 'not_configured'" role="status" :aria-label="t('Статус данных АТС')" class="mt-3 flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm">
              <AlertCircle class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div><p class="font-medium">{{ call.enrichmentStatus === 'not_configured' ? t('Получение данных АТС не настроено') : t('Подробные данные АТС недоступны') }}</p><p v-if="call.enrichmentMessage" class="mt-1 text-muted-foreground">{{ call.enrichmentMessage }}</p></div>
            </div>
            <div class="mt-3"><CallRecordingPlayer :action-id="entry.actionId" :state="call.recording" /></div>
            <p v-if="call.outcome === 'answered' && call.answerEvidence !== 'operator'" class="mt-3 flex items-start gap-2 text-sm text-muted-foreground"><AlertCircle class="mt-0.5 size-4 shrink-0" />{{ t('Ответ сотрудника не подтверждён.') }}</p>
            <dl class="mt-4 grid grid-cols-1 gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
              <div><dt class="text-xs text-muted-foreground">{{ t('Куда звонили') }}</dt><dd class="mt-1 break-all font-mono text-xs">{{ call.requestedNumber || entry.recipient || t('Нет данных') }}</dd></div>
              <div><dt class="text-xs text-muted-foreground">{{ t('Длительность звонка') }}</dt><dd class="mt-1">{{ communicationDuration(call.durationSeconds) }}</dd></div>
              <div v-if="call.startedAt"><dt class="text-xs text-muted-foreground">{{ t('Начало по данным АТС') }}</dt><dd class="mt-1"><time :datetime="call.startedAt">{{ exactCommunicationTime(call.startedAt) }}</time></dd></div>
              <div v-if="call.providerCheckedAt"><dt class="text-xs text-muted-foreground">{{ t('Проверка данных АТС') }}</dt><dd class="mt-1"><time :datetime="call.providerCheckedAt">{{ exactCommunicationTime(call.providerCheckedAt) }}</time></dd></div>
              <div><dt class="text-xs text-muted-foreground">{{ t('Ответивший сотрудник') }}</dt><dd class="mt-1 font-medium">{{ answerer }}</dd></div>
              <div><dt class="text-xs text-muted-foreground">{{ t('Добавочный ответившего') }}</dt><dd class="mt-1 font-mono">{{ call.answeredBy?.extension || t('Нет данных') }}</dd></div>
              <div class="sm:col-span-2"><dt class="text-xs text-muted-foreground">{{ t('Выбор в голосовом меню') }}</dt><dd class="mt-1">{{ call.ivrSelectionAvailable && call.ivrSelection ? call.ivrSelection : t('РТК не передал выбор в меню') }}</dd></div>
            </dl>
            <p v-if="!call.historyComplete" class="mt-4 flex items-start gap-2 text-xs text-muted-foreground"><AlertCircle class="mt-0.5 size-3.5 shrink-0" />{{ t('История маршрута неполная. Отсутствующие сведения не определяют результат звонка.') }}</p>
            <ol v-if="call.route.length" class="mt-5 space-y-0 border-l border-border pl-4">
              <li v-for="(step, index) in call.route" :key="`${step.occurredAt}-${index}`" class="relative pb-5 last:pb-0">
                <span class="absolute -left-[21px] top-1 size-2 rounded-full border border-background" :class="step.state === 'connected' ? 'bg-[var(--success)]' : 'bg-muted-foreground'" aria-hidden="true"></span>
                <div class="flex flex-wrap items-baseline justify-between gap-2"><p class="text-sm font-medium">{{ callRouteState(step.state) }}</p><time class="text-xs tabular-nums text-muted-foreground">{{ exactCommunicationTime(step.occurredAt) }}</time></div>
                <p class="mt-1 break-all text-xs text-muted-foreground">
                  {{ step.fromName || step.from || t('Сторона не определена') }}<span v-if="step.fromExtension"> {{ t('· доб.') }} {{ step.fromExtension }}</span>
                  <span class="mx-1" :aria-label="t('направлен к')">→</span>
                  {{ step.targetName || step.target || t('Получатель не определён') }}<span v-if="step.targetExtension"> {{ t('· доб.') }} {{ step.targetExtension }}</span>
                </p>
              </li>
            </ol>
            <p v-else class="mt-4 text-sm text-muted-foreground">{{ t('Подробный маршрут недоступен для этого звонка.') }}</p>
            <details v-if="call.providerLog" class="mt-5 rounded-md border">
              <summary class="cursor-pointer px-3 py-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{{ t('Протокол АТС') }}<span class="ml-2 text-xs font-normal tabular-nums text-muted-foreground">{{ call.providerLog.length }}</span></summary>
              <div class="border-t px-3 py-3">
                <ol v-if="call.providerLog.length" class="divide-y">
                  <li v-for="(event, index) in call.providerLog" :key="index" class="grid grid-cols-[4rem_2.5rem_minmax(0,1fr)] items-start gap-2 py-2 first:pt-0 last:pb-0">
                    <span class="text-xs tabular-nums text-muted-foreground" :title="t('Время от начала звонка')">{{ protocolElapsed(event.elapsedSeconds) }}</span>
                    <code class="break-all rounded bg-muted px-1 text-xs">{{ event.code }}</code>
                    <span class="min-w-0 whitespace-pre-wrap break-words text-sm">{{ event.value || '—' }}</span>
                  </li>
                </ol>
                <p v-else class="text-sm text-muted-foreground">{{ t('В протоколе нет событий.') }}</p>
                <p v-if="call.providerLogTruncated" class="mt-3 text-xs text-muted-foreground">{{ t('Протокол сокращён: показано') }} {{ call.providerLog.length }} {{ t('событий.') }}</p>
              </div>
            </details>
          </section>

          <section class="py-5" :aria-label="t('История общения')">
            <h3 class="flex items-center gap-2 text-sm font-semibold"><MessageSquare class="size-4 text-muted-foreground" />{{ t('История общения') }}</h3>
            <ol v-if="detail?.timeline.length" class="mt-4 divide-y">
              <li v-for="event in detail.timeline" :key="event.actionId" class="py-4 first:pt-0">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <ArrowDownLeft v-if="event.direction === 'in'" class="size-3.5" /><ArrowUpRight v-else-if="event.direction === 'out'" class="size-3.5" />
                  <span class="font-medium text-foreground">{{ event.author?.name || (event.direction === 'in' ? t('Клиент') : t('Система')) }}</span>
                  <span v-if="event.channel">{{ communicationChannelLabel(event.channel) }}</span>
                  <time class="ml-auto tabular-nums">{{ exactCommunicationTime(event.occurredAt) }}</time>
                </div>
                <p v-if="event.bot || event.via" class="mt-1 text-xs text-muted-foreground">{{ event.bot?.title }}<span v-if="event.bot && event.via"> · </span>{{ event.via }}</p>
                <p class="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">{{ event.text || t('Событие без текста') }}</p>
                <p v-if="event.direction === 'out' && event.delivery" class="mt-2 text-xs" :class="event.delivery === 'failed' ? 'text-destructive' : 'text-muted-foreground'">{{ deliveryLabel(event.delivery) }}</p>
              </li>
            </ol>
            <p v-else class="mt-3 text-sm text-muted-foreground">{{ t('Других событий пока нет.') }}</p>
            <p v-if="detail?.hasMoreTimeline" class="mt-3 text-xs text-muted-foreground">{{ t('Показаны последние') }} {{ detail.timeline.length }} {{ t('из') }} {{ detail.timelineTotal }} {{ t('событий. Полная история — в карточке.') }}</p>
          </section>
        </template>
      </div>

      <div v-if="entry" class="flex flex-wrap items-center gap-2 border-t bg-background px-5 py-4">
        <Button type="button" variant="outline" size="sm" @click="emit('open-record', entry.recordId)">{{ communicationRecordLabels(entry.recordTypeKey).openLabel }}</Button>
        <CallButton v-if="entry.channel === 'phone' && entry.recipient" :record-id="entry.recordId" :phone="entry.recipient" />
        <Button v-if="entry.permissions.canReply && entry.channel !== 'phone'" type="button" variant="outline" size="sm" @click="emit('open-record', entry.recordId)">{{ t('Ответить в карточке') }}</Button>
        <Button v-if="entry.permissions.canTake && entry.processing.status === 'needs_reply'" type="button" variant="outline" size="sm" :disabled="busy" @click="emit('take', entry)">{{ t('Взять в работу') }}</Button>
        <Button v-if="entry.permissions.canHandle && entry.processing.status !== 'handled'" type="button" variant="default" size="sm" :disabled="busy" @click="emit('handle', entry)">{{ t('Обработать') }}</Button>
        <Button v-if="entry.permissions.canHandle && entry.processing.status === 'handled'" type="button" variant="outline" size="sm" :disabled="busy" @click="emit('reopen', entry)">{{ t('Вернуть в очередь') }}</Button>
      </div>
    </SheetContent>
  </Sheet>
</template>
