<script setup lang="ts">
// Блок «Встреча» над письмом: то, что почтовый клиент вроде Outlook показывает
// для приглашений. Собирает из текста письма ссылку на конференцию и реквизиты
// входа (номер, ПИН, пароль, телефон) и даёт добавить встречу в календарь
// с напоминанием — чтобы к началу не искать данные заново в почте.
import { computed, ref, watch } from 'vue';
import { api, type MailMeeting } from '../api';
import { calendarTimeZone, loadCalendarTimeZone } from '../calendar/calendar-timezone';
import { combineMeetingDate, localDateParts } from '../calendar/calendar-layout';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import {
  Video, CalendarPlus, Copy, Check, ExternalLink, Clock,
} from '@/components/icons';

const props = defineProps<{ messageId: number }>();

const meeting = ref<MailMeeting | null>(null);
const loading = ref(false);
const adding = ref(false);
const added = ref(false);
const copied = ref<string | null>(null);

// Во сколько напомнить до начала. 0 — без напоминания.
const REMINDERS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: 'без напоминания' },
  { value: 10, label: 'за 10 минут' },
  { value: 30, label: 'за 30 минут' },
  { value: 60, label: 'за час' },
  { value: 1440, label: 'за сутки' },
];
const remindMin = ref(30);
const duration = ref(60);

function onDurationChange(v: unknown): void {
  if (typeof v === 'string') duration.value = Number(v);
}
function onRemindChange(v: unknown): void {
  if (typeof v === 'string') remindMin.value = Number(v);
}

// Время можно задать вручную: в письме его может не быть вовсе.
const manualStart = ref('');
let loadVersion = 0;

async function load(id: number): Promise<void> {
  const version = ++loadVersion;
  loading.value = true;
  added.value = false;
  try {
    const info = await api.mail.meeting(id);
    if (info) await loadCalendarTimeZone();
    if (version !== loadVersion) return;
    meeting.value = info;
    manualStart.value = info?.startAt ? toLocalInput(info.startAt) : '';
  } catch {
    if (version === loadVersion) meeting.value = null;
  } finally {
    if (version === loadVersion) loading.value = false;
  }
}
watch(() => props.messageId, (id) => { void load(id); }, { immediate: true });

/** ISO → значение для input[type=datetime-local] в местном времени. */
function toLocalInput(iso: string): string {
  const parts = localDateParts(iso, calendarTimeZone.value);
  return parts.date && parts.time ? `${parts.date}T${parts.time}` : '';
}

const startLabel = computed<string>(() => {
  const iso = meeting.value?.startAt;
  if (!iso) return '';
  // С годом: «16 октября, 14:00» у письма прошлого года читалось как
  // предстоящая встреча (аудит почты 16.10.2026, M9).
  return new Date(iso).toLocaleString('ru-RU', {
    timeZone: calendarTimeZone.value,
    day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
});

/** Реквизиты входа для показа: только заполненные. */
const details = computed(() => {
  const m = meeting.value;
  if (!m) return [];
  return [
    { key: 'conf', label: 'Номер конференции', value: m.conferenceId },
    { key: 'pin', label: 'ПИН-код', value: m.pin },
    { key: 'pwd', label: 'Пароль', value: m.password },
    { key: 'tel', label: 'Телефон', value: m.phone },
  ].filter((d): d is { key: string; label: string; value: string } => Boolean(d.value));
});

async function copy(key: string, value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    copied.value = key;
    setTimeout(() => { if (copied.value === key) copied.value = null; }, 1500);
  } catch {
    toast.error('Не удалось скопировать');
  }
}

async function addToCalendar(): Promise<void> {
  if (adding.value || added.value) return;
  const [date, time] = manualStart.value.split('T');
  const start = combineMeetingDate(date ?? '', time ?? '', false, calendarTimeZone.value);
  const startAt = start?.toISOString() ?? null;
  if (!startAt) {
    toast.error('Укажите время встречи — в письме его нет');
    return;
  }
  adding.value = true;
  try {
    await api.mail.addMeeting(props.messageId, {
      title: meeting.value?.title ?? undefined,
      startAt,
      durationMinutes: duration.value,
    });
    added.value = true;
    const when = remindMin.value > 0
      ? REMINDERS.find((r) => r.value === remindMin.value)?.label ?? ''
      : '';
    toast.success(when ? `Встреча в календаре, напомним ${when}` : 'Встреча добавлена в календарь');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось добавить встречу');
  } finally {
    adding.value = false;
  }
}
</script>

<template>
  <section
    v-if="meeting && !loading"
    class="mb-3 rounded-xl border border-primary/25 bg-primary/[0.04] p-3"
    aria-label="Встреча из письма"
  >
    <div class="flex flex-wrap items-center gap-2">
      <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
        <Video class="size-4" />
      </span>
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-foreground">
          {{ meeting.platformName ?? 'Видеовстреча' }}
        </p>
        <p v-if="startLabel" class="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock class="size-3" /> {{ startLabel }} · {{ calendarTimeZone }}
        </p>
        <p v-else class="text-xs text-muted-foreground">Времени в письме нет — укажите вручную</p>
      </div>

      <a
        v-if="meeting.joinUrl"
        :href="meeting.joinUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
      >
        <ExternalLink class="size-3.5" /> Подключиться
      </a>
    </div>

    <!-- реквизиты входа: копируются в один клик, чтобы не выискивать их в тексте -->
    <ul v-if="details.length" class="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5">
      <li v-for="d in details" :key="d.key" class="flex items-center gap-1.5 text-xs">
        <span class="text-muted-foreground">{{ d.label }}:</span>
        <span class="font-medium tabular-nums text-foreground">{{ d.value }}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="size-6 rounded text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
          :title="`Скопировать: ${d.label}`"
          :aria-label="`Скопировать: ${d.label}`"
          @click="copy(d.key, d.value)"
        >
          <component :is="copied === d.key ? Check : Copy" class="size-3" />
        </Button>
      </li>
    </ul>

    <div class="mt-3 flex flex-wrap items-center gap-2 border-t border-primary/15 pt-2.5">
      <input
        v-model="manualStart"
        type="datetime-local"
        class="h-8 rounded-md border border-input bg-background px-2 text-xs"
        aria-label="Время встречи"
      />
      <Select :model-value="String(duration)" @update:model-value="onDurationChange">
        <SelectTrigger class="h-8 w-auto min-w-24 text-xs" aria-label="Длительность">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="30">30 мин</SelectItem>
          <SelectItem value="60">1 час</SelectItem>
          <SelectItem value="90">1,5 часа</SelectItem>
          <SelectItem value="120">2 часа</SelectItem>
        </SelectContent>
      </Select>
      <Select :model-value="String(remindMin)" @update:model-value="onRemindChange">
        <SelectTrigger class="h-8 w-auto min-w-32 text-xs" aria-label="Напоминание">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="r in REMINDERS" :key="r.value" :value="String(r.value)">{{ r.label }}</SelectItem>
        </SelectContent>
      </Select>

      <Button size="sm" class="h-8 text-xs" :disabled="adding || added" @click="addToCalendar">
        <component :is="added ? Check : CalendarPlus" class="size-3.5" />
        {{ added ? 'В календаре' : 'Добавить в календарь' }}
      </Button>
    </div>
  </section>
</template>
