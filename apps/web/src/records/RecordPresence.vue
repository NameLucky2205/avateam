<script setup lang="ts">
import { computed, ref } from 'vue';
import { currentUser } from '../auth';
import UserAvatar from '../profile/UserAvatar.vue';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { History } from '@/components/icons';
import { formatDateTime } from './record-detail';
import { RECORD_PRESENCE_TTL, useRecordPresence } from './use-record-presence';
import { useRecordVisits } from './use-record-visits';
import type { RecordVisit } from './record-presence-api';
import { t } from '@/i18n';

const props = defineProps<{
  recordId: number;
  /**
   * Плотный вид для шапки карточки задачи (GitLab #337): аватары и короткая
   * подпись в одну строку. Кнопки «История посещений» в нём нет — историю
   * открывает меню «…» карточки через openHistory().
   */
  compact?: boolean;
}>();
const open = ref(false);
/** Открыть «Историю посещений» снаружи: в плотном виде своей кнопки нет. */
defineExpose({ openHistory: () => { open.value = true; } });
const { viewers, ready, error, now, serverOffset, refresh } = useRecordPresence(() => props.recordId);
const { items, nextCursor, loading, error: historyError, load, retry } = useRecordVisits(() => props.recordId, () => open.value);
const people = computed(() => {
  const selfId = currentUser.value?.id;
  return [...viewers.value].sort((a, b) => Number(b.userId === selfId) - Number(a.userId === selfId));
});
const onlySelf = computed(() => people.value.length === 1 && people.value[0]?.userId === currentUser.value?.id);
const shown = computed(() => people.value.slice(0, 5));
const names = computed(() => people.value.map((v) => person(v.name, v.userId)).join(', '));
function active(visit: RecordVisit) {
  return visit.active && !visit.leftAt && now.value + serverOffset.value < new Date(visit.lastSeenAt).getTime() + RECORD_PRESENCE_TTL;
}
function person(name: string, userId: number) { return `${name}${userId === currentUser.value?.id ? t(' (вы)') : ''}`; }
</script>

<template>
  <div
    class="flex min-w-0 items-center text-xs"
    :class="compact ? 'gap-x-2 overflow-hidden' : 'flex-wrap gap-x-3 gap-y-2'"
    data-record-presence
  >
    <div v-if="people.length" class="flex min-w-0 items-center gap-2" :title="names" :aria-label="t('Сейчас смотрят запись')">
      <div class="flex shrink-0 items-center -space-x-1.5">
        <span v-for="viewer in shown" :key="viewer.userId" class="relative inline-flex shrink-0" :title="t('{v0} — сейчас смотрит запись', { v0: person(viewer.name, viewer.userId) })">
          <UserAvatar class="border-2 border-card text-xs" :class="compact ? 'size-6' : 'size-7'" :user-id="viewer.userId" :name="viewer.name" :avatar-url="viewer.avatarUrl" :avatar-version="viewer.avatarVersion" />
          <span class="presence-lamp motion-presence absolute bottom-0 right-0 size-2 rounded-full border border-card bg-status-success-icon" aria-hidden="true" />
          <span class="sr-only">{{ person(viewer.name, viewer.userId) }} {{ t('сейчас смотрит запись') }}</span>
        </span>
      </div>
      <!-- В плотном виде подпись короче; полная остаётся подсказкой при наведении. -->
      <span
        class="min-w-0 truncate text-muted-foreground"
        :title="compact ? (onlySelf ? t('Сейчас смотрите только вы') : t('Сейчас смотрят: {v0}', { v0: people.length })) : undefined"
      >{{ compact
        ? (onlySelf ? t('смотрите вы') : t('смотрят: {v0}', { v0: people.length }))
        : (onlySelf ? t('Сейчас смотрите только вы') : t('Сейчас смотрят: {v0}', { v0: people.length })) }}</span>
      <span v-if="people.length > shown.length" class="shrink-0 text-muted-foreground">+{{ people.length - shown.length }}</span>
    </div>
    <span v-else-if="!error" class="truncate text-muted-foreground">{{ ready
      ? (compact ? t('никто не смотрит') : t('Сейчас никто не смотрит запись'))
      : (compact ? t('проверяем…') : t('Проверяем присутствие…')) }}</span>
    <span v-if="error" class="flex min-w-0 items-center gap-2 text-muted-foreground" role="status" :title="error">
      <span class="truncate">{{ error }}</span>
      <Button
        type="button"
        variant="link"
        size="xs"
        class="h-auto shrink-0 p-0 text-xs font-normal text-muted-foreground underline underline-offset-2 hover:text-foreground"
        @click="refresh"
      >{{ t('Повторить') }}</Button>
    </span>
    <Button v-if="!compact" type="button" variant="ghost" size="sm" class="ml-auto h-7 gap-1.5 px-2 text-xs text-muted-foreground" @click="open = true">
      <History class="size-3.5" aria-hidden="true" /> {{ t('История посещений') }} </Button>
    <Dialog v-model:open="open">
      <DialogContent class="flex max-h-[85dvh] max-w-lg flex-col">
        <DialogHeader>
          <DialogTitle>{{ t('История посещений') }}</DialogTitle>
          <DialogDescription>{{ t('Кто и когда смотрел эту запись. Зелёный индикатор — запись открыта сейчас.') }}</DialogDescription>
        </DialogHeader>
        <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{{ t('Последние посещения сверху') }}</span>
          <Button type="button" variant="ghost" size="sm" class="h-7 text-xs" :disabled="loading" @click="load()">{{ t('Обновить') }}</Button>
        </div>
        <div class="min-h-0 overflow-y-auto" aria-live="polite" :aria-busy="loading">
          <Banner v-if="historyError" tone="danger">
            {{ historyError }}
            <template #actions>
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto p-0 text-current underline underline-offset-2"
                :disabled="loading"
                @click="retry"
              >{{ t('Повторить') }}</Button>
            </template>
          </Banner>
          <p v-if="loading && !items.length" class="py-6 text-center text-sm text-muted-foreground">{{ t('Загружаем посещения…') }}</p>
          <p v-else-if="!items.length && !historyError" class="py-6 text-center text-sm text-muted-foreground">{{ t('Посещений пока нет') }}</p>
          <ol v-if="items.length" class="divide-y">
            <li v-for="visit in items" :key="visit.id" class="flex gap-3 py-3">
              <span class="relative mt-0.5 h-fit shrink-0">
                <UserAvatar class="size-8" :user-id="visit.userId" :name="visit.name" :avatar-url="visit.avatarUrl" :avatar-version="visit.avatarVersion" />
                <span v-if="active(visit)" class="presence-lamp motion-presence absolute bottom-0 right-0 size-2 rounded-full border border-background bg-status-success-icon" aria-hidden="true" />
              </span>
              <div class="min-w-0 flex-1 space-y-1">
                <p class="break-words text-sm font-medium">{{ person(visit.name, visit.userId) }}</p>
                <p class="text-xs text-muted-foreground">{{ t('Вход:') }} <time :datetime="visit.enteredAt">{{ formatDateTime(visit.enteredAt) }}</time></p>
                <p v-if="active(visit)" class="text-xs text-[var(--tone-success-fg)]">{{ t('Сейчас смотрит запись') }}</p>
                <p v-else-if="visit.leftAt" class="text-xs text-muted-foreground">{{ t('Выход:') }} <time :datetime="visit.leftAt">{{ formatDateTime(visit.leftAt) }}</time></p>
                <p v-else class="text-xs text-muted-foreground">{{ t('Последний сигнал:') }} <time :datetime="visit.lastSeenAt">{{ formatDateTime(visit.lastSeenAt) }}</time></p>
              </div>
            </li>
          </ol>
          <Button v-if="nextCursor" type="button" variant="outline" size="sm" class="mt-3 w-full" :disabled="loading" @click="load(true)">
            {{ loading ? t('Загружаем…') : t('Показать более ранние') }}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.presence-lamp { animation-name: presence-glow; animation-iteration-count: infinite; }
@keyframes presence-glow {
  0%, 100% { opacity: 1; box-shadow: 0 0 0 0 rgb(34 197 94 / 0); }
  50% { opacity: .55; box-shadow: 0 0 0 3px rgb(34 197 94 / .13); }
}
@media (prefers-reduced-motion: reduce) { .presence-lamp { animation: none; } }
</style>
