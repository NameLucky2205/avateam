<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { CommunicationChannel, CommunicationProcessingStatus, CommunicationQueueDetail, CommunicationQueueEntry, CommunicationQueuePage } from '@avateam/shared';
import { req } from '../http';
import type { DateRange } from '../overview/overview-range';
import { currentUser } from '@/auth';
import { createLatestGuard } from '@/lib/latest';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Banner } from '@/components/ui/banner';
import { Toolbar } from '@/components/ui/toolbar';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ChevronLeft, ChevronRight, Loader2, MessageSquare, RefreshCw, Search, Settings } from '@/components/icons';
import CommunicationDetail from './CommunicationDetail.vue';
import CommunicationRow from './CommunicationRow.vue';
import {
  COMMUNICATION_CHANNELS, COMMUNICATION_PERIODS, communicationPeriodRange, exactCommunicationTime, incomingWindow,
  groupCommunicationsByDay, shortCommunicationTime, type CommunicationPeriod,
} from './communication-view';
import { CHANNEL_TONE_CLASS, channelAttention, channelStateHint, channelStateTone, type ChannelStatusSummary } from './channel-status';
import { loadChannelStatuses } from './channel-bots';
import { t } from '@/i18n';

const props = defineProps<{ teamId?: number | null; overviewWindow?: DateRange }>();
const emit = defineEmits<{ (e: 'open-record', id: number): void; (e: 'open-settings', screen: string): void }>();
type QueueFilter = 'all' | CommunicationProcessingStatus;
const LIMIT = 50;
const initial = ref(props.overviewWindow ? incomingWindow(props.overviewWindow) : undefined);
const status = ref<QueueFilter>(initial.value ? 'all' : 'needs_reply');
const channel = ref<'all' | CommunicationChannel>('all');
const direction = ref(initial.value ? 'in' : 'all');
const response = ref('all');
const outcome = ref('all');
const searchInput = ref('');
const period = ref<CommunicationPeriod>(initial.value ? 'custom' : 'all');
const search = ref('');
const from = ref(initial.value?.startDay ?? '');
const to = ref(initial.value?.endDay ?? '');
// До ручной правки дат держим исходный часовой пояс «Обзора».
watch([period, from, to], () => { initial.value = undefined; }, { flush: 'sync' });
const offset = ref(0);
const page = ref<CommunicationQueuePage | null>(null);
const loading = ref(false);
const error = ref('');
const updatedAt = ref<string | null>(null);
// Состояние каналов (GitLab #296): точка у кнопки канала отвечает, молчит он
// потому, что никто не пишет, или потому, что не подключён.
const channelStates = ref<ChannelStatusSummary[]>([]);
const statusByChannel = computed(() => new Map(channelStates.value.map((s) => [s.channel, s])));
const canConfigure = computed(() => currentUser.value?.role === 'owner' || currentUser.value?.role === 'admin');
const attention = computed(() => channelAttention(channelStates.value));
function channelDot(key: CommunicationChannel): string {
  const status = statusByChannel.value.get(key);
  return status ? CHANNEL_TONE_CLASS[channelStateTone(status)] : 'bg-transparent';
}
function channelHint(key: CommunicationChannel): string {
  const status = statusByChannel.value.get(key);
  return status ? channelStateHint(status) : '';
}
const statusGuard = createLatestGuard();
async function loadStatuses(): Promise<void> {
  const generation = statusGuard.begin();
  try {
    const result = await loadChannelStatuses();
    if (alive && statusGuard.isCurrent(generation) && Array.isArray(result)) channelStates.value = result;
  } catch {
    // Состояние — подсказка к журналу, а не его часть: без него журнал работает как прежде.
  }
}
const listGuard = createLatestGuard();
const detailGuard = createLatestGuard();
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let refreshTimer: ReturnType<typeof setInterval> | undefined;
let alive = true;

const statuses: ReadonlyArray<{ key: QueueFilter; title: string; counter: 'all' | 'needsReply' | 'inProgress' | 'handled' }> = [
  { key: 'needs_reply', title: t('Требуют ответа'), counter: 'needsReply' },
  { key: 'in_progress', title: t('В работе'), counter: 'inProgress' },
  { key: 'handled', title: t('Обработаны'), counter: 'handled' },
  { key: 'all', title: t('Все события'), counter: 'all' },
];
const rangeText = computed(() => !page.value ? '—' : !page.value.total ? t('Ничего не найдено') : t('{v0}–{v1} из {v2}', { v0: offset.value + 1, v1: offset.value + page.value.entries.length, v2: page.value.total }));
// Список не сжимается уже своей подписи: «Любой результат» и «Все направления»
// обрезались, когда поиск забирал ширину. Свободное место отдаётся поиску.
const selectTriggerClass = 'h-9 w-auto shrink-0 max-sm:flex-1';
const groups = computed(() => page.value ? groupCommunicationsByDay(page.value.entries) : []);
const hasNext = computed(() => page.value != null && offset.value + page.value.entries.length < page.value.total);
const hasFilters = computed(() => channel.value !== 'all' || direction.value !== 'all' || response.value !== 'all' || outcome.value !== 'all' || Boolean(searchInput.value || from.value || to.value));
const emptyTitle = computed(() => hasFilters.value ? t('По этим условиям ничего не найдено') : status.value === 'needs_reply' ? t('Нет обращений без ответа') : status.value === 'in_progress' ? t('В работе пока нет обращений') : status.value === 'handled' ? t('Обработанных событий пока нет') : t('В журнале пока нет событий'));
const message = (value: unknown) => value instanceof Error ? value.message : t('Не удалось выполнить действие. Повторите попытку.');

function params(): URLSearchParams {
  const query = new URLSearchParams({ status: status.value, limit: String(LIMIT), offset: String(offset.value) });
  if (props.teamId != null) query.set('teamId', String(props.teamId));
  if (channel.value !== 'all') query.set('channel', channel.value);
  if (direction.value !== 'all') query.set('direction', direction.value);
  if (response.value !== 'all') query.set('response', response.value);
  if (channel.value === 'phone' && outcome.value !== 'all') query.set('outcome', outcome.value);
  if (search.value) query.set('search', search.value);
  if (from.value) query.set('from', initial.value?.from ?? new Date(`${from.value}T00:00:00`).toISOString());
  if (to.value) query.set('to', initial.value?.to ?? new Date(`${to.value}T23:59:59.999`).toISOString());
  return query;
}
async function load(reset = true): Promise<void> {
  const generation = listGuard.begin();
  if (reset) page.value = null;
  error.value = '';
  if (from.value && to.value && from.value > to.value) { loading.value = false; error.value = t('Дата начала должна быть не позже даты окончания.'); return; }
  void loadStatuses();
  loading.value = true;
  try {
    const result = await req<CommunicationQueuePage>(`/api/inbound/queue?${params()}`, undefined, { timeoutMs: 30_000 });
    if (!alive || !listGuard.isCurrent(generation)) return;
    if (!result || !Array.isArray(result.entries) || !result.counts) throw new Error(t('Не удалось прочитать журнал. Повторите загрузку.'));
    // После обработки последнего события страница может исчезнуть. Не оставляем
    // оператора на пустой странице, пока в очереди ещё есть клиенты.
    if (result.total > 0 && offset.value >= result.total) {
      offset.value = Math.floor((result.total - 1) / LIMIT) * LIMIT;
      await load();
      return;
    }
    if (result.total === 0) offset.value = 0;
    page.value = result;
    updatedAt.value = new Date().toISOString();
  } catch (err) {
    if (alive && listGuard.isCurrent(generation)) error.value = message(err);
  } finally {
    if (alive && listGuard.isCurrent(generation)) loading.value = false;
  }
}
function selectChannel(value: 'all' | CommunicationChannel): void { channel.value = value; if (value !== 'phone') outcome.value = 'all'; }
function resetFilters(): void { channel.value = 'all'; direction.value = 'all'; response.value = 'all'; outcome.value = 'all'; searchInput.value = ''; search.value = ''; period.value = 'all'; from.value = ''; to.value = ''; }
// Пустое поле даты Safari рисует сегодняшним числом, и журнал выглядел
// отфильтрованным по сегодня, хотя показывал всё. Поэтому даты видны только
// в «Своём периоде» и сразу заполнены последней неделей.
watch(period, (value) => {
  if (value !== 'custom') { ({ from: from.value, to: to.value } = communicationPeriodRange(value)); return; }
  if (!from.value && !to.value) ({ from: from.value, to: to.value } = communicationPeriodRange('week'));
});
function paginate(change: number): void { if (!loading.value) { offset.value = Math.max(0, offset.value + change * LIMIT); void load(); } }
watch(searchInput, (value) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { search.value = value.trim(); }, 250); });
watch([status, channel, direction, response, outcome, search, from, to, () => props.teamId], () => { offset.value = 0; void load(); });

const detailOpen = ref(false);
const detailId = ref<number | null>(null);
const detail = ref<CommunicationQueueDetail | null>(null);
const detailLoading = ref(false);
const detailError = ref('');
async function loadDetail(id: number): Promise<void> {
  const generation = detailGuard.begin();
  detailLoading.value = true; detailError.value = '';
  try {
    const result = await req<CommunicationQueueDetail>(`/api/inbound/queue/${id}`);
    if (alive && detailGuard.isCurrent(generation) && detailId.value === id && detailOpen.value) detail.value = result;
  } catch (err) {
    if (alive && detailGuard.isCurrent(generation) && detailOpen.value) detailError.value = message(err);
  } finally { if (alive && detailGuard.isCurrent(generation)) detailLoading.value = false; }
}
function openDetail(entry: CommunicationQueueEntry): void { detailId.value = entry.actionId; detail.value = null; detailOpen.value = true; void loadDetail(entry.actionId); }
watch(detailOpen, (value) => { if (!value) { detailGuard.invalidate(); detailId.value = null; detail.value = null; detailLoading.value = false; } });
function openRecord(id: number): void { detailOpen.value = false; emit('open-record', id); }

const handlingTarget = ref<CommunicationQueueEntry | null>(null);
const handlingNote = ref('');
const handlingError = ref('');
const busyId = ref<number | null>(null);
function prepareHandling(entry: CommunicationQueueEntry): void { handlingTarget.value = entry; handlingNote.value = ''; handlingError.value = ''; }
async function updateHandling(entry: CommunicationQueueEntry, state: CommunicationProcessingStatus, note?: string): Promise<void> {
  if (busyId.value != null) return;
  busyId.value = entry.actionId; handlingError.value = '';
  try {
    await req(`/api/inbound/queue/${entry.actionId}/handling`, { method: 'POST', body: JSON.stringify({ state, ...(note ? { note } : {}) }) });
    if (!alive) return;
    handlingTarget.value = null;
    await load(false);
    if (detailOpen.value && detailId.value === entry.actionId) await loadDetail(entry.actionId);
  } catch (err) {
    if (alive) { if (handlingTarget.value) handlingError.value = message(err); else error.value = message(err); }
  } finally { if (alive) busyId.value = null; }
}
function submitHandling(): void { if (handlingTarget.value && handlingNote.value.trim()) void updateHandling(handlingTarget.value, 'handled', handlingNote.value.trim()); }
function refreshWhenVisible(): void { if (document.visibilityState === 'visible' && !loading.value && busyId.value == null) void load(false); }
onMounted(() => { void load(); refreshTimer = setInterval(refreshWhenVisible, 30_000); window.addEventListener('focus', refreshWhenVisible); document.addEventListener('visibilitychange', refreshWhenVisible); });
onBeforeUnmount(() => { alive = false; listGuard.invalidate(); detailGuard.invalidate(); statusGuard.invalidate(); clearTimeout(searchTimer); clearInterval(refreshTimer); window.removeEventListener('focus', refreshWhenVisible); document.removeEventListener('visibilitychange', refreshWhenVisible); });
</script>

<template>
  <section :aria-label="t('Журнал коммуникаций')" class="min-w-0">
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div><h1 class="text-xl font-semibold tracking-tight">{{ t('Журнал коммуникаций') }}</h1><p class="mt-1 text-sm text-muted-foreground">{{ t('Звонки и сообщения клиентов') }}</p></div>
      <div class="flex items-center gap-3"><span v-if="updatedAt" class="hidden text-xs tabular-nums text-muted-foreground sm:inline" :title="exactCommunicationTime(updatedAt)">{{ t('Обновлено') }} {{ shortCommunicationTime(updatedAt) }}</span><Button type="button" variant="outline" size="sm" :disabled="loading" @click="load(false)"><RefreshCw class="size-4" :class="loading ? 'animate-spin' : ''" />{{ t('Обновить') }}</Button><Button v-if="canConfigure" type="button" variant="ghost" size="sm" @click="emit('open-settings', 'channels')"><Settings class="size-4" />{{ t('Настройки каналов') }}</Button></div>
    </div>

    <div class="mb-4 flex gap-1 overflow-x-auto border-b pb-2" role="group" :aria-label="t('Статус обработки')">
      <Button
        v-for="item in statuses"
        :key="item.key"
        type="button"
        variant="ghost"
        size="sm"
        :selected="status === item.key"
        :aria-pressed="status === item.key"
        class="shrink-0 gap-2 text-sm focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
        :class="status === item.key ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
        @click="status = item.key"
      >
        {{ item.title }}
        <span class="rounded-full px-1.5 py-px text-xs tabular-nums" :class="item.key === 'needs_reply' && page && page.counts.needsReply > 0 ? 'bg-[var(--tone-danger-bg)] font-semibold text-[var(--tone-danger-fg)]' : 'bg-muted text-muted-foreground'">{{ page ? page.counts[item.counter] : '—' }}</span>
      </Button>
    </div>

    <div class="mb-3 flex flex-wrap items-center gap-1.5" :aria-label="t('Каналы связи')">
      <Button
        type="button"
        variant="outline"
        size="sm"
        :selected="channel === 'all'"
        :aria-pressed="channel === 'all'"
        class="rounded-full text-sm shadow-none"
        :class="channel === 'all' ? 'font-medium' : 'font-normal'"
        @click="selectChannel('all')"
      >{{ t('Все каналы') }}</Button>
      <Button
        v-for="item in COMMUNICATION_CHANNELS"
        :key="item.key"
        type="button"
        variant="outline"
        size="sm"
        :selected="channel === item.key"
        :aria-pressed="channel === item.key"
        class="rounded-full text-sm shadow-none"
        :class="channel === item.key ? 'font-medium' : 'font-normal'"
        :title="channelHint(item.key)"
        @click="selectChannel(item.key)"
      ><span class="size-1.5 rounded-full" :style="{ backgroundColor: item.color }" aria-hidden="true"></span>{{ t(item.label) }}<span class="text-xs tabular-nums text-muted-foreground">{{ page ? (page.counts.byChannel[item.key] ?? 0) : '—' }}</span><span class="size-2 rounded-full ring-2 ring-background" :class="channelDot(item.key)" data-channel-state aria-hidden="true"></span><span v-if="channelHint(item.key)" class="sr-only">{{ channelHint(item.key) }}</span></Button>
    </div>
    <p v-if="canConfigure && attention" class="-mt-1 mb-3 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" data-channel-attention>
      <span>{{ attention }}</span>
      <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-1 py-0.5 font-normal" @click="emit('open-settings', 'channels')">{{ t('Настроить →') }}</Button>
    </p>

    <Toolbar variant="plain" :aria-label="t('Фильтры журнала')" class="mb-4">
      <label class="relative min-w-48 flex-1"><span class="sr-only">{{ t('Поиск по клиенту, номеру или тексту') }}</span><Search class="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" /><Input v-model="searchInput" class="pl-9" :placeholder="t('Клиент, номер или текст')" /></label>
      <Select :model-value="response" @update:model-value="response = String($event ?? 'all')">
        <SelectTrigger :aria-label="t('Результат связи')" :class="selectTriggerClass"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{{ t('Любой результат') }}</SelectItem>
          <SelectItem value="answered">{{ t('Есть ответ') }}</SelectItem>
          <SelectItem value="unanswered">{{ t('Нет ответа') }}</SelectItem>
          <SelectItem value="unknown">{{ t('Результат неизвестен') }}</SelectItem>
          <SelectItem value="queued">{{ t('Ответ в очереди') }}</SelectItem>
          <SelectItem value="failed">{{ t('Ошибка отправки') }}</SelectItem>
        </SelectContent>
      </Select>
      <Select v-if="channel === 'phone'" :model-value="outcome" @update:model-value="outcome = String($event ?? 'all')">
        <SelectTrigger :aria-label="t('Результат звонка')" :class="selectTriggerClass"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{{ t('Все звонки') }}</SelectItem>
          <SelectItem value="missed">{{ t('Пропущенные') }}</SelectItem>
          <SelectItem value="answered">{{ t('Соединение установлено') }}</SelectItem>
          <SelectItem value="not_answered">{{ t('Не дозвонились') }}</SelectItem>
          <SelectItem value="unknown">{{ t('Результат неизвестен') }}</SelectItem>
        </SelectContent>
      </Select>
      <Select :model-value="direction" @update:model-value="direction = String($event ?? 'all')">
        <SelectTrigger :aria-label="t('Направление')" :class="selectTriggerClass"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{{ t('Все направления') }}</SelectItem>
          <SelectItem value="in">{{ t('Входящие') }}</SelectItem>
          <SelectItem value="out">{{ t('Исходящие') }}</SelectItem>
        </SelectContent>
      </Select>
      <Select :model-value="period" @update:model-value="period = String($event ?? 'all') as CommunicationPeriod">
        <SelectTrigger :aria-label="t('Период')" :class="selectTriggerClass"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem v-for="item in COMMUNICATION_PERIODS" :key="item.key" :value="item.key">{{ t(item.label) }}</SelectItem>
        </SelectContent>
      </Select>
      <template v-if="period === 'custom'">
        <label class="flex items-center gap-1.5 text-xs text-muted-foreground">{{ t('с') }}<Input v-model="from" type="date" :aria-label="t('Дата начала')" class="w-36 text-foreground" /></label>
        <label class="flex items-center gap-1.5 text-xs text-muted-foreground">{{ t('по') }}<Input v-model="to" type="date" :aria-label="t('Дата окончания')" class="w-36 text-foreground" /></label>
      </template>
      <Button v-if="hasFilters" type="button" variant="ghost" size="sm" class="h-9" @click="resetFilters">{{ t('Сбросить') }}</Button>
    </Toolbar>

    <Banner v-if="error" tone="danger" class="mb-4">
      {{ error }}
      <template #actions>
        <Button type="button" variant="outline" size="sm" :disabled="loading" @click="load(false)">{{ t('Повторить') }}</Button>
      </template>
    </Banner>

    <div class="overflow-hidden rounded-lg border bg-background" :aria-busy="loading">
      <div v-if="loading && !page" role="status" class="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" />{{ t('Загрузка журнала…') }}</div>
      <div v-else-if="page && !page.entries.length" class="flex min-h-48 flex-col items-center justify-center gap-3 px-5 py-8 text-center"><MessageSquare class="size-6 text-muted-foreground" /><p class="text-sm font-medium">{{ emptyTitle }}</p><Button v-if="hasFilters" type="button" variant="outline" size="sm" @click="resetFilters">{{ t('Сбросить фильтры') }}</Button></div>
      <template v-else-if="page">
        <div role="group" :aria-label="t('Обращения')">
          <section v-for="(group, index) in groups" :key="group.key" :aria-label="group.label">
            <h2 class="bg-muted/40 px-4 py-1.5 text-xs font-medium text-muted-foreground" :class="index ? 'border-y' : 'border-b'">{{ group.label }}</h2>
            <ul class="divide-y">
              <CommunicationRow
                v-for="entry in group.entries" :key="entry.actionId" :entry="entry" :busy="busyId != null" :show-processing="status === 'all'"
                @details="openDetail" @open-record="openRecord" @take="updateHandling($event, 'in_progress')" @handle="prepareHandling" @reopen="updateHandling($event, 'needs_reply')"
              />
            </ul>
          </section>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/20 px-4 py-3"><span class="text-xs tabular-nums text-muted-foreground">{{ rangeText }}</span><ButtonGroup :aria-label="t('Страницы журнала')"><Button type="button" variant="outline" size="sm" :disabled="loading || offset === 0" :aria-label="t('Предыдущая страница')" @click="paginate(-1)"><ChevronLeft class="size-4" />{{ t('Назад') }}</Button><Button type="button" variant="outline" size="sm" :disabled="loading || !hasNext" :aria-label="t('Следующая страница')" @click="paginate(1)">{{ t('Далее') }}<ChevronRight class="size-4" /></Button></ButtonGroup></div>
      </template>
      <div v-else-if="!loading" class="px-5 py-10 text-center text-sm text-muted-foreground">{{ t('Журнал не загружен.') }}</div>
    </div>

    <CommunicationDetail :open="detailOpen" :detail="detail" :loading="detailLoading" :error="detailError" :busy="busyId != null" @update:open="detailOpen = $event" @retry="detailId != null && loadDetail(detailId)" @open-record="openRecord" @take="updateHandling($event, 'in_progress')" @handle="prepareHandling" @reopen="updateHandling($event, 'needs_reply')" />
    <Dialog :open="handlingTarget != null" @update:open="(value) => { if (!value && busyId == null) handlingTarget = null; }">
      <DialogContent class="sm:max-w-lg"><DialogHeader><DialogTitle>{{ t('Результат обработки') }}</DialogTitle><DialogDescription>{{ t('Зафиксируйте, чем закончился контакт с клиентом.') }}</DialogDescription></DialogHeader>
        <form @submit.prevent="submitHandling"><label for="communication-handling-note" class="text-sm font-medium">{{ t('Что сделано') }}</label><Textarea id="communication-handling-note" v-model="handlingNote" :aria-label="t('Результат обработки')" class="mt-2 min-h-28" maxlength="2000" :placeholder="t('Например: перезвонили, клиент получил помощь')" :disabled="busyId != null" /><p v-if="handlingError" role="alert" class="mt-2 text-sm text-destructive">{{ handlingError }}</p></form>
        <DialogFooter><Button type="button" variant="ghost" size="default" :disabled="busyId != null" @click="handlingTarget = null">{{ t('Отмена') }}</Button><Button type="button" variant="default" size="default" :disabled="!handlingNote.trim() || busyId != null" @click="submitHandling"><Loader2 v-if="busyId != null" class="size-4 animate-spin" />{{ t('Сохранить результат') }}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>
