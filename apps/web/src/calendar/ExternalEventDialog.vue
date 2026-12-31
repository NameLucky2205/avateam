<script setup lang="ts">
// Карточка события внешнего календаря — только для чтения.
//
// Клик по такому событию раньше не давал ничего: время, место и ссылка на
// созвон были видны лишь в режиме «Список» обрезанным текстом. Править чужой
// календарь мы не умеем, поэтому окно показывает то, что пришло, и объясняет,
// откуда событие взялось.
import { computed } from 'vue';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { CalendarDays, MapPin, Link2, ExternalLink } from '@/components/icons';
import type { CalendarEvent } from '../api';
import { calendarEventDayKey } from './calendar-layout';
import { calendarTimeZone } from './calendar-timezone';
import { intlLocale, t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  event: CalendarEvent | null;
  /** Название внешнего календаря, из которого пришло событие. */
  calendarName?: string | null;
}>();
const emit = defineEmits<{ (e: 'update:open', v: boolean): void }>();

const openProxy = computed({
  get: () => props.open,
  set: (v: boolean) => emit('update:open', v),
});

const DATE_FMT: Intl.DateTimeFormatOptions = {
  day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
};

function when(): string {
  const ev = props.event;
  if (!ev) return '';
  const start = new Date(ev.startAt);
  const timeZone = calendarTimeZone.value;
  const loc = intlLocale();
  if (ev.allDay) return t('{v0}, весь день', { v0: start.toLocaleDateString(loc, { timeZone, day: 'numeric', month: 'long' }) });
  const from = start.toLocaleString(loc, { ...DATE_FMT, timeZone });
  if (!ev.endAt) return from;
  const end = new Date(ev.endAt);
  const sameDay = calendarEventDayKey(ev.startAt, timeZone) === calendarEventDayKey(ev.endAt, timeZone);
  return sameDay
    ? `${from} — ${end.toLocaleTimeString(loc, { timeZone, hour: '2-digit', minute: '2-digit' })}`
    : `${from} — ${end.toLocaleString(loc, { ...DATE_FMT, timeZone })}`;
}

/** Ссылка на созвон, если она в «месте»: там обычно и лежит адрес встречи. */
const meetingLink = computed<string | null>(() => {
  const loc = props.event?.location ?? '';
  const match = /https?:\/\/\S+/.exec(loc);
  return match ? match[0] : null;
});
</script>

<template>
  <Dialog v-model:open="openProxy">
    <DialogContent v-if="event" class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle class="flex items-start gap-2">
          <span
            class="mt-0.5 size-3 shrink-0 rounded-full"
            :style="{ background: event.color ?? '#8aa0b4' }"
          ></span>
          <span class="min-w-0 break-words">{{ event.title }}</span>
        </DialogTitle>
        <DialogDescription> {{ t('Событие внешнего календаря') }}{{ calendarName ? ` «${calendarName}»` : '' }} {{ t('— здесь только для чтения. Правки делаются в самом календаре.') }} </DialogDescription>
      </DialogHeader>

      <div class="flex flex-col gap-3 text-sm">
        <div class="flex items-start gap-2">
          <CalendarDays class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>{{ when() }}<span class="mt-1 block text-xs text-muted-foreground">{{ calendarTimeZone }}</span></span>
        </div>
        <div v-if="event.location" class="flex items-start gap-2">
          <MapPin class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span class="min-w-0 break-words">{{ event.location }}</span>
        </div>
        <a
          v-if="meetingLink"
          :href="meetingLink"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-2 text-primary underline-offset-2 hover:underline"
        >
          <Link2 class="size-4 shrink-0" />
          <span class="min-w-0 truncate">{{ t('Открыть встречу') }}</span>
          <ExternalLink class="size-3.5 shrink-0 opacity-70" />
        </a>
      </div>

      <DialogFooter>
        <Button variant="outline" @click="openProxy = false">{{ t('Закрыть') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
