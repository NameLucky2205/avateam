<script setup lang="ts">
// Сводка (дайджест) + настройки уведомлений для поповера колокольчика.
// Грузит текущие prefs и digest при монтировании (компонент монтируется лениво —
// только при открытии вкладки, см. NotificationBell). Иммутабельность: состояние
// собираем в новые массивы/объекты, мутаций нет — изменения уходят на бэк патчем.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { DEV_NOTIFICATION_TYPES } from '@avateam/shared';
import {
  api,
  type NotificationDigest,
  type NotificationDigestGroup,
  type NotificationPrefs, type NotificationPrefsPatch as SettingsPatch,
  type NotificationChannelSelection, type NotificationEmailStatus,
} from './api';
import {
  Loader2, Check, X, GlassIcon, type GlassIconName,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { confirmAction } from '@/lib/action-help';
import BrowserNotifySection from './notifications/BrowserNotifySection.vue';
import { BROWSER_NOTIFY_TYPES } from './notifications/browser-notify';
import { intlLocale, t as tr } from '@/i18n';

const emit = defineEmits<{
  // Сообщаем родителю актуальное число непрочитанных (для синхронизации бейджа).
  (e: 'unread', total: number): void;
}>();

// Известные типы уведомлений с человеко-читаемыми RU-подписями.
// Порядок задаёт раскладку списка мьюта; типы из digest, которых тут нет,
// добавляются динамически (см. muteRows).
interface NotificationTypeMeta { type: string; label: string }
const KNOWN_TYPES = computed<NotificationTypeMeta[]>(() => [
  { type: 'status', label: tr('Смена статуса') },
  { type: 'comment', label: tr('Комментарий') },
  { type: 'sla', label: tr('Просрочка SLA') },
  { type: 'email', label: tr('Письмо') },
  { type: 'reminder', label: tr('Напоминание') },
  { type: 'mention', label: tr('Упоминание') },
  // Эти типы сервер шлёт давно, а в списке мьюта их не было: строка появлялась
  // только после того, как уведомление такого типа уже пришло, — то есть
  // отписаться заранее было нельзя.
  { type: 'assigned', label: tr('Назначили исполнителем') },
  { type: 'ticket_new', label: tr('Новое обращение в очереди') },
  { type: 'client_message', label: tr('Клиент написал в обращение') },
  { type: 'bug_report', label: tr('Новый баг-репорт') },
  { type: 'bug_fixed', label: tr('Баг-репорт исправлен') },
  // Сервер шлёт и эти типы, а подписи не было: в настройках стояло сырое
  // «Bug comment» (жучок №174).
  { type: 'bug_comment', label: tr('Комментарий к баг-репорту') },
  { type: 'mail_sync_failed', label: tr('Почта не синхронизируется') },
  { type: 'signup_request', label: tr('Заявка на регистрацию') },
  { type: 'api_key', label: tr('Истекает ключ MCP') },
  { type: 'contract_renewal', label: tr('Пора продлить договор') },
  { type: 'deal_stagnation', label: tr('Сделка без движения') },
  { type: 'kb_ack_requested', label: tr('Ознакомление со статьёй БЗ') },
  { type: 'kb_review_due', label: tr('Проверка статьи БЗ') },
  { type: 'kb_article_requested', label: tr('Запрос статьи в БЗ') },
  { type: 'kb_article_outdated', label: tr('Статья БЗ устарела') },
  ...DEV_NOTIFICATION_TYPES.map((item) => ({ type: item.type, label: tr(item.label) })),
]);
// Дополнительные типы уведомлений, приходящие с сервера в сводке/истории,
// без дублирования строк в базовом перечне KNOWN_TYPES.
const EXTRA_LABELS = computed<Readonly<Record<string, string>>>(() => ({
  sla_breached: tr('Просрочка SLA'),
  sla_escalation: tr('Просрочка SLA'),
  sla_warning: tr('Приближается срок SLA'),
  mail: tr('Письмо'),
  product_release: tr('Выход релиза'),
  dev_fix_released: tr('Исправление в релизе'),
  workflow: tr('Сценарий автоматизации'),
}));
const LABEL_BY_TYPE = computed<Record<string, string>>(() => ({
  ...EXTRA_LABELS.value,
  ...Object.fromEntries(KNOWN_TYPES.value.map((t) => [t.type, t.label])),
}));
/**
 * Название типа события для человека.
 *
 * Неизвестный тип показывался сырым ключом — «bug_report» прямо в списке
 * настроек. Ключи приходят с сервера и появляются раньше, чем строка в этом
 * файле; пока её нет, хотя бы приводим ключ к читаемому виду.
 */
function labelOf(type: string): string {
  const known = LABEL_BY_TYPE.value[type];
  if (known) return known;
  const words = type.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : type;
}

const GLASS_BY_TYPE: Readonly<Record<string, GlassIconName>> = {
  status: 'tasks',
  comment: 'comment',
  sla: 'history',
  sla_breached: 'flame',
  sla_escalation: 'flame',
  sla_warning: 'alarm',
  email: 'mail',
  mail: 'mail',
  mail_sync_failed: 'mail',
  reminder: 'bell',
  mention: 'comment',
  assigned: 'users',
  signup_request: 'users',
  ticket_new: 'inbox',
  client_message: 'comment',
  bug_report: 'bug',
  bug_comment: 'bug',
  bug_fixed: 'tasks',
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
function glassOf(type: string): GlassIconName {
  return GLASS_BY_TYPE[type] ?? 'bell';
}

const loading = ref(true);
const preferencesReady = ref(false);
const saving = ref(false);
const errorMsg = ref('');
const digest = ref<NotificationDigest>({ groups: [], total: 0 });
const mutedTypes = ref<string[]>([]);
const digestEnabled = ref(true);
const extraTypes = ref<string[]>([]); // типы, встреченные в digest сверх известных
type Channel = keyof NotificationChannelSelection;
const channelOptions = computed(() => [
  { key: 'inApp', label: tr('В приложении') }, { key: 'email', label: tr('Почта') },
  { key: 'browser', label: tr('Браузер') }, { key: 'telegram', label: 'Telegram' },
] as const);
const channels = ref<Record<string, NotificationChannelSelection>>({});
const emailStatus = ref<NotificationEmailStatus>('unavailable');
const emailBusy = ref(false);
const emailError = ref('');
const emailCode = ref('');
async function confirmEmail(request: boolean): Promise<void> {
  if (emailBusy.value || saving.value) return;
  emailBusy.value = true;
  emailError.value = '';
  try {
    if (request) {
      await api.requestNotificationEmailCode();
      emailStatus.value = 'pending';
    } else {
      await api.verifyNotificationEmail(emailCode.value.trim());
      emailCode.value = '';
      await load();
    }
  } catch (e) {
    emailError.value = e instanceof Error ? e.message : tr('Не удалось подтвердить адрес');
  } finally { emailBusy.value = false; }
}

const digestTime = ref('09:00');
const digestDays = ref<number[]>([1, 2, 3, 4, 5]);
const weekdays = computed(() => [tr('Пн'), tr('Вт'), tr('Ср'), tr('Чт'), tr('Пт'), tr('Сб'), tr('Вс')]);
const frequency = ref('custom');
function chooseFrequency(mode: string): void {
  frequency.value = mode;
  if (mode === 'daily') digestDays.value = [1, 2, 3, 4, 5, 6, 7];
  else if (mode === 'weekly') digestDays.value = [digestDays.value[0] ?? 1];
}
function applyPreferences(prefs: NotificationPrefs): void {
  emailStatus.value = prefs.emailStatus ?? 'unavailable';
  mutedTypes.value = [...prefs.mutedTypes];
  digestEnabled.value = prefs.digestEnabled;
  channels.value = prefs.channels ?? {};
  digestTime.value = prefs.digestTime ?? '09:00';
  digestDays.value = prefs.digestDays ?? [1, 2, 3, 4, 5];
  frequency.value = digestDays.value.length === 7 ? 'daily' : digestDays.value.length === 1 ? 'weekly' : 'custom';
}
function channelEnabled(type: string, channel: Channel): boolean {
  if (mutedTypes.value.includes(type)) return false;
  const row = channels.value[type];
  if (channel === 'email') return row?.email === true;
  if (channel === 'browser') return row?.browser ?? (BROWSER_NOTIFY_TYPES.has(type) && row?.inApp !== false);
  return row?.[channel] ?? true;
}
async function toggleChannel(type: string, channel: Channel, enabled: boolean): Promise<void> {
  if (channel === 'email' && enabled && emailStatus.value !== 'verified') return;
  const next = { ...channels.value, [type]: {
    inApp: channelEnabled(type, 'inApp'), telegram: channelEnabled(type, 'telegram'),
    browser: channelEnabled(type, 'browser'),
    email: channelEnabled(type, 'email'),
    [channel]: enabled,
  } };
  const muted = mutedTypes.value.filter((value) => value !== type);
  await persist({ channels: next, mutedTypes: muted }, () => { channels.value = next; mutedTypes.value = muted; });
}
async function saveSchedule(): Promise<void> {
  if (!digestDays.value.length) { errorMsg.value = tr('Выберите хотя бы один день сводки'); return; }
  if (!digestTime.value) { errorMsg.value = tr('Укажите время сводки'); return; }
  await persist({ digestTime: digestTime.value, digestDays: [...digestDays.value] }, () => {});
}
function toggleDigestDay(day: number): void {
  if (frequency.value === 'weekly') { digestDays.value = [day]; return; }
  digestDays.value = digestDays.value.includes(day) ? digestDays.value.filter((value) => value !== day) : [...digestDays.value, day].sort();
}

// Строки переключателей мьюта: известные типы + динамически встреченные.
interface MuteRow { type: string; label: string; muted: boolean }
const muteRows = computed<MuteRow[]>(() => {
  const seen = new Set(KNOWN_TYPES.value.map((t) => t.type));
  const rows: MuteRow[] = KNOWN_TYPES.value.map((t) => ({
    type: t.type,
    label: t.label,
    muted: mutedTypes.value.includes(t.type),
  }));
  for (const type of extraTypes.value) {
    if (seen.has(type)) continue;
    seen.add(type);
    rows.push({ type, label: labelOf(type), muted: mutedTypes.value.includes(type) });
  }
  return rows;
});

// Группы дайджеста с подписями и относительным временем.
interface DigestRow extends NotificationDigestGroup { label: string }
const digestRows = computed<DigestRow[]>(() =>
  digest.value.groups.map((g) => ({ ...g, label: labelOf(g.type) })),
);

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diffSec = Math.round((then - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const loc = intlLocale();
  const rtf = new Intl.RelativeTimeFormat(loc, { numeric: 'auto' });
  if (abs < 60) return rtf.format(diffSec, 'second');
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diffSec / 3600), 'hour');
  if (abs < 604_800) return rtf.format(Math.round(diffSec / 86_400), 'day');
  return new Date(iso).toLocaleString(loc, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

async function load(): Promise<void> {
  loading.value = true;
  preferencesReady.value = false;
  errorMsg.value = '';
  try {
    const [d, prefs] = await Promise.all([api.notificationDigest(), api.notificationPrefs()]);
    digest.value = d;
    applyPreferences(prefs);
    // Типы из дайджеста, которых нет в известном списке, — показать в мьюте.
    const known = new Set(KNOWN_TYPES.value.map((t) => t.type));
    extraTypes.value = [...new Set([...d.groups.map(g => g.type), ...prefs.mutedTypes, ...Object.keys(prefs.channels ?? {})])]
      .filter(type => !known.has(type));
    preferencesReady.value = true;
    emit('unread', d.total);
  } catch (err: unknown) {
    errorMsg.value = err instanceof Error ? err.message : tr('Не удалось загрузить настройки');
  } finally {
    loading.value = false;
  }
}

// Тумблер мьюта типа: true = получать, false = замьючено. Иммутабельно
// пересобираем mutedTypes и отправляем патч; при ошибке — откатываем.
async function toggleDigest(enabled: boolean): Promise<void> {
  await persist({ digestEnabled: enabled }, () => { digestEnabled.value = enabled; });
}

/**
 * Нажатие во время сохранения не теряется.
 *
 * Прежде второй щелчок по тумблеру просто отбрасывался: переключатель в
 * интерфейсе успевал перещёлкнуться, а на сервер уходило только первое
 * состояние — и через мгновение тумблер сам возвращался обратно ответом
 * сервера. Выглядело как «настройка не сохраняется». Копим намерение и
 * дописываем его сразу после текущего сохранения: побеждает последнее нажатие.
 */
let pendingPatch: SettingsPatch | null = null;

// Сохранить патч, оптимистично применив apply(); при ошибке откатываем перезагрузкой.
async function persist(
  patch: SettingsPatch,
  apply: () => void,
): Promise<void> {
  // Патч каналов заменяет матрицу целиком. При сбое загрузки отправлять
  // начальные значения нельзя, даже если на сервере уже есть подписки.
  if (!preferencesReady.value) return;
  apply();
  if (saving.value) {
    pendingPatch = { ...(pendingPatch ?? {}), ...patch };
    return;
  }
  saving.value = true;
  errorMsg.value = '';
  try {
    const prefs: NotificationPrefs = await api.saveNotificationPrefs(patch);
    // Ответ сервера применяем только если ничего не ждёт очереди: иначе он
    // затрёт то, что человек уже нажал, пока шёл запрос.
    if (!pendingPatch) {
      applyPreferences(prefs);
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : tr('Не удалось сохранить');
    pendingPatch = null;
    await load();
    errorMsg.value ||= message;
  } finally {
    saving.value = false;
    const next = pendingPatch;
    pendingPatch = null;
    if (next) await persist(next, () => {});
  }
}

// ─── Telegram: привязка чата кодом ────────────────────────────────────────
// Бот не умеет обратный колбэк (нет OAuth), поэтому подтверждение приходит
// асинхронно — от вебхука Telegram, когда пользователь пришлёт код в чат.
// Пока код показан, коротко поллим статус — привязка обычно занимает секунды.
const TELEGRAM_POLL_MS = 3000;
const telegramLinked = ref(false);
const telegramLoading = ref(true);
const telegramCode = ref<string | null>(null);
const telegramExpiresAt = ref<string | null>(null);
const telegramBusy = ref(false);
const telegramError = ref('');
let telegramPollTimer: ReturnType<typeof setInterval> | null = null;

function stopTelegramPoll(): void {
  if (telegramPollTimer) { clearInterval(telegramPollTimer); telegramPollTimer = null; }
}

async function loadTelegramStatus(): Promise<void> {
  try {
    const status = await api.telegramStatus();
    telegramLinked.value = status.linked;
    if (status.linked) { telegramCode.value = null; stopTelegramPoll(); }
  } catch {
    // статус Telegram не критичен для остального экрана — молча оставляем как было
  } finally {
    telegramLoading.value = false;
  }
}

async function requestTelegramCode(): Promise<void> {
  if (telegramBusy.value) return;
  telegramBusy.value = true;
  telegramError.value = '';
  try {
    const { code, expiresAt } = await api.createTelegramLinkCode();
    telegramCode.value = code;
    telegramExpiresAt.value = expiresAt;
    stopTelegramPoll();
    telegramPollTimer = setInterval(() => void loadTelegramStatus(), TELEGRAM_POLL_MS);
  } catch (err: unknown) {
    telegramError.value = err instanceof Error ? err.message : tr('Не удалось получить код');
  } finally {
    telegramBusy.value = false;
  }
}

function cancelTelegramCode(): void {
  telegramCode.value = null;
  stopTelegramPoll();
}

async function unlinkTelegramChat(): Promise<void> {
  if (telegramBusy.value) return;
  const confirmed = await confirmAction(
    tr('Отвязать Telegram от уведомлений?'),
    {
      effect: tr('Уведомления и сводка (дайджест) перестанут приходить в ваш чат Telegram.'),
      scope: tr('Только привязка вашего чата Telegram. Остальные каналы уведомлений не меняются.'),
      undo: tr('Привязать Telegram можно снова в любой момент через одноразовый код.'),
    },
    { confirmLabel: tr('Отвязать'), destructive: true },
  );
  if (!confirmed) return;
  telegramBusy.value = true;
  telegramError.value = '';
  try {
    await api.unlinkTelegram();
    telegramLinked.value = false;
  } catch (err: unknown) {
    telegramError.value = err instanceof Error ? err.message : tr('Не удалось отвязать');
  } finally {
    telegramBusy.value = false;
  }
}

onMounted(() => {
  void load();
  void loadTelegramStatus();
});
onBeforeUnmount(stopTelegramPoll);
defineExpose({ reload: load });
</script>

<template>
  <div class="flex flex-col">
    <div v-if="loading" class="flex items-center justify-center gap-2 px-3 py-10 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ tr('Загрузка…') }} </div>

    <div v-else-if="!preferencesReady" class="space-y-2 px-3 py-4 text-sm">
      <p role="alert" class="text-destructive">{{ errorMsg }}</p>
      <Button type="button" variant="outline" size="sm" @click="load">{{ tr('Повторить загрузку') }}</Button>
    </div>

    <template v-else>
      <p
        v-if="errorMsg"
        role="alert"
        class="border-b border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-fg)]"
      >{{ errorMsg }}</p>

      <!-- ─── Сводка (дайджест) ─────────────────────────────────────────── -->
      <section class="border-b px-3 py-2.5">
        <div class="flex items-baseline justify-between">
          <span class="text-xs font-medium text-muted-foreground">{{ tr('Сводка') }}</span>
          <span class="text-xs text-muted-foreground">{{ tr('Непрочитано:') }} <b class="tabular-nums text-foreground">{{ digest.total }}</b></span>
        </div>

        <ul v-if="digestRows.length" class="mt-2 space-y-1">
          <li
            v-for="g in digestRows" :key="g.type"
            class="flex items-center gap-2.5 rounded-md px-1 py-1"
          >
            <GlassIcon :name="glassOf(g.type)" :size="22" />
            <span class="min-w-0 flex-1 truncate text-sm text-foreground">{{ g.label }}</span>
            <span class="text-xs text-muted-foreground">{{ relativeTime(g.lastAt) }}</span>
            <span class="ml-1 grid min-w-[20px] place-items-center rounded-full bg-primary/10 px-1.5 text-xs font-semibold tabular-nums text-primary">{{ g.count }}</span>
          </li>
        </ul>
        <p v-else class="mt-2 text-sm text-muted-foreground">{{ tr('Непрочитанных уведомлений нет') }}</p>
      </section>

      <!-- ─── Настройки: получать/замьютить по типам ─────────────────────── -->
      <section class="px-3 py-2.5">
        <div class="overflow-x-auto">
          <table class="w-full text-xs">
            <caption class="sr-only">{{ tr('Каналы уведомлений по событиям') }}</caption>
            <thead class="sticky top-0 z-10 bg-card text-muted-foreground">
              <tr class="border-b border-border">
                <th scope="col" class="min-w-28 py-1.5 text-left font-medium">{{ tr('Событие') }}</th>
                <th v-for="channel in channelOptions" :key="channel.key" scope="col" class="max-w-24 px-1 py-1.5 text-center font-medium">{{ channel.label }}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              <tr v-for="r in muteRows" :key="r.type">
                <th scope="row" class="py-2 pr-2 text-left font-normal">
                  <span class="flex items-center gap-1.5">
                    <GlassIcon :name="glassOf(r.type)" :size="20" />
                    {{ r.label }}
                  </span>
                </th>
                <td v-for="channel in channelOptions" :key="channel.key" class="text-center">
                  <div class="mx-auto grid min-h-8 min-w-8 place-items-center">
                    <Checkbox
                      :model-value="channelEnabled(r.type, channel.key)"
                      :disabled="saving || emailBusy || (channel.key === 'email' && emailStatus !== 'verified' && !channelEnabled(r.type, 'email'))"
                      :aria-label="r.label + ' — ' + channel.label"
                      @update:model-value="(val) => toggleChannel(r.type, channel.key, val === true)"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="mt-3 space-y-2 border-t pt-3 text-xs">
          <p v-if="emailStatus === 'unavailable'">{{ tr('Отправка почты не настроена. Обратитесь к администратору.') }}</p>
          <p v-else-if="emailStatus === 'missing'">{{ tr('Чтобы получать уведомления на почту, укажите свой адрес в профиле.') }}</p>
          <p v-else-if="emailStatus === 'verified'">{{ tr('Почта подтверждена. По выбранным событиям придёт общее письмо без текста задач, не чаще раза в 15 минут.') }}</p>
          <template v-else>
            <p>{{ tr('Подтвердите адрес из вашего профиля, затем выберите события для почты.') }}</p>
            <div v-if="emailStatus === 'pending'" class="flex flex-wrap items-center gap-2">
              <input v-model="emailCode" type="text" autocomplete="one-time-code" :aria-label="tr('Код из письма')"
                :placeholder="tr('Код из письма')" class="min-w-0 rounded border bg-background px-2 py-1.5" />
              <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-0 text-xs font-normal" :disabled="emailBusy || !emailCode.trim()"
                @click="confirmEmail(false)">{{ tr('Подтвердить адрес') }}</Button>
              <p>{{ tr('Код действует 15 минут. После этого можно запросить новый.') }}</p>
            </div>
            <Button type="button" variant="link" size="xs" :disabled="emailBusy || saving" class="h-auto min-h-6 px-0 text-xs font-normal"
              @click="confirmEmail(true)">{{ emailStatus === 'pending' ? tr('Запросить новый код') : tr('Отправить код на почту') }}</Button>
          </template>
          <p v-if="emailStatus !== 'verified' && muteRows.some(row => channelEnabled(row.type, 'email'))"> {{ tr('Почтовые уведомления приостановлены. Сохранённые подписки отмечены в таблице, их можно снять.') }} </p>
          <p v-if="emailError" role="alert" class="text-destructive">{{ emailError }}</p>
          <p class="text-muted-foreground">{{ tr('Для показа в браузере разрешите уведомления на этом устройстве ниже.') }}</p>
        </div>

        <div class="mt-3 flex items-start justify-between gap-3 border-t pt-3">
          <span class="min-w-0">
            <span class="block text-sm font-medium text-foreground">{{ tr('Сводка (дайджест)') }}</span>
            <span class="mt-0.5 block text-xs leading-snug text-muted-foreground">{{ tr('Обзор новых непрочитанных в Telegram по вашему часовому поясу') }}</span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            role="switch"
            :aria-checked="digestEnabled"
            :aria-label="tr('Сводка (дайджест)')"
            :disabled="saving"
            class="relative mt-0.5 h-6 w-11 shrink-0 justify-start gap-0 rounded-full border-0 p-0 motion-safe:active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50"
            :class="digestEnabled ? 'bg-primary hover:bg-primary-hover active:bg-primary-hover' : 'bg-muted-foreground/30 hover:bg-muted-foreground/40 active:bg-muted-foreground/45'"
            @click="toggleDigest(!digestEnabled)"
          >
            <span
              class="inline-block size-5 transform rounded-full bg-background shadow-sm transition-transform"
              :class="digestEnabled ? 'translate-x-[22px]' : 'translate-x-0.5'"
            ></span>
          </Button>
        </div>
        <div v-if="digestEnabled" class="mt-3 space-y-2 rounded-md bg-muted/50 p-3">
          <p v-if="!telegramLinked" class="text-xs text-muted-foreground">{{ tr('Для доставки сводки привяжите Telegram ниже.') }}</p>
          <div class="flex items-center justify-between gap-2 text-sm">
            <span>{{ tr('Частота') }}</span>
            <Select :model-value="frequency" :disabled="saving" @update:model-value="(val) => { if (val != null) chooseFrequency(String(val)); }">
              <SelectTrigger :aria-label="tr('Частота сводки')" class="w-auto min-w-[180px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">{{ tr('Ежедневно') }}</SelectItem>
                <SelectItem value="weekly">{{ tr('Еженедельно') }}</SelectItem>
                <SelectItem value="custom">{{ tr('По выбранным дням') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <label class="flex items-center justify-between gap-2 text-sm">{{ tr('Время сводки') }} <input v-model="digestTime" type="time" :disabled="saving" :aria-label="tr('Время сводки')" class="rounded border bg-background px-2 py-1" />
          </label>
          <ButtonGroup v-if="frequency !== 'daily'" :attached="false" :aria-label="tr('Дни сводки')" class="flex-wrap gap-1">
            <Button
              v-for="(day, index) in weekdays"
              :key="day"
              type="button"
              variant="outline"
              size="xs"
              :selected="digestDays.includes(index + 1)"
              :aria-pressed="digestDays.includes(index + 1)"
              :disabled="saving"
              class="min-w-7 px-2"
              @click="toggleDigestDay(index + 1)"
            >{{ day }}</Button>
          </ButtonGroup>
          <Button type="button" variant="link" size="xs" :disabled="saving || !digestDays.length || !digestTime" class="h-auto min-h-6 px-0 text-sm font-medium" @click="saveSchedule">{{ tr('Сохранить расписание') }}</Button>
        </div>
      </section>

      <!-- ─── Уведомления в браузере: всплывающее окно и звук о новой задаче ─ -->
      <BrowserNotifySection />

      <!-- ─── Telegram: привязка чата для доставки уведомлений ───────────── -->
      <section class="border-t px-3 py-2.5">
        <span class="text-xs font-medium text-muted-foreground">Telegram</span>
        <p v-if="telegramError" role="alert" class="mt-1.5 text-xs text-destructive">{{ telegramError }}</p>

        <div v-if="telegramLoading" class="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 class="size-4 animate-spin" /> {{ tr('Загрузка…') }} </div>

        <!-- привязан -->
        <div v-else-if="telegramLinked" class="mt-2 flex items-center justify-between gap-3">
          <span class="flex items-center gap-2 text-sm text-foreground">
            <Check class="size-4 text-primary" /> {{ tr('Привязан — каналы выбраны в матрице выше') }} </span>
          <Button
            type="button"
            variant="destructive-soft"
            size="xs"
            :disabled="telegramBusy"
            class="shrink-0"
            @click="unlinkTelegramChat"
          >{{ tr('Отвязать') }}</Button>
        </div>

        <!-- код показан — ждём, пока пользователь отправит его боту -->
        <div v-else-if="telegramCode" class="mt-2 space-y-2">
          <p class="text-xs text-muted-foreground"> {{ tr('Откройте бота AVATEAM в Telegram и отправьте ему этот код текстом:') }} </p>
          <div class="flex items-center gap-2">
            <span class="rounded-md border bg-muted px-2.5 py-1 font-mono text-sm font-semibold tracking-widest text-foreground">
              {{ telegramCode }}
            </span>
            <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 class="size-3.5 animate-spin" /> {{ tr('Ожидаем подтверждения…') }} </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto min-h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="cancelTelegramCode"
          ><X class="size-3.5" /> {{ tr('Отменить') }}</Button>
        </div>

        <!-- не привязан -->
        <Button
          v-else
          type="button"
          variant="outline"
          size="sm"
          :disabled="telegramBusy"
          class="mt-2"
          @click="requestTelegramCode"
        >
          <Loader2 v-if="telegramBusy" class="size-4 animate-spin" />
          <GlassIcon v-else name="send" :size="18" /> {{ tr('Привязать Telegram') }} </Button>
      </section>
    </template>
  </div>
</template>
