<script setup lang="ts">
// Одно письмо внутри ветки переписки. Свёрнутое: компактная шапка (от кого, дата,
// превью). Раскрытое: полная шапка (отправитель, получатели, копия, CRM-контакт),
// тело (санитизированный HTML через sanitizeHtml — единственная точка очистки —
// либо preformatted-текст), вложения и строка действий письма (ответить/переслать/
// звезда/прочитано/переместить/метка). Клик по свёрнутой шапке разворачивает.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { api, type MailFolderKey, type MailLabel, type MailMessageDetail } from '../api';
import { toast } from '@/components/ui/sonner';
import {
  addrLabel, cleanMailPlainText, cleanMailPreview, formatBytes, formatMailDate, formatMailDateFull, initials,
} from './mail-types';
import { sanitizeMailBody } from './rich-text';
import { labelMap, resolveLabels, labelSoftStyle } from './mail-labels';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuLabel,
} from '@/components/ui/dropdown-menu';
import MailMoveMenu from './MailMoveMenu.vue';
import MailLabelMenu from './MailLabelMenu.vue';
import MailAddressContact from './MailAddressContact.vue';
import MailContactOrg from './MailContactOrg.vue';
import { CATEGORY_LABELS } from './mail-filters';
import { useMail } from './use-mail';
import { notifySendFailure, stopQueuedMessage } from './undo-send';
import { outboxStatus, secondsUntil } from './outbox-status';
import {
  Reply, ReplyAll, Forward, Star, Paperclip, Download, User, Loader2,
  Mail, MailOpen, FolderInput, Tag, MoreVertical, ChevronDown, ImageOff,
} from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  message: MailMessageDetail;
  expanded: boolean;
  labels: MailLabel[];
}>();

const emit = defineEmits<{
  (e: 'toggle'): void;
  (e: 'reply'): void;
  (e: 'replyAll'): void;
  (e: 'forward'): void;
  (e: 'toggleStar', payload: { id: number; starred: boolean }): void;
  (e: 'toggleRead', payload: { id: number; unread: boolean }): void;
  (e: 'move', payload: { id: number; folder: MailFolderKey }): void;
  (e: 'label', payload: { id: number; labelId: number; on: boolean; current: number[] }): void;
  /** Завести правило: письма от этого отправителя всегда класть на выбранную полку. */
  (e: 'shelve', payload: { email: string; category: 'social' | 'newsletter' | 'service' | 'personal' }): void;
  (e: 'labelRule', payload: { email: string; labelId: number }): void;
  (e: 'shelveOne', payload: { id: number; category: string | null }): void;
  (e: 'openContact', contactId: number): void;
  (e: 'contactSaved'): void;
}>();

// Картинки с чужих серверов — только по «Показать картинки» (по ним
// отправитель видит, что письмо открыли). Решение действует на это письмо.
const showRemoteImages = ref(false);

// Санитизированный HTML тела (единственная точка очистки — DOMPurify в rich-text.ts).
const body = computed(() => sanitizeMailBody(props.message.bodyHtml, {
  remoteImages: showRemoteImages.value, cidImages: true,
}));
const safeBodyHtml = computed<string>(() => body.value.html);

// Встроенные в текст картинки показывает само письмо — в списке вложений их нет.
const visibleAttachments = computed(() => props.message.attachments.filter((a) => !a.inline));

/*
 * Встроенные картинки (cid:) лежат во вложениях письма и отдаются только с
 * токеном — <img src> напрямую туда не сходит. Забираем содержимое запросом и
 * подставляем через objectURL, как картинки страниц записи.
 */
const bodyEl = ref<HTMLElement | null>(null);
const cidUrls = new Map<number, string>();

async function urlForAttachment(id: number): Promise<string> {
  const known = cidUrls.get(id);
  if (known) return known;
  const url = URL.createObjectURL(await api.mail.downloadAttachment(id));
  cidUrls.set(id, url);
  return url;
}

async function resolveInlineImages(): Promise<void> {
  await nextTick();
  const root = bodyEl.value;
  if (!root) return;
  const byCid = new Map(props.message.attachments
    .filter((a) => a.contentId)
    .map((a) => [String(a.contentId).toLowerCase(), a.id] as const));
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>('img[data-cid]'))) {
    const id = byCid.get((img.dataset.cid ?? '').toLowerCase());
    if (id == null) continue;
    try {
      img.src = await urlForAttachment(id);
    } catch {
      img.alt = img.alt || t('Картинка письма недоступна');
    }
  }
}

watch([safeBodyHtml, () => props.expanded], () => {
  if (props.expanded) void resolveInlineImages();
}, { immediate: true });

onBeforeUnmount(() => {
  for (const url of cidUrls.values()) URL.revokeObjectURL(url);
  cidUrls.clear();
});

// Скачивание вложения письма: blob с авторизацией → сохранение файла.
const downloadingId = ref<number | null>(null);
async function downloadAttachment(att: { id: number; filename: string }): Promise<void> {
  if (downloadingId.value != null) return;
  downloadingId.value = att.id;
  try {
    const blob = await api.mail.downloadAttachment(att.id);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = att.filename;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось скачать вложение'));
  } finally {
    downloadingId.value = null;
  }
}

// «Отправить сейчас»: ручной перезапуск письма из «Исходящих» (сброс задержки
// и таймера ретраев); фактическая отправка — фоновая, в ближайший тик воркера.
const mail = useMail();
const stopping = ref(false);
const retrying = ref(false);
const retryRequested = ref(false);
const queueBusy = computed(() => stopping.value || retrying.value);
watch(() => props.message, () => { retryRequested.value = false; });
async function retryNow(): Promise<void> {
  if (queueBusy.value || retryRequested.value || props.message.deliveryUnconfirmed) return;
  retrying.value = true;
  try {
    await api.mail.retrySend(props.message.id);
    retryRequested.value = true;
    toast.success(t('Отправка запрошена'));
    void mail.watchOutbox();
  } catch (e) {
    notifySendFailure(e, { refresh: () => mail.watchOutbox() });
  } finally {
    retrying.value = false;
  }
}

// «Остановить»: письмо — обратно в «Черновики» и в окно письма. Уже уходящее
// сервер не отдаёт (409) — тогда тост с причиной.
async function stopNow(): Promise<void> {
  if (queueBusy.value || retryRequested.value || props.message.deliveryUnconfirmed) return;
  stopping.value = true;
  try {
    await stopQueuedMessage(props.message.id, {
      refresh: () => mail.watchOutbox(),
      reopen: (id) => mail.openDraftById(id),
    });
  } finally {
    stopping.value = false;
  }
}

// Отсчёт «Уйдёт через N сек.»: тикает раз в секунду, пока письмо ждёт срока.
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;
watch(
  () => props.message.folder === 'outbox' && !!props.message.sendAt,
  (waiting) => {
    if (ticker) clearInterval(ticker);
    ticker = waiting ? setInterval(() => { now.value = Date.now(); }, 1000) : null;
  },
  { immediate: true },
);
onBeforeUnmount(() => { if (ticker) clearInterval(ticker); });
const outboxLine = computed(() => outboxStatus({
  sendError: props.message.sendError,
  deliveryUnconfirmed: props.message.deliveryUnconfirmed,
  sendAt: props.message.sendAt,
  retryRequested: retryRequested.value,
}, now.value));
// Остановить можно ждущее письмо и неушедшее с ошибкой; уходящее прямо сейчас —
// нет (сервер ответил бы «уже отправляется»), и кнопку не предлагаем.
const canStop = computed(() => !retryRequested.value && !props.message.deliveryUnconfirmed
  && (!!props.message.sendError || secondsUntil(props.message.sendAt, now.value) > 0));

const map = computed(() => labelMap(props.labels));
const msgLabels = computed<MailLabel[]>(() => resolveLabels(props.message.labelIds, map.value));

function openContact(): void {
  const id = props.message.contactId;
  if (id != null) emit('openContact', id);
}
</script>

<template>
  <article
    class="overflow-hidden rounded-card border border-border bg-card transition-shadow"
    :class="expanded ? 'shadow-sm' : ''"
  >
    <!-- свёрнутая шапка: клик разворачивает -->
    <Button
      v-if="!expanded"
      type="button"
      variant="ghost"
      class="h-auto w-full min-w-0 justify-start gap-3 rounded-none border-0 px-3 py-2.5 text-left font-normal whitespace-normal hover:bg-row-hover focus-visible:focus-ring-inset [&_svg:not(.v5b-glass-icon)]:size-3.5"
      @click="emit('toggle')"
    >
      <Avatar class="size-8 shrink-0">
        <AvatarFallback class="text-xs">{{ initials(addrLabel(message.from)) }}</AvatarFallback>
      </Avatar>
      <div class="min-w-0 flex-1">
        <div class="flex items-baseline gap-2">
          <span
            class="min-w-0 flex-1 truncate text-sm"
            :class="message.unread ? 'font-semibold' : 'font-medium'"
          >{{ addrLabel(message.from) }}</span>
          <Star v-if="message.starred" class="size-3.5 shrink-0 fill-current text-status-warning-icon" />
          <Paperclip v-if="visibleAttachments.length" class="size-3.5 shrink-0 text-muted-foreground" />
          <time class="shrink-0 text-xs tabular-nums text-muted-foreground" :title="formatMailDateFull(message.date)">
            {{ formatMailDate(message.date) }}
          </time>
        </div>
        <p class="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{{ cleanMailPreview(message.preview) || '—' }}</p>
      </div>
    </Button>

    <!-- раскрытое письмо -->
    <template v-else>
      <header class="border-b border-border px-4 py-3">
        <div class="flex items-start gap-3">
          <Avatar class="size-9 shrink-0">
            <AvatarFallback class="text-xs">{{ initials(addrLabel(message.from)) }}</AvatarFallback>
          </Avatar>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-x-2">
              <span class="mail-addr-wrap min-w-0 text-sm font-semibold text-foreground"><MailAddressContact :address="message.from" @open-contact="emit('openContact',$event)" @saved="emit('contactSaved')" /></span>
              <span class="flex-1"></span>
              <time class="shrink-0 text-xs text-muted-foreground">{{ formatMailDateFull(message.date) }}</time>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="ml-1 size-6 shrink-0 text-muted-foreground hover:text-foreground"
                :title="t('Свернуть')"
                :aria-label="t('Свернуть')"
                @click="emit('toggle')"
              >
                <ChevronDown class="size-4 rotate-180" />
              </Button>
            </div>
            <p class="mail-addr-wrap mt-0.5 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
              <span class="text-foreground/70">{{ t('Кому:') }}</span>
              <template v-for="(address,index) in message.to" :key="`${index}:${address.email}`">
                <span class="inline-flex items-center">
                  <MailAddressContact :address="address" @open-contact="emit('openContact',$event)" @saved="emit('contactSaved')" /><span v-if="index < message.to.length - 1">,</span>
                </span>
              </template>
              <span v-if="!message.to.length">—</span>
            </p>
            <p v-if="message.cc.length" class="mail-addr-wrap mt-0.5 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
              <span class="text-foreground/70">{{ t('Копия:') }}</span>
              <template v-for="(address,index) in message.cc" :key="`${index}:${address.email}`">
                <span class="inline-flex items-center">
                  <MailAddressContact :address="address" @open-contact="emit('openContact',$event)" @saved="emit('contactSaved')" /><span v-if="index < message.cc.length - 1">,</span>
                </span>
              </template>
            </p>

            <!-- метки письма -->
            <div v-if="msgLabels.length" class="mt-1.5 flex flex-wrap gap-1">
              <span
                v-for="l in msgLabels"
                :key="l.id"
                class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium"
                :style="labelSoftStyle(l)"
              >
                <Tag class="size-2.5" /> {{ l.name }}
              </span>
            </div>

            <!-- Контакт письма и его организация: к кому он прикреплён и
                 «прикрепить к организации» с поиском по подписи (09.12.2026). -->
            <div v-if="message.contactName && message.contactId != null" class="mt-2 flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto min-h-6 max-w-full min-w-0 gap-1.5 bg-primary/10 px-2 py-1 text-left whitespace-normal text-text-accent hover:bg-primary/20 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                @click="openContact"
              >
                <User class="size-3.5" /> {{ message.contactName }}
                <span class="font-normal text-text-accent">{{ t('· открыть контакт') }}</span>
              </Button>
              <MailContactOrg
                :contact-id="message.contactId"
                :contact-name="message.contactName"
                :org="message.contactOrg ?? null"
                :body-text="message.bodyText"
                @changed="(org) => mail.setContactOrg(message.contactId!, org)"
                @open-org="(id) => emit('openContact', id)"
              />
            </div>
          </div>
        </div>
      </header>

      <!-- Статус очереди: письмо в «Исходящих» ждёт задержку или уходит; при
           ошибке показываем её текст — молчаливый спиннер был главной жалобой.
           «Остановить» возвращает письмо в «Черновики», пока оно не ушло. -->
      <div
        v-if="props.message.folder === 'outbox'"
        class="mx-4 mt-3 rounded-md px-3 py-2 text-xs"
        :class="props.message.sendError
          ? 'bg-status-danger-bg text-status-danger-fg'
          : 'bg-status-warning-bg text-status-warning-fg'"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="min-w-0 flex-1">{{ outboxLine }}</span>
          <Button
            v-if="canStop"
            type="button"
            variant="outline"
            size="xs"
            class="h-auto min-h-6 shrink-0 border-current/30 bg-transparent px-2 py-0.5 text-current hover:border-current/50 hover:bg-current/10"
            :disabled="queueBusy"
            @click="stopNow"
          >{{ t('Остановить') }}</Button>
          <Button
            v-if="!retryRequested && !props.message.deliveryUnconfirmed"
            type="button"
            variant="outline"
            size="xs"
            class="h-auto min-h-6 shrink-0 border-current/30 bg-transparent px-2 py-0.5 text-current hover:border-current/50 hover:bg-current/10"
            :disabled="queueBusy"
            @click="retryNow"
          >{{ t('Отправить сейчас') }}</Button>
        </div>
      </div>

      <!-- тело -->
      <div class="px-4 py-3">
        <div
          v-if="body.blockedRemote > 0"
          class="mb-3 flex flex-wrap items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground"
        >
          <ImageOff class="size-3.5 shrink-0" />
          <span class="min-w-0 flex-1"> {{ t('Картинки из интернета не загружены — по ним отправитель узнаёт, что письмо открыли.') }} </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="h-auto min-h-6 shrink-0 px-2 py-0.5"
            @click="showRemoteImages = true"
          >{{ t('Показать картинки') }}</Button>
        </div>
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div
          v-if="safeBodyHtml"
          ref="bodyEl"
          class="mail-prose break-words text-sm leading-relaxed text-foreground"
          v-html="safeBodyHtml"
        ></div>
        <p
          v-else
          class="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground"
        >{{ cleanMailPlainText(message.bodyText) || '—' }}</p>
      </div>

      <!-- вложения -->
      <div v-if="visibleAttachments.length" class="border-t border-border px-4 py-3">
        <p class="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Paperclip class="size-3.5" /> {{ t('Вложения (') }}{{ visibleAttachments.length }})
        </p>
        <ul class="flex flex-wrap gap-2">
          <li
            v-for="att in visibleAttachments"
            :key="att.id"
            class="flex items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-2"
          >
            <span class="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
              <Paperclip class="size-4" />
            </span>
            <div class="min-w-0">
              <p class="max-w-[180px] truncate text-xs font-medium text-foreground" :title="att.filename">{{ att.filename }}</p>
              <p class="text-xs text-muted-foreground">{{ formatBytes(att.size) }}</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="shrink-0 text-muted-foreground hover:text-foreground"
              :title="t('Скачать вложение')"
              :aria-label="t('Скачать вложение')"
              :disabled="downloadingId === att.id"
              @click="downloadAttachment(att)"
            >
              <Loader2 v-if="downloadingId === att.id" class="size-4 animate-spin" />
              <Download v-else class="size-4" />
            </Button>
          </li>
        </ul>
      </div>

      <!-- действия письма -->
      <footer class="flex flex-wrap items-center gap-1 border-t border-border px-3 py-2">
        <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :title="t('Ответить')" :aria-label="t('Ответить')" @click="emit('reply')"><Reply class="size-4" /></Button>
        <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :title="t('Ответить всем')" :aria-label="t('Ответить всем')" @click="emit('replyAll')"><ReplyAll class="size-4" /></Button>
        <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :title="t('Переслать')" :aria-label="t('Переслать')" @click="emit('forward')"><Forward class="size-4" /></Button>

        <span class="mx-1 h-5 w-px bg-border"></span>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="text-muted-foreground hover:text-foreground"
          :title="message.starred ? t('Открепить') : t('Закрепить сверху')"
          :aria-label="message.starred ? t('Открепить') : t('Закрепить сверху')"
          @click="emit('toggleStar', { id: message.id, starred: !message.starred })"
        >
          <Star class="size-4" :class="message.starred ? 'fill-current text-status-warning-icon' : ''" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="text-muted-foreground hover:text-foreground"
          :title="message.unread ? t('Отметить прочитанным') : t('Отметить непрочитанным')"
          :aria-label="message.unread ? t('Отметить прочитанным') : t('Отметить непрочитанным')"
          @click="emit('toggleRead', { id: message.id, unread: !message.unread })"
        >
          <Mail v-if="!message.unread" class="size-4" />
          <MailOpen v-else class="size-4" />
        </Button>

        <span class="flex-1"></span>

        <!-- Переместить ▾ -->
        <MailMoveMenu
          :current="message.folder"
          @move="(f) => emit('move', { id: message.id, folder: f })"
        >
          <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :title="t('Переместить')" :aria-label="t('Переместить')"><FolderInput class="size-4" /></Button>
        </MailMoveMenu>

        <!-- Метка ▾ -->
        <MailLabelMenu
          :labels="labels"
          :assigned-ids="message.labelIds"
          @toggle="(p) => emit('label', { id: message.id, labelId: p.labelId, on: p.on, current: message.labelIds })"
        >
          <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :title="t('Метка')" :aria-label="t('Метка')"><Tag class="size-4" /></Button>
        </MailLabelMenu>

        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :title="t('Ещё')" :aria-label="t('Ещё')"><MoreVertical class="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-44">
            <DropdownMenuItem @select="emit('reply')"><Reply class="size-4" /> {{ t('Ответить') }}</DropdownMenuItem>
            <DropdownMenuItem @select="emit('replyAll')"><ReplyAll class="size-4" /> {{ t('Ответить всем') }}</DropdownMenuItem>
            <DropdownMenuItem @select="emit('forward')"><Forward class="size-4" /> {{ t('Переслать') }}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <!-- Разовый перенос: двигаем именно это письмо. Ниже — правило,
                 которое действует на всё от отправителя и впредь. -->
            <DropdownMenuLabel class="text-xs font-normal text-muted-foreground"> {{ t('Положить на полку') }} </DropdownMenuLabel>
            <DropdownMenuItem
              v-for="c in CATEGORY_LABELS"
              :key="`one-${c.value}`"
              @select="emit('shelveOne', { id: message.id, category: c.value })"
            >{{ t(c.label) }}</DropdownMenuItem>
            <DropdownMenuItem
              @select="emit('shelveOne', { id: message.id, category: null })"
            >{{ t('Определять автоматически') }}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <!-- Правило раскладки заводится прямо из письма: именно здесь видно,
                 что отправитель попал не на ту полку, и чинить это должно быть
                 одним щелчком, а не походом в настройки. -->
            <DropdownMenuLabel class="text-xs font-normal text-muted-foreground"> {{ t('Всегда класть в полку') }} </DropdownMenuLabel>
            <DropdownMenuItem
              v-for="c in CATEGORY_LABELS"
              :key="c.value"
              @select="emit('shelve', { email: message.from.email, category: c.value })"
            >{{ t(c.label) }}</DropdownMenuItem>
            <DropdownMenuSeparator v-if="labels.length" />
            <DropdownMenuLabel v-if="labels.length" class="text-xs font-normal text-muted-foreground"> {{ t('Всегда ставить метку') }} </DropdownMenuLabel>
            <DropdownMenuItem v-for="l in labels" :key="`rule-label-${l.id}`" @select="emit('labelRule', { email: message.from.email, labelId: l.id })">{{ l.name }}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </footer>
    </template>
  </article>
</template>

<style scoped>
.mail-addr-wrap :deep(button) {
  display: inline-flex;
  min-height: 1.5rem;
  align-items: center;
}

/* Prose-стиль для санитизированного HTML тела письма. */
.mail-prose :deep(p) { margin: 0 0 0.75rem; }
.mail-prose :deep(p:last-child) { margin-bottom: 0; }
.mail-prose :deep(ul),
.mail-prose :deep(ol) { margin: 0 0 0.75rem; padding-left: 1.5rem; }
.mail-prose :deep(ul) { list-style: disc; }
.mail-prose :deep(ol) { list-style: decimal; }
.mail-prose :deep(li) { margin: 0.125rem 0; }
.mail-prose :deep(a) {
  color: var(--primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.mail-prose :deep(a:hover) { opacity: 0.85; }
/* Табличная вёрстка рассылок: не даём таблицам и картинкам рвать раскладку.
   position + isolation — рамка для чужой вёрстки: позиционированный блок письма
   отсчитывается от карточки, а не от окна, и не может перекрыть интерфейс своим
   слоем. Вынимающие из потока position санитайзер снимает (см. rich-text.ts),
   это второй рубеж. */
.mail-prose { overflow-x: auto; position: relative; isolation: isolate; }
.mail-prose :deep(img) { max-width: 100%; height: auto; }
.mail-prose :deep(table) { max-width: 100%; border-collapse: collapse; }
.mail-prose :deep(td), .mail-prose :deep(th) { vertical-align: top; }
.mail-prose :deep(hr) { margin: 0.75rem 0; border: 0; border-top: 1px solid var(--border); }
.mail-prose :deep(center) { text-align: center; }
.mail-prose :deep(strong),
.mail-prose :deep(b) { font-weight: 600; }
.mail-prose :deep(em),
.mail-prose :deep(i) { font-style: italic; }
.mail-prose :deep(u) { text-decoration: underline; }
.mail-prose :deep(blockquote) {
  margin: 0 0 0.75rem;
  padding-left: 0.8rem;
  border-left: 2px solid var(--border);
  color: var(--muted-foreground);
}
.mail-prose :deep(h1),
.mail-prose :deep(h2),
.mail-prose :deep(h3),
.mail-prose :deep(h4) { margin: 0.75rem 0 0.5rem; font-weight: 600; line-height: 1.3; }
.mail-prose :deep(h1) { font-size: 1.25rem; }
.mail-prose :deep(h2) { font-size: 1.125rem; }
.mail-prose :deep(h3) { font-size: 1rem; }
.mail-prose :deep(pre),
.mail-prose :deep(code) {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8125rem;
}
.mail-prose :deep(pre) {
  margin: 0 0 0.75rem;
  padding: 0.625rem 0.75rem;
  border-radius: var(--ds-radius-lg);
  background-color: var(--muted);
  overflow-x: auto;
  white-space: pre-wrap;
}
</style>
