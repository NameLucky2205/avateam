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

const sessions = ref<ActiveSession[]>([]);
const loading = ref(false);
const error = ref('');
/** Номер сессии, которую сейчас завершаем; 'others' — все остальные. */
const pending = ref<number | 'others' | null>(null);

const others = computed(() => sessions.value.filter((s) => !s.current));

function message(e: unknown): string {
  return e instanceof Error ? e.message : 'Непредвиденная ошибка';
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    sessions.value = await listMySessions();
  } catch (e) {
    error.value = `Не удалось загрузить сессии: ${message(e)}. Обновите список.`;
  } finally {
    loading.value = false;
  }
}

async function revoke(s: ActiveSession): Promise<void> {
  if (pending.value != null) return;
  pending.value = s.id;
  try {
    await revokeMySession(s.id);
    sessions.value = sessions.value.filter((x) => x.id !== s.id);
    toast.success(`Сессия завершена: ${deviceLabel(s.userAgent) || 'устройство'} выйдет при следующем действии`);
  } catch (e) {
    toast.error(message(e));
    await load();
  } finally {
    pending.value = null;
  }
}

async function revokeOthers(): Promise<void> {
  if (pending.value != null || others.value.length === 0) return;
  if (!(await confirmAction(`Выйти на всех других устройствах (${sessionsWord(others.value.length)})?`, {
    effect: 'Все ваши входы, кроме этого окна, будут завершены — там придётся войти заново.',
    scope: 'Только ваши сессии. Эта вкладка остаётся в системе.',
    undo: 'Отменить нельзя: войдите на нужном устройстве снова.',
  }))) return;
  pending.value = 'others';
  try {
    const { revoked } = await revokeMyOtherSessions();
    sessions.value = sessions.value.filter((x) => x.current);
    toast.success(revoked ? `Завершено: ${sessionsWord(revoked)}` : 'Других сессий не было');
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
        <LogOut v-else class="size-4" />
        Выйти на всех других устройствах
      </Button>
      <Button size="sm" variant="ghost" :disabled="loading" @click="load">
        <RefreshCw class="size-4" /> Обновить
      </Button>
    </div>

    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>

    <div v-if="loading && !sessions.length" class="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
      <Loader2 class="size-4 animate-spin" /> Загрузка…
    </div>

    <ul v-else-if="sessions.length" class="divide-y divide-border rounded-lg border border-border">
      <li v-for="s in sessions" :key="s.id" class="flex flex-wrap items-start gap-3 px-3 py-2.5 text-sm">
        <MonitorSmartphone class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2 font-medium">
            <span :title="s.userAgent ?? ''">{{ deviceLabel(s.userAgent) || 'Устройство неизвестно' }}</span>
            <span
              v-if="s.current"
              class="rounded-full bg-status-success-bg px-2 py-0.5 text-xs font-medium text-status-success-fg"
            >Это устройство</span>
          </div>
          <div class="mt-0.5 text-xs text-muted-foreground">
            IP: {{ ipLabel(s.ip) || 'неизвестен' }}
            · вход {{ sessionTime(s.createdAt) }}
            · активность {{ sessionTime(s.lastActiveAt) }}
          </div>
        </div>
        <Button
          v-if="!s.current"
          size="sm"
          variant="outline"
          class="shrink-0"
          :disabled="pending != null"
          :aria-label="`Завершить сессию: ${deviceLabel(s.userAgent) || 'устройство'}, вход ${sessionTime(s.createdAt)}`"
          @click="revoke(s)"
        >
          <Loader2 v-if="pending === s.id" class="size-4 animate-spin" />
          Завершить
        </Button>
      </li>
    </ul>

    <p v-else-if="!error" class="text-sm text-muted-foreground">Действующих сессий нет.</p>

    <p class="text-xs text-muted-foreground">
      Сессия — вход в систему с одного браузера или устройства; она живёт до выхода или до конца своего срока.
      Завершённая сессия выходит при следующем действии. Чтобы выйти из этой вкладки, нажмите «Выход» в меню.
    </p>
  </div>
</template>
