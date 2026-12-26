<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  addWorkingMinutes, slaMinutes, zonedParts, zonedTimeToInstant,
  type SlaSettings, type TicketSlaStatus,
} from '@avateam/shared';
import { intlLocale, t } from '@/i18n';

const props = defineProps<{
  settings: SlaSettings | null;
  statuses: TicketSlaStatus[];
  levels: readonly string[];
}>();

const level = ref(t('Базовый'));
const selectedKey = ref('');
const selectedTime = ref<string | null>(null);
const clientZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
const zone = computed(() => props.settings?.schedule?.timeZone ?? clientZone);
const status = computed(() => props.statuses.find(s => s.key === selectedKey.value) ?? props.statuses[0]);
const incoming = computed(() => status.value === props.statuses[0]);

function localTime(date: Date, tz: string): string {
  const { year, month, day, hour, minute, second } = zonedParts(date, tz);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${year}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}:${two(second)}`;
}

const start = computed({
  get: () => selectedTime.value ?? localTime(new Date(), zone.value),
  set: (value: string) => { selectedTime.value = value; },
});

// datetime-local не содержит пояса. Сверяем после перевода, чтобы не сдвигать
// незаметно дату или пропущенный при переходе на летнее время час.
function instantAt(value: string, tz: string): Date | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!parts) return null;
  const [, year, month, day, hour, minute, second] = parts;
  const instant = zonedTimeToInstant(tz, Number(year), Number(month), Number(day),
    Number(hour), Number(minute), Number(second ?? 0));
  return localTime(instant, tz) === (second ? value : `${value}:00`) ? instant : null;
}

const result = computed(() => {
  const current = status.value;
  const settings = props.settings;
  if (!current || !settings) return null;
  const instant = instantAt(start.value, zone.value);
  if (!instant) return { error: t('Укажите существующую дату и время в выбранном часовом поясе.') };
  const minutes = slaMinutes(settings, level.value, current.key, current.minutes);
  if (minutes == null) return { text: t('У статуса «{v0}» нет срока. Лимит уровня не применяется.', { v0: current.name }) };
  try {
    const end = addWorkingMinutes(instant.toISOString(), minutes, settings.schedule);
    const format = new Intl.DateTimeFormat(intlLocale(), {
      timeZone: zone.value, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'shortOffset',
    });
    const label = incoming.value ? t('Срок реакции') : t('Срок в статусе');
    return { text: t('{v0} — {v1}. Лимит {v2} мин.', { v0: label, v1: format.format(new Date(end)), v2: minutes }) };
  } catch {
    return { error: t('Не удалось рассчитать срок. Проверьте дату, график и лимит.') };
  }
});
</script>

<template>
  <div class="space-y-2 rounded-md border bg-muted/30 p-3 text-xs">
    <h4 class="text-sm font-medium">{{ t('Проверить срок до сохранения') }}</h4>
    <template v-if="status">
      <p class="text-muted-foreground">
        {{ incoming ? t('Пример для письма или сообщения, которое создаёт новое обращение.') : t('Отсчёт начинается при переходе в выбранный статус.') }}
        <template v-if="settings?.schedule?.overnight"> {{ t('Ночная смена с') }} {{ settings.schedule.from }} {{ t('до') }} {{ settings.schedule.to }} {{ t('следующего дня,') }} {{ zone }}.
        </template>
        <template v-else>{{ settings?.schedule ? t('Только рабочие часы') : t('Круглосуточно (24/7)') }}, {{ zone }}.</template>
      </p>
      <div class="flex flex-wrap gap-2">
        <label class="grid min-w-0 gap-1">
          {{ incoming ? t('Время поступления') : t('Время смены статуса') }}
          <input v-model="start" type="datetime-local" step="1"
            :aria-invalid="!!result?.error" class="h-8 min-w-0 rounded-md border border-input bg-background px-2" />
        </label>
        <label class="grid min-w-0 gap-1">{{ t('Уровень клиента') }} <select v-model="level" class="h-8 min-w-0 rounded-md border border-input bg-background px-2">
            <option v-for="name in levels" :key="name" :value="name">{{ name }}</option>
          </select>
        </label>
        <label class="grid min-w-0 gap-1">{{ t('Статус обращения') }} <select :value="status.key" class="h-8 min-w-0 rounded-md border border-input bg-background px-2"
            @change="selectedKey = ($event.target as HTMLSelectElement).value">
            <option v-for="(s, i) in statuses" :key="s.key" :value="s.key">{{ s.name }}{{ i === 0 ? t(' (входящее)') : '' }}</option>
          </select>
        </label>
      </div>
      <p role="status" :class="result?.error ? 'text-destructive' : 'font-medium tabular-nums'">{{ result?.error ?? result?.text }}</p>
    </template>
    <p v-else class="text-muted-foreground">{{ t('Для расчёта нужны статусы обращений. Список статусов недоступен.') }}</p>
  </div>
</template>
