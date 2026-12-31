<script setup lang="ts">
// «Активные сессии» — где вы сейчас вошли, и выход оттуда (жучок №233).
//
// Окно смены пароля обещало «выйти из других сессий можно отдельно», а выйти
// было негде. Здесь каждая сессия — устройство, IP при входе, когда вошли и
// когда были активны; лишнюю можно завершить, а все чужие — одной кнопкой.
// Права и запись в журнал входов — на сервере.
import { computed, onMounted, ref } from 'vue';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { deviceLabel, ipLabel } from '@/lib/device-label';
import { Loader2, LogOut, MonitorSmartphone, RefreshCw } from '@/components/icons';
import { listMySessions, revokeMyOtherSessions, revokeMySession, type ActiveSession } from '../sessions/sessions-api';
import { sessionsWord, sessionTime } from '../sessions/sessions-format';
import { t } from '@/i18n';

const sessions = ref<ActiveSession[]>([]);
const loading = ref(false);
const error = ref('');
/** Номер сессии, которую сейчас завершаем; 'others' — все остальные. */
const pending = ref<number | 'others' | null>(null);

const others = computed(() => sessions.value.filter((s) => !s.current));

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    sessions.value = await listMySessions();
  } catch (e) {
    error.value = t('Не удалось загрузить сессии: {v0}. Обновите список.', { v0: message(e) });
  } finally {
    loading.value = false;
  }
}

async function revoke(s: ActiveSession): Promise<void> {
  if (pending.value != null) return;
  const device = deviceLabel(s.userAgent) || t('устройстве');
  const ok = await confirmAction(
    t('Завершить сессию на «{v0}»?', { v0: device }),
    {
      effect: t('Выбранный вход будет завершён — на этом устройстве придётся войти заново.'),
      scope: t('Сессия с IP {v0}. Текущая вкладка остаётся в системе.', { v0: ipLabel(s.ip) || t('неизвестен') }),
      undo: t('Отменить нельзя: войдите на устройстве снова.'),
    },
    { destructive: true, confirmLabel: t('Завершить') },
  );
  if (!ok) return;
  pending.value = s.id;
  try {
    await revokeMySession(s.id);
    sessions.value = sessions.value.filter((x) => x.id !== s.id);
    toast.success(t('Сессия завершена: {v0} выйдет при следующем действии', { v0: deviceLabel(s.userAgent) || t('устройство') }));
  } catch (e) {
    toast.error(message(e));
    await load();
  } finally {
    pending.value = null;
  }
}

async function revokeOthers(): Promise<void> {
  if (pending.value != null || others.value.length === 0) return;
  if (!(await confirmAction(t('Выйти на всех других устройствах ({v0})?', { v0: sessionsWord(others.value.length) }), {
    effect: t('Все ваши входы, кроме этого окна, будут завершены — там придётся войти заново.'),
    scope: t('Только ваши сессии. Эта вкладка остаётся в системе.'),
    undo: t('Отменить нельзя: войдите на нужном устройстве снова.'),
  }))) return;
  pending.value = 'others';
  try {
    const { revoked } = await revokeMyOtherSessions();
    sessions.value = sessions.value.filter((x) => x.current);
    toast.success(revoked ? t('Завершено: {v0}', { v0: sessionsWord(revoked) }) : t('Других сессий не было'));
  } catch (e) {
    toast.error(message(e));
    await load();
  } finally {
    pending.value = null;
  }
}

onMounted(load);
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        :disabled="pending != null || loading || others.length === 0"
        @click="revokeOthers"
      >
        <Loader2 v-if="pending === 'others'" class="size-4 animate-spin" />
        <LogOut v-else class="size-4" /> {{ t('Выйти на всех других устройствах') }} </Button>
      <Button size="sm" variant="ghost" :disabled="loading" @click="load">
        <RefreshCw class="size-4" /> {{ t('Обновить') }} </Button>
    </div>

    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>

    <div v-if="loading && !sessions.length" class="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка…') }} </div>

    <ul v-else-if="sessions.length" class="divide-y divide-border rounded-lg border border-border">
      <li v-for="s in sessions" :key="s.id" class="flex flex-wrap items-start gap-3 px-3 py-2.5 text-sm">
        <MonitorSmartphone class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2 font-medium">
            <span :title="s.userAgent ?? ''">{{ deviceLabel(s.userAgent) || t('Устройство неизвестно') }}</span>
            <span
              v-if="s.current"
              class="rounded-full bg-status-success-bg px-2 py-0.5 text-xs font-medium text-status-success-fg"
            >{{ t('Это устройство') }}</span>
          </div>
          <div class="mt-0.5 text-xs text-muted-foreground">
            IP: {{ ipLabel(s.ip) || t('неизвестен') }} {{ t('· вход') }} {{ sessionTime(s.createdAt) }} {{ t('· активность') }} {{ sessionTime(s.lastActiveAt) }}
          </div>
        </div>
        <Button
          v-if="!s.current"
          size="sm"
          variant="outline"
          class="shrink-0"
          :disabled="pending != null"
          :aria-label="t('Завершить сессию: {v0}, вход {v1}', { v0: deviceLabel(s.userAgent) || t('устройство'), v1: sessionTime(s.createdAt) })"
          @click="revoke(s)"
        >
          <Loader2 v-if="pending === s.id" class="size-4 animate-spin" /> {{ t('Завершить') }} </Button>
      </li>
    </ul>

    <p v-else-if="!error" class="text-sm text-muted-foreground">{{ t('Действующих сессий нет.') }}</p>

    <p class="text-xs text-muted-foreground"> {{ t('Сессия — вход в систему с одного браузера или устройства; она живёт до выхода или до конца своего срока. Завершённая сессия выходит при следующем действии. Чтобы выйти из этой вкладки, нажмите «Выход» в меню.') }} </p>
  </div>
</template>
