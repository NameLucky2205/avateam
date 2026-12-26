<script setup lang="ts">
import { computed } from 'vue';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import type { CalendarExternalSyncAccount } from '../api';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{ accounts: CalendarExternalSyncAccount[]; loading: boolean }>();
const emit = defineEmits<{ retry: []; configure: [] }>();
const unsettled = computed(() => props.accounts.filter(account => account.status !== 'fresh' || account.refreshing));
const providers: Record<string, string> = { google: 'Google', outlook: 'Outlook', yandex: t('Яндекс'), caldav: 'CalDAV', ics: 'ICS' };

function description(account: CalendarExternalSyncAccount): string {
  if (account.status === 'unconfigured') return t('Завершите подключение, чтобы получить события.');
  if (account.status === 'pending') return t('Загружаем внешние события. Задачи и встречи уже доступны.');
  if (account.status === 'error') return account.error
    ? t('Не удалось обновить события: {v0}', { v0: account.error }) : t('Не удалось обновить события.');
  if (account.status === 'stale') {
    const saved = account.refreshing
      ? t('Показаны сохранённые события, обновление продолжается.') : t('Показаны последние сохранённые события.');
    return account.error ? t('{v0} Последнее обновление не удалось: {v1}', { v0: saved, v1: account.error }) : saved;
  }
  return t('Обновляем внешние события.');
}

function retryTime(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(intlLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
</script>

<template>
  <Banner
    v-if="unsettled.length"
    tone="neutral"
    class="px-3 py-2 text-xs"
    aria-live="polite"
    data-calendar-sync-status
  >
    <ul class="space-y-1">
      <li v-for="account in unsettled" :key="account.accountId">
        <span class="mr-1 inline-block size-2 rounded-full" :style="{ background: account.color }"></span>
        <span class="font-medium">{{ providers[account.provider] ?? account.provider }}:</span> {{ description(account) }}
        <span v-if="account.lastSuccessAt && (account.status === 'stale' || account.status === 'error')"> {{ t('Последнее обновление —') }} {{ retryTime(account.lastSuccessAt) }}.</span>
        <span v-if="retryTime(account.retryAt)"> {{ t('Повторная попытка — после') }} {{ retryTime(account.retryAt) }}.</span>
      </li>
    </ul>
    <template #actions>
      <Button
        type="button"
        variant="outline"
        size="xs"
        class="h-6 border-current/25 bg-transparent px-2 text-current hover:border-current/40 hover:bg-current/10"
        :disabled="loading"
        @click="emit('retry')"
      >{{ t('Проверить обновление') }}</Button>
      <Button
        v-if="unsettled.some(account => account.status === 'unconfigured')"
        type="button"
        variant="outline"
        size="xs"
        class="h-6 border-current/25 bg-transparent px-2 text-current hover:border-current/40 hover:bg-current/10"
        @click="emit('configure')"
      >{{ t('Открыть подключения') }}</Button>
    </template>
  </Banner>
</template>
