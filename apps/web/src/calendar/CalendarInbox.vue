<script setup lang="ts">
import { api, type CalendarSuggestion } from '../api';
import { computed, nextTick, ref, watch } from 'vue';
import { CalendarPlus, ClipboardPaste, Loader2, Mail, MessageSquare, ListTodo, X, RotateCw, ExternalLink, Video, GlassIcon } from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  items: CalendarSuggestion[];
  loading: boolean;
  error: string;
  truncated: boolean;
  busyId: string | null;
  timeZone: string;
}>();

const selected = ref<CalendarSuggestion | null>(null);
const detailsOpen = ref(false);
const selectedLink = computed(() => selected.value ? meetingLink(selected.value) : null);
const detailsLoading = ref(false);
const detailsError = ref('');
const detailsVerified = ref(false);
let detailsRequest = 0;

function showDetails(item: CalendarSuggestion): void {
  selected.value = item;
  detailsOpen.value = true;
  void loadDetails();
}

async function loadDetails(): Promise<void> {
  if (!selected.value) return;
  const id = selected.value.id;
  const request = ++detailsRequest;
  detailsLoading.value = true;
  detailsError.value = '';
  detailsVerified.value = false;
  try {
    const detail = await api.calendar.suggestion(id);
    if (request !== detailsRequest || !detailsOpen.value) return;
    selected.value = detail;
    detailsVerified.value = true;
  } catch (e) {
    if (request === detailsRequest && detailsOpen.value) detailsError.value = e instanceof Error ? e.message : t('Не удалось загрузить полный текст приглашения. Повторите загрузку.');
  } finally {
    if (request === detailsRequest) detailsLoading.value = false;
  }
}
watch(detailsOpen, (open) => { if (!open) detailsRequest += 1; });

async function acceptSelected(): Promise<void> {
  if (!detailsOpen.value || !selected.value || detailsLoading.value || detailsError.value) return;
  const item = selected.value;
  detailsOpen.value = false;
  await nextTick();
  emit('accept', item);
}

function meetingLink(item: CalendarSuggestion): string | null {
  const value = item.joinUrl || /https?:\/\/\S+/.exec(item.location ?? '')?.[0];
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function dateTime(instant: string | null, allDay: boolean): string {
  if (!instant) return t('Не указано');
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return t('Не указано');
  return date.toLocaleDateString(intlLocale(), { timeZone: props.timeZone, day: 'numeric', month: 'long', year: 'numeric' })
    + (allDay ? t(' · весь день') : ` · ${date.toLocaleTimeString(intlLocale(), { timeZone: props.timeZone, hour: '2-digit', minute: '2-digit' })}`);
}
const emit = defineEmits<{
  (event: 'accept', suggestion: CalendarSuggestion): void;
  (event: 'dismiss', suggestion: CalendarSuggestion): void;
  (event: 'record', id: number): void;
  (event: 'paste'): void;
  (event: 'retry'): void;
}>();

function when(item: CalendarSuggestion): string {
  if (!item.startAt) return t('Укажите дату и время');
  const date = new Date(item.startAt);
  if (Number.isNaN(date.getTime())) return t('Укажите дату и время');
  return date.toLocaleDateString(intlLocale(), { timeZone: props.timeZone, day: 'numeric', month: 'short' })
    + (item.allDay ? t(' · весь день') : ` · ${date.toLocaleTimeString(intlLocale(), { timeZone: props.timeZone, hour: '2-digit', minute: '2-digit' })}`);
}
const sourceIcon = { mail: Mail, record: ListTodo, comment: MessageSquare };
const sourceLabel = { mail: t('Письмо'), record: t('Задача'), comment: t('Комментарий') };
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col" :aria-label="t('Предложения встреч')">
    <div class="flex items-center gap-2 px-4 pb-2 pt-4">
      <GlassIcon name="inbox" :size="19" />
      <h3 class="text-sm font-semibold">{{ t('Предложения') }}</h3>
      <span v-if="items.length" class="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">{{ items.length }}</span>
      <Loader2 v-if="loading" class="ml-auto size-3.5 animate-spin text-muted-foreground" :aria-label="t('Загружаем предложения')" />
    </div>
    <div class="px-3 pb-3">
      <Button type="button" variant="outline" size="sm" class="h-8 w-full gap-1.5 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5" @click="emit('paste')"><ClipboardPaste class="size-3.5" /> {{ t('Добавить по ссылке') }}</Button>
    </div>
    <div class="min-h-0 flex-1 overflow-auto" aria-live="polite">
      <Banner v-if="error" tone="danger" hide-icon class="mx-3 mb-3 p-2.5 text-xs">
        <p>{{ error }}</p>
        <template #actions>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="h-6 gap-1 border-current/30 bg-transparent px-2 text-xs text-current hover:border-current/50 hover:bg-current/10 [&_svg:not(.v5b-glass-icon)]:size-3"
            @click="emit('retry')"
          ><RotateCw class="size-3" /> {{ t('Повторить') }}</Button>
        </template>
      </Banner>
      <div v-if="loading && !items.length" class="space-y-3 px-3 pb-3" :aria-label="t('Загрузка предложений')">
        <div v-for="index in 3" :key="index" class="h-24 animate-pulse rounded-md bg-skeleton"></div>
      </div>
      <div v-else-if="!items.length && !error" class="px-4 py-6 text-center text-xs leading-relaxed text-muted-foreground">
        <GlassIcon name="inbox" :size="40" class="mx-auto mb-2.5" />
        <p>{{ t('Новых предложений нет') }}</p>
        <p class="mt-1 text-[11px]">{{ t('Встречи из писем, задач и комментариев появятся здесь.') }}</p>
      </div>
      <TooltipProvider :delay-duration="200">
      <article v-for="item in items" :key="item.id" class="border-t border-border/70 px-4 py-3" :data-suggestion-id="item.id">
        <div class="mb-1.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <component :is="sourceIcon[item.source]" class="size-3 shrink-0" />
          <span class="min-w-0 flex-1 truncate" :title="item.sourceTitle">{{ sourceLabel[item.source] }} · {{ item.sourceTitle }}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 rounded text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
            :aria-label="t('Скрыть предложение {v0}', { v0: item.title })"
            :disabled="busyId === item.id"
            @click="emit('dismiss', item)"
          ><Loader2 v-if="busyId === item.id" class="size-3 animate-spin" /><X v-else class="size-3" /></Button>
        </div>
        <h4 class="text-xs font-semibold leading-snug">
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="block h-auto w-full justify-start whitespace-normal rounded px-0 py-0 text-left text-xs font-semibold leading-snug hover:bg-transparent hover:text-primary"
                :aria-label="t('Подробнее: {v0}', { v0: item.title })"
                aria-haspopup="dialog"
                :data-suggestion-details="item.id"
                @click="showDetails(item)"
              ><span class="line-clamp-2 break-words">{{ item.title }}</span></Button>
            </TooltipTrigger>
            <TooltipContent side="right" align="start" class="max-w-[min(440px,calc(100vw-2rem))] space-y-2 border border-border bg-popover p-3 text-popover-foreground shadow-popover">
              <p class="whitespace-normal break-words text-sm font-semibold">{{ item.title }}</p>
              <p class="whitespace-normal break-words text-[11px] text-muted-foreground">{{ sourceLabel[item.source] }} · {{ item.sourceTitle }}</p>
              <p class="text-xs">{{ dateTime(item.startAt, item.allDay) }}<span v-if="item.endAt"> — {{ dateTime(item.endAt, item.allDay) }}</span></p>
              <p class="text-[10px] text-muted-foreground">{{ timeZone }}</p>
              <p v-if="item.preview" class="max-h-32 overflow-hidden whitespace-pre-wrap break-words text-xs leading-relaxed">{{ item.preview }}</p>
              <p v-if="item.platformName || item.location" class="whitespace-normal break-words text-[11px] text-muted-foreground">{{ item.platformName || item.location }}</p>
              <p class="text-[10px] text-muted-foreground">{{ t('Нажмите, чтобы прочитать приглашение целиком.') }}</p>
            </TooltipContent>
          </Tooltip>
        </h4>
        <p class="mt-1 text-[11px]" :class="item.startAt ? 'text-muted-foreground' : 'text-status-warning-fg'">{{ when(item) }}</p>
        <p v-if="item.preview" class="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">{{ item.preview }}</p>
        <span v-if="item.platformName" class="mt-1.5 inline-flex items-center gap-1 text-[10px] text-muted-foreground"><Video class="size-3" /> {{ item.platformName }}</span>
        <div class="mt-2 flex items-center gap-2">
          <Button type="button" variant="secondary" size="xs" class="gap-1 px-2 text-[11px] [&_svg:not(.v5b-glass-icon)]:size-3" :disabled="busyId === item.id" @click="emit('accept', item)"><CalendarPlus class="size-3" /> {{ t('Добавить') }}</Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-6 rounded px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
            :aria-label="t('Прочитать приглашение: {v0}', { v0: item.title })"
            @click="showDetails(item)"
          >{{ t('Подробнее') }}</Button>
          <Button
            v-if="item.recordId"
            type="button"
            variant="ghost"
            size="xs"
            class="ml-auto h-6 gap-1 rounded px-1.5 text-[10px] text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
            @click="emit('record', item.recordId)"
          >{{ t('Задача') }} <ExternalLink class="size-3" /></Button>
        </div>
      </article>
      </TooltipProvider>
      <p v-if="truncated" class="border-t border-border px-4 py-3 text-[11px] text-muted-foreground">{{ t('Показана часть предложений. После добавления или скрытия загрузятся следующие.') }}</p>
    </div>
  </section>

  <Dialog v-model:open="detailsOpen">
    <DialogContent v-if="selected" class="sm:max-w-2xl" :description="t('Подробности предложения встречи')">
      <div class="grid min-w-0 gap-4" data-suggestion-reader>
      <DialogHeader>
        <DialogTitle class="pr-6 text-base leading-snug break-words">{{ selected.title }}</DialogTitle>
        <DialogDescription class="break-words">{{ sourceLabel[selected.source] }} · {{ selected.sourceTitle }}</DialogDescription>
      </DialogHeader>
      <dl class="grid gap-2 rounded-lg bg-muted/30 p-3 text-xs">
        <div class="grid gap-1 sm:grid-cols-[110px_1fr]"><dt class="text-muted-foreground">{{ t('Начало') }}</dt><dd>{{ dateTime(selected.startAt, selected.allDay) }}</dd></div>
        <div v-if="selected.endAt" class="grid gap-1 sm:grid-cols-[110px_1fr]"><dt class="text-muted-foreground">{{ t('Окончание') }}</dt><dd>{{ dateTime(selected.endAt, selected.allDay) }}</dd></div>
        <div class="grid gap-1 sm:grid-cols-[110px_1fr]"><dt class="text-muted-foreground">{{ t('Часовой пояс') }}</dt><dd>{{ timeZone }}</dd></div>
        <div v-if="selected.sourceTimeZone" class="grid gap-1 sm:grid-cols-[110px_1fr]"><dt class="text-muted-foreground">{{ t('В приглашении') }}</dt><dd>{{ selected.sourceTimeZone }}</dd></div>
        <div v-if="selected.platformName" class="grid gap-1 sm:grid-cols-[110px_1fr]"><dt class="text-muted-foreground">{{ t('Конференция') }}</dt><dd>{{ selected.platformName }}</dd></div>
        <div v-if="selected.location" class="grid gap-1 sm:grid-cols-[110px_1fr]"><dt class="text-muted-foreground">{{ t('Место') }}</dt><dd class="break-words">{{ selected.location }}</dd></div>
      </dl>
      <a v-if="selectedLink" :href="selectedLink" target="_blank" rel="noopener noreferrer" class="flex min-w-0 items-start gap-2 break-all rounded-md text-xs text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ExternalLink class="mt-0.5 size-3.5 shrink-0" /> {{ selectedLink }}</a>
      <p v-if="detailsLoading" class="flex items-center gap-2 text-xs text-muted-foreground" role="status"><Loader2 class="size-3.5 animate-spin" /> {{ t('Загружаем текст приглашения…') }}</p>
      <Banner v-if="detailsError" tone="danger" class="px-3 py-2 text-xs">
        {{ detailsError }}
        <template #actions>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="h-6 border-current/30 bg-transparent px-2 text-current hover:border-current/50 hover:bg-current/10"
            @click="loadDetails"
          >{{ t('Повторить') }}</Button>
        </template>
      </Banner>
      <div class="max-h-[min(360px,40dvh)] overflow-auto rounded-md border border-border p-3 text-sm leading-relaxed whitespace-pre-wrap break-words" tabindex="0" :aria-label="detailsVerified ? t('Полный текст приглашения') : t('Предварительный текст приглашения')" data-suggestion-body>{{ selected.details || selected.preview || t('В источнике нет дополнительного текста.') }}</div>
      <p v-if="selected.detailsTruncated" class="text-xs text-muted-foreground">{{ t('Приглашение длинное — показана часть текста.') }}</p>
      <DialogFooter class="gap-2 sm:justify-between">
        <Button v-if="selected.recordId" type="button" variant="outline" size="sm" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="detailsOpen = false; emit('record', selected.recordId)">{{ t('Открыть задачу') }} <ExternalLink class="size-3.5" /></Button>
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" @click="detailsOpen = false">{{ t('Закрыть') }}</Button>
          <Button type="button" variant="default" size="sm" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="busyId === selected.id || detailsLoading || !!detailsError" @click="acceptSelected"><CalendarPlus class="size-3.5" /> {{ t('Добавить в календарь') }}</Button>
        </div>
      </DialogFooter>
      </div>
    </DialogContent>
  </Dialog>
</template>
