<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { req } from '@/http';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Loader2, LogOut, RefreshCw } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { currentUser } from '@/auth';
import { confirmAction } from '@/lib/action-help';
import { deviceLabel, ipLabel } from '@/lib/device-label';
import { revokeUserSessions } from '@/settings/sessions/sessions-api';
import { sessionsWord } from '@/settings/sessions/sessions-format';
import { activityDate, ACTIVITY_LABELS, PRESENCE_HINT, presenceText, VIEW_LABELS, type UserActivity, type UserPresence } from './activity-types';
const props = defineProps<{ userId: number; login: string; presence?: UserPresence }>();
const emit = defineEmits<{ close: []; openRecord: [id: number] }>();
const days = ref(30);
const kind = ref('all');
const page = ref(1);
const loading = ref(false);
const error = ref('');
const data = ref<UserActivity | null>(null);
let generation = 0;
async function load() {
  const gen = ++generation;
  loading.value = true; error.value = '';
  try {
    const result = await req<UserActivity>(`/api/admin/users/${props.userId}/activity?days=${days.value}&kind=${kind.value}&page=${page.value}`);
    if (gen === generation) data.value = result;
  } catch (e) { if (gen === generation) { data.value = null; error.value = e instanceof Error ? e.message : 'Не удалось загрузить журнал'; } }
  finally { if (gen === generation) loading.value = false; }
}
watch([days, kind, () => props.userId], () => { page.value = 1; void load(); });
watch(page, () => { void load(); });
void load();
const name = computed(() => data.value ? [data.value.user.name, data.value.user.surname].filter(Boolean).join(' ') || props.login : props.login);

/*
 * «Завершить все сессии пользователя» (жучок №233): раньше здесь было только
 * «Незавершённые сессии: N» без кнопки. Сессии владельца завершает только
 * владелец — кнопку не показываем, а сервер всё равно проверит.
 */
const canRevoke = computed(() => {
  const me = currentUser.value?.role;
  if (me !== 'owner' && me !== 'admin') return false;
  return data.value?.user.role !== 'owner' || me === 'owner';
});
const revoking = ref(false);
async function revokeAll(): Promise<void> {
  if (!data.value || revoking.value) return;
  const count = data.value.sessionCount;
  if (!(await confirmAction(`Завершить все сессии пользователя «${name.value}» (${sessionsWord(count)})?`, {
    effect: 'Пользователь выйдет на всех устройствах и при следующем действии увидит окно входа.',
    scope: 'Все действующие сессии этого пользователя; ваша текущая сессия остаётся. Действие попадёт в журнал входов.',
    undo: 'Отменить нельзя: пользователь войдёт заново своим паролем.',
  }))) return;
  revoking.value = true;
  try {
    const { revoked } = await revokeUserSessions(props.userId);
    toast.success(revoked ? `Завершено: ${sessionsWord(revoked)}` : 'Действующих сессий не было');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось завершить сессии');
  } finally {
    revoking.value = false;
  }
}
</script>
<template>
  <Dialog :open="true" @update:open="(open) => { if (!open) emit('close'); }">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
      <DialogHeader>
        <DialogTitle>Активность: {{ name }}</DialogTitle>
        <DialogDescription>Входы, просмотры и сохранённые действия сотрудника в ERP.</DialogDescription>
      </DialogHeader>
      <div class="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <span :class="presence?.online ? 'text-primary font-medium' : 'text-muted-foreground'">{{ presenceText(presence, 'Присутствие неизвестно') }}</span>
        <span>Последняя активность: {{ activityDate(presence?.lastActiveAt) }}</span>
        <span>Последний вход: {{ activityDate(presence?.lastLoginAt) }}</span>
        <span v-if="presence?.lastApiAt">Последний запрос API: {{ activityDate(presence.lastApiAt) }}</span>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex items-center gap-2 text-sm">
          <span>Период</span>
          <Select :model-value="String(days)" @update:model-value="(val) => { if (val != null) days = Number(val); }">
            <SelectTrigger aria-label="Период активности" class="h-9 w-auto min-w-[120px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">7 дней</SelectItem>
              <SelectItem value="30">30 дней</SelectItem>
              <SelectItem value="90">90 дней</SelectItem>
              <SelectItem value="365">Год</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="flex items-center gap-2 text-sm">
          <span>События</span>
          <Select :model-value="kind" @update:model-value="(val) => { if (val != null) kind = String(val); }">
            <SelectTrigger aria-label="Тип событий" class="h-9 w-auto min-w-[160px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все</SelectItem>
              <SelectItem value="auth">Входы и выходы</SelectItem>
              <SelectItem value="navigation">Просмотры</SelectItem>
              <SelectItem value="action">Действия</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button type="button" variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw class="mr-2 size-4" />Обновить</Button>
      </div>
      <Banner v-if="error" tone="danger">{{ error }}</Banner>
      <div v-if="data" class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div v-for="stat in [{ label: 'Входов', value: data.summary.loginCount }, { label: 'Дней с активностью', value: data.summary.activeDays }, { label: 'Просмотров', value: data.summary.viewCount }, { label: 'Действий', value: data.summary.actionCount }]" :key="stat.label" class="rounded-lg border p-3">
          <div class="text-2xl font-semibold">{{ stat.value }}</div><div class="text-xs text-muted-foreground">{{ stat.label }}</div>
        </div>
      </div>
      <p class="text-xs text-muted-foreground">{{ PRESENCE_HINT }} Просмотры учитываются с момента включения журнала; прежние входы и действия доступны из истории. Отсутствие событий не означает отсутствие работы.</p>
      <div v-if="loading" class="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 class="size-4 animate-spin" />Загрузка журнала…</div>
      <template v-if="data && !loading">
        <div class="divide-y rounded-lg border">
          <p v-if="!data.items.length" class="p-6 text-center text-sm text-muted-foreground">За выбранный период таких событий нет.</p>
          <div v-for="event in data.items" :key="event.id" class="flex gap-4 p-3 text-sm">
            <time class="w-32 shrink-0 text-xs text-muted-foreground" :datetime="event.at">{{ activityDate(event.at) }}</time>
            <div class="min-w-0">
              <div class="font-medium">{{ ACTIVITY_LABELS[event.type] || 'Действие в системе' }}<span v-if="event.view"> · {{ VIEW_LABELS[event.view] || event.objectTypeName || event.view }}</span></div>
              <Button
                v-if="event.recordId && event.recordTitle"
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 whitespace-normal gap-1 p-0 text-left text-sm font-normal"
                @click="emit('openRecord', event.recordId)"
              >{{ event.recordTitle }} <span class="text-muted-foreground">#{{ event.recordId }}</span></Button>
              <div v-else-if="event.recordId" class="text-muted-foreground">Запись #{{ event.recordId }} недоступна</div>
              <div v-if="event.ip" class="break-words text-xs text-muted-foreground">IP: {{ event.ip }}<span v-if="event.userAgent"> · {{ event.userAgent }}</span></div>
              <div v-if="!ACTIVITY_LABELS[event.type]" class="text-xs text-muted-foreground">{{ event.type }}</div>
            </div>
          </div>
        </div>
        <div class="flex items-center justify-between">
          <Button type="button" variant="outline" size="sm" :disabled="page === 1" @click="page--">Назад</Button>
          <span class="text-sm text-muted-foreground">Страница {{ page }}</span>
          <Button type="button" variant="outline" size="sm" :disabled="!data.hasMore" @click="page++">Далее</Button>
        </div>
        <details class="rounded-lg border p-3 text-sm">
          <summary class="cursor-pointer font-medium">Незавершённые сессии: {{ data.sessionCount }}</summary>
          <p class="my-2 text-xs text-muted-foreground">Наличие сессии само по себе не означает присутствие сотрудника.<span v-if="data.sessionCount > data.sessions.length"> Показаны {{ data.sessions.length }} последних из {{ data.sessionCount }}.</span></p>
          <Button
            v-if="canRevoke && data.sessionCount > 0"
            type="button"
            variant="destructive-soft"
            size="sm"
            class="mb-2"
            :disabled="revoking"
            @click="revokeAll"
          >
            <Loader2 v-if="revoking" class="mr-2 size-4 animate-spin" /><LogOut v-else class="mr-2 size-4" />
            Завершить все сессии пользователя
          </Button>
          <p v-if="!data.sessions.length" class="text-muted-foreground">Нет действующих сессий.</p>
          <div v-for="session in data.sessions" :key="session.id" class="border-t py-2">
            <div>Вход: {{ activityDate(session.createdAt) }} · Активность: {{ activityDate(session.lastActiveAt) }}</div>
            <div class="break-words text-xs text-muted-foreground" :title="session.userAgent ?? ''">
              {{ deviceLabel(session.userAgent) || 'Устройство неизвестно' }}<span v-if="session.ip"> · IP {{ ipLabel(session.ip) }}</span>
            </div>
          </div>
        </details>
      </template>
    </DialogContent>
  </Dialog>
</template>
