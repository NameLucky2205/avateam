<script setup lang="ts">
// Настройки организации: пока только часовой пояс.
//
// Пояс — не косметика: в нём считаются «сегодня» в обзоре, время суток в
// расписаниях автоматизаций и время встречи в приглашениях. Сервер живёт в UTC,
// и без этой настройки у московской компании задача со сроком в 01:00 попадала
// во вчерашний день.
import { computed, onMounted, ref } from 'vue';
import { req } from '../http';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { Loader2, Globe2 } from '@/components/icons';
import { t, intlLocale } from '@/i18n';

interface AccountInfo { id: number; name: string; timezone: string }

const account = ref<AccountInfo | null>(null);
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const chosen = ref('');

/**
 * Список поясов берём у самой платформы, если она умеет его отдать: держать
 * свою копию базы IANA — гарантированно её не обновлять.
 */
const ZONES: readonly string[] = (() => {
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] })
    .supportedValuesOf;
  if (typeof supported === 'function') {
    try { return supported('timeZone'); } catch { /* падаем на короткий список */ }
  }
  return [
    'UTC', 'Europe/Kaliningrad', 'Europe/Moscow', 'Europe/Samara', 'Asia/Yekaterinburg',
    'Asia/Omsk', 'Asia/Krasnoyarsk', 'Asia/Irkutsk', 'Asia/Yakutsk', 'Asia/Vladivostok',
    'Asia/Magadan', 'Asia/Kamchatka', 'Europe/Minsk', 'Europe/Kyiv', 'Asia/Almaty',
  ];
})();

/**
 * Список для выбора вместе с текущим значением. Платформа отдаёт канонические
 * имена («UTC»), а в базе может лежать псевдоним («Etc/UTC») — без этой
 * добавки поле выглядело бы пустым при живой настройке.
 */
const zoneOptions = computed<readonly string[]>(() => {
  const current = account.value?.timezone;
  if (!current || ZONES.includes(current)) return ZONES;
  return [current, ...ZONES];
});

/** Который час сейчас в выбранном поясе — самая понятная проверка выбора. */
const nowThere = computed<string>(() => {
  if (!chosen.value) return '';
  try {
    return new Date().toLocaleString(intlLocale(), {
      timeZone: chosen.value, hour: '2-digit', minute: '2-digit',
      day: '2-digit', month: '2-digit',
    });
  } catch {
    return '';
  }
});

const dirty = computed<boolean>(() => account.value != null && chosen.value !== account.value.timezone);

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    account.value = await req<AccountInfo>('/api/admin/account');
    chosen.value = account.value.timezone;
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить настройки организации');
  } finally {
    loading.value = false;
  }
}

async function save(): Promise<void> {
  if (!dirty.value) return;
  saving.value = true;
  try {
    await req<{ ok: true; timezone: string }>('/api/admin/account', {
      method: 'PATCH',
      body: JSON.stringify({ timezone: chosen.value }),
    });
    if (account.value) account.value.timezone = chosen.value;
    toast.success(t('Часовой пояс сохранён'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить'));
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="max-w-xl space-y-4">
    <div v-if="loading" class="grid place-items-center py-10 text-muted-foreground">
      <Loader2 class="size-5 animate-spin" />
    </div>

    <Banner v-else-if="error" tone="danger">
      {{ error }}
    </Banner>

    <template v-else>
      <div class="space-y-1.5">
        <Label for="tz" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Часовой пояс организации') }} </Label>
        <div class="flex min-w-0 items-center gap-2">
          <span class="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
            <Globe2 class="size-4" />
          </span>
          <Select :model-value="chosen || undefined" :disabled="saving" @update:model-value="chosen = String($event ?? '')">
            <SelectTrigger id="tz" class="h-9 min-w-0 flex-1" :aria-label="t('Часовой пояс организации')">
              <SelectValue :placeholder="t('Выберите часовой пояс')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="z in zoneOptions" :key="z" :value="z">{{ z }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p v-if="nowThere" class="text-xs text-muted-foreground"> {{ t('Сейчас там:') }} {{ nowThere }}
        </p>
      </div>

      <p class="text-xs leading-snug text-muted-foreground"> {{ t('В этом поясе считаются «сегодня» в обзоре и в моём дне, время суток в расписаниях автоматизаций («каждый день в 9:00») и время встречи в приглашениях. Сервер работает по UTC — без этой настройки сутки начинались бы по нему.') }} </p>

      <div class="flex items-center gap-2">
        <Button :disabled="!dirty || saving" @click="save">
          <Loader2 v-if="saving" class="size-4 animate-spin" /> {{ t('Сохранить') }} </Button>
        <Button v-if="dirty" variant="ghost" :disabled="saving" @click="chosen = account!.timezone"> {{ t('Отмена') }} </Button>
      </div>
    </template>
  </div>
</template>
