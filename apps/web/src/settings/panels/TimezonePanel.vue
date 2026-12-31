<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, type CalendarTimePreferences } from '../../api';
import { currentUser } from '../../auth';
import { setCalendarTimeZone } from '../../calendar/calendar-timezone';
import { organizationZoneLabel, unsetPersonalZone } from '../../calendar/effective-timezone';
import { browserTimeZone } from '../../browser-timezone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { AlertCircle, Clock, Loader2 } from '@/components/icons';
import { filterTimezones, timezoneLabel } from './timezone-options';
import { t, intlLocale } from '@/i18n';

const ORG_DEFAULT_ZONE = '__org__';
const preferences = ref<CalendarTimePreferences | null>(null);
const chosen = ref('');
const selectZoneValue = computed(() => (chosen.value === '' ? ORG_DEFAULT_ZONE : chosen.value));
function onSelectZone(value: unknown): void {
  const next = String(value ?? ORG_DEFAULT_ZONE);
  chosen.value = next === ORG_DEFAULT_ZONE ? '' : next;
}
const busy = ref(false);
const error = ref('');
const zoneQuery = ref('');
const zones = computed(() => {
  const supported = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const values = supported.supportedValuesOf?.('timeZone') ?? [
    'Europe/Moscow', 'Europe/Kaliningrad', 'Asia/Yekaterinburg', 'Asia/Novosibirsk',
    'Asia/Irkutsk', 'Asia/Yakutsk', 'Asia/Vladivostok', 'Asia/Kamchatka',
  ];
  return [...new Set(['UTC', chosen.value, ...values].filter(Boolean))];
});
const matchedZones = computed(() => filterTimezones(zones.value, zoneQuery.value));
// Выбранное значение остаётся в select даже при поиске другого города.
const visibleZones = computed(() => chosen.value && !matchedZones.value.includes(chosen.value)
  ? [chosen.value, ...matchedZones.value] : matchedZones.value);
/*
 * Без личного пояса — пояс организации, а если она на умолчании UTC — пояс
 * браузера: так считает и календарь (effectiveTimeZone). Подпись говорила
 * «Как в организации — Etc/UTC», а календарь шёл по Якутску (GitLab #110).
 */
const effectiveZone = computed(() => chosen.value
  || (preferences.value ? unsetPersonalZone(preferences.value, browserTimeZone()) : 'UTC'));
const organizationOption = computed(() =>
  preferences.value ? organizationZoneLabel(preferences.value.organizationTimeZone, browserTimeZone()) : '');
const preview = computed(() => new Date().toLocaleString(intlLocale(), {
  timeZone: effectiveZone.value, dateStyle: 'long', timeStyle: 'short',
}));
const dirty = computed(() => preferences.value && chosen.value !== (preferences.value.personalTimeZone ?? ''));

async function load(): Promise<void> {
  const userId = currentUser.value?.id;
  busy.value = true;
  error.value = '';
  try {
    const loaded = await api.calendar.preferences();
    if (currentUser.value?.id !== userId) return;
    preferences.value = loaded;
    chosen.value = preferences.value.personalTimeZone ?? '';
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить часовой пояс');
  } finally {
    busy.value = false;
  }
}

async function save(): Promise<void> {
  if (!dirty.value || busy.value) return;
  const userId = currentUser.value?.id;
  busy.value = true;
  try {
    const saved = await api.calendar.savePreferences(chosen.value || null);
    if (currentUser.value?.id !== userId) return;
    preferences.value = saved;
    chosen.value = preferences.value.personalTimeZone ?? '';
    setCalendarTimeZone(preferences.value.timeZone);
    toast.success(t('Основной часовой пояс сохранён'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить часовой пояс'));
  } finally {
    busy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="max-w-xl space-y-5">
    <div v-if="error" role="alert" class="flex items-center gap-2 text-sm text-destructive">
      <AlertCircle class="size-4 shrink-0" />
      <span>{{ error }}</span>
      <Button variant="outline" size="sm" :disabled="busy" @click="load">{{ t('Повторить') }}</Button>
    </div>
    <div v-else-if="!preferences" class="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем настройки времени…') }} </div>
    <template v-else>
      <div class="space-y-2">
        <Label for="personal-timezone">{{ t('Основной часовой пояс') }}</Label>
        <Input
          v-model="zoneQuery"
          type="search"
          :disabled="busy"
          :aria-label="t('Найти часовой пояс по городу')"
          :placeholder="t('Найти город или часовой пояс')"
          class="h-10 w-full"
        />
        <Select :model-value="selectZoneValue" :disabled="busy" @update:model-value="onSelectZone">
          <SelectTrigger id="personal-timezone" class="h-10 w-full" :aria-label="t('Основной часовой пояс')">
            <SelectValue :placeholder="organizationOption" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="ORG_DEFAULT_ZONE">{{ organizationOption }}</SelectItem>
            <SelectItem v-for="zone in visibleZones" :key="zone" :value="zone">{{ timezoneLabel(zone) }}</SelectItem>
          </SelectContent>
        </Select>
        <p v-if="zoneQuery && !matchedZones.length" role="status" class="text-sm text-muted-foreground">{{ t('Город не найден. Попробуйте английское название или код пояса.') }}</p>
        <p class="text-sm text-muted-foreground">{{ t('Встречи в календаре отображаются в этом поясе. Время в приглашении без указания пояса также считается местным.') }}</p>
      </div>
      <div class="flex items-center gap-2 text-sm">
        <Clock class="size-4 text-muted-foreground" />
        <span>{{ t('Сейчас:') }} {{ preview }}</span>
      </div>
      <div class="flex gap-2">
        <Button :disabled="!dirty || busy" @click="save">
          <Loader2 v-if="busy" class="mr-2 size-4 animate-spin" /> {{ t('Сохранить') }} </Button>
        <Button v-if="dirty" variant="ghost" :disabled="busy" @click="chosen = preferences.personalTimeZone ?? ''">{{ t('Отмена') }}</Button>
      </div>
    </template>
  </div>
</template>
