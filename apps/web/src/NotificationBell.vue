<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api, type Notification } from './api';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import NotificationSettings from './NotificationSettings.vue';
import {
  browserNotifyEnabled, createBrowserNotifier, refreshBrowserPermission,
} from './notifications/browser-notify-runtime';
import {
  CheckCheck, ArrowRight, GlassIcon, type GlassIconName,
} from '@/components/icons';
import { intlLocale, t } from '@/i18n';

export type NotificationScreen = 'bugs' | 'bug-mine' | 'requests' | 'mail' | 'my-mcp';

const props = withDefaults(defineProps<{
  /** Доступен ли пользователю раздел «Хроника» (иначе скрываем кнопку «Вся хроника»). */
  canChronicle?: boolean;
}>(), {
  canChronicle: true,
});

const emit = defineEmits<{
  (e: 'open', recordId: number): void;
  /**
   * Уведомление без записи (багрепорт, заявка на регистрацию, ошибка почты, ключ MCP) —
   * ведём туда, где его смотрят. Прежде клик по такому уведомлению не делал ничего:
   * панель оставалась открытой, и человек щёлкал по строке ещё раз.
   */
  (e: 'open-screen', screen: NotificationScreen): void;
  (e: 'open-all'): void;
}>();

const POLL_MS = 30_000;
/*
 * Опрос в фоновой вкладке — только если включены уведомления в браузере.
 *
 * Было: в фоне опрос останавливался, и уведомление «вам поставили задачу»
 * нельзя было показать именно тогда, когда оно нужнее всего — человек в
 * другом окне. Стало: с включённым тумблером опрашиваем и в фоне, но реже:
 * раз в минуту браузер всё равно не даст чаще (троттлинг таймеров фоновых
 * вкладок), а сервер не получает лишних запросов от выключивших.
 */
const POLL_HIDDEN_MS = 60_000;
/*
 * Список уведомлений грузится порциями.
 *
 * Бейдж показывал 44, а в панели было ровно 30 строк — без пояснения это
 * читалось как потеря уведомлений. Показываем, сколько ещё осталось, и даём
 * дочитать.
 */
const FETCH_LIMIT = 30;
const fetchLimit = ref(FETCH_LIMIT);

const items = ref<Notification[]>([]);
const unread = ref(0);
const open = ref(false);
// Вкладка поповера: список уведомлений или сводка+настройки.
type Tab = 'list' | 'settings';
const TAB_OPTIONS = computed<readonly SegmentedOption<Tab>[]>(() => [
  { value: 'list', label: t('Уведомления') },
  { value: 'settings', label: t('Настройки') },
]);
const tab = ref<Tab>('list');
let pollTimer: ReturnType<typeof setInterval> | null = null;

// Стеклянный значок G1 по типу уведомления.
const GLASS_BY_TYPE: Readonly<Record<string, GlassIconName>> = {
  assigned: 'users',
  comment: 'comment',
  mention: 'comment',
  status: 'tasks',
  email: 'mail',
  mail: 'mail',
  mail_sync_failed: 'mail',
  signup_request: 'users',
  bug_report: 'bug',
  bug_comment: 'bug',
  bug_fixed: 'tasks',
  ticket_new: 'inbox',
  client_message: 'comment',
  sla: 'history',
  sla_breached: 'flame',
  sla_escalation: 'flame',
  sla_warning: 'alarm',
  api_key: 'key',
  contract_renewal: 'docs',
  deal_stagnation: 'sales',
  product_release: 'sparkles',
  dev_fix_released: 'circle-check',
  kb_ack_requested: 'docs',
  kb_article_outdated: 'docs',
  kb_review_due: 'docs',
  kb_article_requested: 'docs',
  workflow: 'settings',
  task_returned: 'rotate-ccw',
  blocker_resolved: 'lock-open',
  decision_needed: 'circle-check',
  pipeline_failed: 'alert',
  release_at_risk: 'flame',
};
function typeGlass(type: string): GlassIconName {
  return GLASS_BY_TYPE[type] ?? 'bell';
}

// ─── Группировка по дате: «Сегодня» / «Вчера» / «Ранее» ──────────────────────
type GroupKey = 'today' | 'yesterday' | 'earlier';
interface NotificationGroup {
  key: GroupKey;
  label: string;
  items: Notification[];
}
const GROUP_LABEL = computed<Record<GroupKey, string>>(() => ({
  today: t('Сегодня'),
  yesterday: t('Вчера'),
  earlier: t('Ранее'),
}));
const DAY_MS = 86_400_000;

/** Начало текущих суток в локальном времени (мс). */
function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Куда отнести уведомление по его createdAt (границы — начало суток локально). */
function groupOf(iso: string, todayStart: number): GroupKey {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return 'earlier';
  if (ts >= todayStart) return 'today';
  if (ts >= todayStart - DAY_MS) return 'yesterday';
  return 'earlier';
}

// items уже отсортированы по убыванию (свежие сверху) — порядок секций сохраняем.
const groups = computed<NotificationGroup[]>(() => {
  const todayStart = startOfToday();
  const buckets: Record<GroupKey, Notification[]> = { today: [], yesterday: [], earlier: [] };
  for (const n of items.value) buckets[groupOf(n.createdAt, todayStart)].push(n);
  const order: GroupKey[] = ['today', 'yesterday', 'earlier'];
  return order
    .filter((k) => buckets[k].length > 0)
    .map((k) => ({ key: k, label: GROUP_LABEL.value[k], items: buckets[k] }));
});

// Относительное время с учётом активной локали («5 мин назад» / «5 minutes ago»), иначе дата/время.
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diffSec = Math.round((then - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const loc = intlLocale();
  const rtf = new Intl.RelativeTimeFormat(loc, { numeric: 'auto' });
  if (abs < 60) return rtf.format(Math.round(diffSec / 1), 'second');
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diffSec / 3600), 'hour');
  if (abs < 604_800) return rtf.format(Math.round(diffSec / 86_400), 'day');
  return new Date(iso).toLocaleString(loc, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

// Звук при новом уведомлении: упоминание, назначенная задача, изменение по
// твоей задаче — всё это приходит сюда, и рост непрочитанных значит «что-то
// произошло». Первый опрос после загрузки не озвучиваем — иначе каждый вход
// в систему звенел бы старыми уведомлениями.
let knownUnread: number | null = null;
const chime = typeof Audio !== 'undefined' ? new Audio('/sounds/notify.mp3') : null;
if (chime) chime.volume = 0.5;

function maybeChime(next: number, alreadySounded: boolean): void {
  const prev = knownUnread;
  knownUnread = next;
  // Уведомление в браузере уже сыграло свой сигнал — второй звук поверх лишний.
  if (prev === null || next <= prev || alreadySounded) return;
  // Браузер может запретить звук до первого клика по странице — это не ошибка.
  chime?.play().catch(() => undefined);
}

// «Баг устранён» показываем не только строкой в колокольчике, а всплывающим
// тостом снизу справа (как «Вышло обновление AVATEAM») — репортёр должен
// заметить и перепроверить. Показываем каждое такое уведомление один раз.
const toastedBugFixes = new Set<number>();

function toastBugFixes(list: Notification[]): void {
  for (const n of list) {
    // Непрочитанное = репортёр ещё не видел; после тоста помечаем прочитанным,
    // чтобы то же сообщение не всплывало в каждой вкладке заново.
    if (n.type !== 'bug_fixed' || n.read || toastedBugFixes.has(n.id)) continue;
    toastedBugFixes.add(n.id);
    toast.success(n.text, {
      duration: 30_000,
      action: { label: t('Обновить'), onClick: () => window.location.reload() },
    });
    void markRead([n.id]);
  }
}

// Новые назначения — системным уведомлением браузера (жучок №77). Клик по
// нему идёт тем же путём, что клик по строке колокольчика.
const browserNotifier = createBrowserNotifier({
  openRecord: (recordId, ids) => {
    void markRead(ids);
    emit('open', recordId);
  },
});

async function load(): Promise<void> {
  try {
    const res = await api.notifications(fetchLimit.value, browserNotifyEnabled.value);
    items.value = res.items;
    unread.value = res.unread;
    const sounded = browserNotifier.handle(res.items, res.browserItems);
    maybeChime(res.unread, sounded);
    toastBugFixes(res.items);
  } catch {
    // Тихо: колокольчик не должен ломать шапку при недоступном бэке.
  }
}

async function markAllRead(): Promise<void> {
  if (!unread.value) return;
  try {
    await api.markNotificationsRead();
    items.value = items.value.map((n) => ({ ...n, read: true }));
    unread.value = 0;
  } catch {
    // Игнорируем — при следующем поллинге состояние подтянется.
  }
}

async function markRead(ids: number[]): Promise<void> {
  if (!ids.length) return;
  try {
    await api.markNotificationsRead(ids);
    const set = new Set(ids);
    // Сколько из отмеченных ДЕЙСТВИТЕЛЬНО были непрочитанными: повторный клик
    // по уже прочитанному уведомлению не должен уменьшать счётчик.
    const became = items.value.filter((n) => set.has(n.id) && !n.read).length;
    items.value = items.value.map((n) => (set.has(n.id) ? { ...n, read: true } : n));
    // Уменьшаем СЕРВЕРНЫЙ счётчик, а не пересчитываем его по загруженным.
    // Пересчёт по окну (FETCH_LIMIT = 30) ронял бейдж до числа непрочитанных
    // внутри окна: при 45 непрочитанных один клик показывал бы 29.
    unread.value = Math.max(0, unread.value - became);
  } catch {
    // Игнорируем — при следующем поллинге состояние подтянется.
  }
}

/** Экран, на котором смотрят уведомление без записи. */
function screenFor(type: string): NotificationScreen | null {
  if (type === 'bug_report') return 'bugs';
  // bug_fixed и bug_comment приходят и обычным сотрудникам: для них
  // App откроет окно «Мои репорты», а для админов — вкладку багов в админке.
  if (type === 'bug_fixed' || type === 'bug_comment') return 'bug-mine';
  if (type === 'signup_request') return 'requests';
  if (type === 'mail_sync_failed') return 'mail';
  if (type === 'api_key') return 'my-mcp';
  return null;
}

function onItemClick(n: Notification): void {
  if (!n.read) void markRead([n.id]);
  if (n.recordId != null) {
    emit('open', n.recordId);
    open.value = false;
    return;
  }
  const screen = screenFor(n.type);
  if (screen) {
    emit('open-screen', screen);
    open.value = false;
  }
}

function onOpenChange(v: boolean): void {
  open.value = v;
  if (v) {
    tab.value = 'list';
    void load();
  }
}

// Сводка вернула актуальное число непрочитанных — синхронизируем бейдж.
function onDigestUnread(total: number): void {
  unread.value = total;
}

// Переход в раздел «Хроника»: эмитим событие, App навесит навигацию, поповер закрываем.
function onOpenAll(): void {
  emit('open-all');
  open.value = false;
}

const badgeLabel = computed(() => (unread.value > 99 ? '99+' : String(unread.value)));

/** Сколько уведомлений ещё не показано в панели (0 — показаны все). */
const notShown = computed(() => Math.max(0, unread.value - items.value.filter((n) => !n.read).length));

async function loadMore(): Promise<void> {
  fetchLimit.value = Math.min(200, fetchLimit.value + FETCH_LIMIT);
  await load();
}

/**
 * Опрос уведомлений идёт, только пока вкладка на виду.
 *
 * Раньше он стучал каждые 30 секунд круглосуточно: вкладка, открытая на ночь,
 * делала больше тысячи запросов впустую — расход батареи у человека и лишняя
 * работа сервера. Возвращаясь на вкладку, читаем сразу: ждать 30 секунд, чтобы
 * увидеть накопившееся, неправильно.
 */
function startPolling(ms = POLL_MS): void {
  if (pollTimer) return;
  pollTimer = setInterval(() => void load(), ms);
}

function stopPolling(): void {
  if (!pollTimer) return;
  clearInterval(pollTimer);
  pollTimer = null;
}

function onVisibility(): void {
  stopPolling();
  if (document.visibilityState === 'visible') {
    // Разрешение могли отозвать в настройках сайта, пока вкладка была в фоне.
    refreshBrowserPermission();
    void load();
    startPolling();
  } else if (browserNotifyEnabled.value) {
    startPolling(POLL_HIDDEN_MS);
  }
}

onMounted(() => {
  void load();
  startPolling();
  document.addEventListener('visibilitychange', onVisibility);
});
onUnmounted(() => {
  stopPolling();
  document.removeEventListener('visibilitychange', onVisibility);
});

defineExpose({
  close: () => { open.value = false; },
});
</script>

<template>
  <Popover :open="open" @update:open="onOpenChange">
    <PopoverTrigger as-child>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        class="relative shrink-0 motion-safe:hover:scale-[1.04] motion-safe:active:scale-[0.97]"
        :title="unread > 0 ? t('Уведомлений: {v0}', { v0: unread }) : t('Уведомления')"
        :aria-label="t('Уведомления')"
      >
        <GlassIcon name="bell" :size="22" />
        <span
          v-if="unread > 0"
          class="pointer-events-none absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-xs font-semibold leading-none tabular-nums text-destructive-foreground ring-2 ring-sidebar"
        >{{ badgeLabel }}</span>
        <!-- визуально скрытый live-регион: озвучивает изменение числа непрочитанных -->
        <span class="sr-only" aria-live="polite">
          {{ unread > 0 ? t('Непрочитанных уведомлений: {v0}', { v0: unread }) : t('Нет непрочитанных уведомлений') }}
        </span>
      </Button>
    </PopoverTrigger>

    <PopoverContent
      align="end"
      :class="tab === 'settings' ? 'w-[min(28rem,calc(100vw-1rem))] overflow-hidden p-0' : 'w-[min(25rem,calc(100vw-1rem))] overflow-hidden p-0'"
    >
      <div aria-hidden="true" class="notif-brand-edge h-[2px] w-full" />
      <div class="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <SegmentedControl
          v-model="tab"
          :options="TAB_OPTIONS"
          mode="tab"
          size="xs"
          :aria-label="t('Раздел уведомлений')"
        />
        <Button
          v-if="tab === 'list'"
          type="button"
          variant="ghost"
          size="xs"
          class="h-6 gap-1 px-1.5 text-xs text-primary hover:bg-primary/10 hover:text-primary [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="unread === 0"
          @click="markAllRead"
        >
          <CheckCheck class="size-3.5" /> {{ t('Прочитать все') }} </Button>
      </div>

      <!-- Вкладка «Настройки»: сводка (дайджест) + мьют типов + тумблер дайджеста -->
      <div v-if="tab === 'settings'" class="max-h-96 overflow-y-auto">
        <NotificationSettings @unread="onDigestUnread" />
      </div>

      <div v-show="tab === 'list'" class="max-h-96 overflow-y-auto">
        <template v-for="g in groups" :key="g.key">
          <div
            class="border-b bg-muted/40 px-3 py-1.5 text-xs font-medium text-muted-foreground"
          >{{ g.label }}</div>
          <Button
            v-for="n in g.items" :key="n.id"
            type="button"
            variant="ghost"
            size="sm"
            class="flex h-auto w-full items-start justify-start gap-2.5 whitespace-normal rounded-none border-0 border-b border-border px-3 py-2.5 text-left font-normal hover:bg-row-hover focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
            :class="!n.read ? 'bg-primary/5' : ''"
            @click="onItemClick(n)"
          >
            <GlassIcon :name="typeGlass(n.type)" :size="24" class="mt-0.5" />
            <span class="min-w-0 flex-1">
              <span class="block text-sm leading-snug text-foreground">{{ n.text }}</span>
              <span v-if="n.recordTitle" class="mt-0.5 block truncate text-xs text-muted-foreground">{{ n.recordTitle }}</span>
              <span class="mt-0.5 block text-xs text-muted-foreground/80">{{ relativeTime(n.createdAt) }}</span>
            </span>
            <span v-if="!n.read" class="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-hidden="true"></span>
          </Button>
        </template>

        <div v-if="!items.length" class="px-3 py-10 text-center text-sm text-muted-foreground"> {{ t('Нет уведомлений') }} </div>
        <!-- Панель показывает часть уведомлений: без этой строки бейдж «44»
             рядом с тридцатью строками читался как потеря. -->
        <div v-if="notShown > 0" class="border-t px-3 py-2 text-center">
          <Button
            type="button"
            variant="link"
            size="xs"
            class="h-auto p-0 text-xs font-normal"
            @click="loadMore"
          >{{ t('Показать ещё — не показано') }} {{ notShown }}</Button>
        </div>
      </div>

      <div v-if="tab === 'list' && props.canChronicle" class="sticky bottom-0 border-t bg-popover">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="h-auto w-full justify-center gap-1.5 rounded-none border-0 px-3 py-2.5 text-sm font-medium text-primary hover:bg-primary/10 hover:text-primary focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
          @click="onOpenAll"
        >
          <GlassIcon name="history" :size="18" /> {{ t('Вся хроника') }} <ArrowRight class="size-4" />
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>

<style>
.notif-brand-edge {
  background: var(--v5b-gradient);
  opacity: var(--v5b-edge-opacity);
}
html.hc .notif-brand-edge {
  background: var(--foreground);
  opacity: 1;
}
</style>
