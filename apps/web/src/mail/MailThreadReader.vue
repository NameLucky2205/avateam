<script setup lang="ts">
// Правая панель: чтение ВЕТКИ переписки (conversation view, как Gmail/Outlook).
// Шапка ветки: тема, счётчик писем, действия уровня ветки (архив/корзина/
// переместить/создать запись/закрыть). Ниже — письма ветки по порядку: последнее
// раскрыто, предыдущие свёрнуты (клик разворачивает). Каждое письмо рисует
// MailMessageCard со своими действиями. Тред из 1 письма — раскрыт сразу.
// Пусто/загрузка — плейсхолдеры. Без any, иммутабельные обновления состояния.
import { computed, ref, watch } from 'vue';
import type { MailFolderKey, MailLabel, MailMessageDetail } from '../api';
import { useMail } from './use-mail';
import MailMessageCard from './MailMessageCard.vue';
import MailChatBubble from './MailChatBubble.vue';
import { isBubble, readThreadMode, writeThreadMode, type ThreadMode } from './mail-chat';
import { pluralLetters } from './mail-types';
import MailNextStep from './MailNextStep.vue';
import MailQuickReply from './MailQuickReply.vue';
import MailNoteBubble from './MailNoteBubble.vue';
import { notesByMessage, threadKeyOf } from './thread-notes';
import { useThreadNotes } from './use-thread-notes';
import { useMailSettings } from './use-mail-settings';
import MailMeetingCard from './MailMeetingCard.vue';
import MailMoveMenu from './MailMoveMenu.vue';
import { Button } from '@/components/ui/button';
import {
  Tooltip, TooltipTrigger, TooltipContent, TooltipProvider,
} from '@/components/ui/tooltip';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import {
  Archive, Trash2, FolderInput, CornerUpLeft, Loader2,
  Plus, ChevronDown, ListTodo, TrendingUp, FileText, LifeBuoy, GlassIcon } from '@/components/icons';
import { t } from '@/i18n';

// Правило раскладки заводится сразу в стор: это не событие чтения ветки, а
// общая настройка почты, и промежуточные передачи наверх только запутали бы.
const mail = useMail();
// Подпись и задержка отправки — для быстрого ответа внизу чата (GitLab #178).
const mailSettings = useMailSettings();

const props = defineProps<{
  messages: MailMessageDetail[];
  loading: boolean;
  labels: MailLabel[];
  folder: MailFolderKey;
}>();

// Встречу ищем в последнем письме ветки: приглашение приходит именно им,
// а разбирать всю переписку целиком незачем.
const lastMessageId = computed<number | null>(
  () => props.messages[props.messages.length - 1]?.id ?? null,
);

const emit = defineEmits<{
  (e: 'replyMessage', base: MailMessageDetail): void;
  (e: 'replyAllMessage', base: MailMessageDetail): void;
  (e: 'forwardMessage', base: MailMessageDetail): void;
  (e: 'toggleStarMessage', payload: { id: number; starred: boolean }): void;
  (e: 'toggleReadMessage', payload: { id: number; unread: boolean }): void;
  (e: 'moveMessage', payload: { id: number; folder: MailFolderKey }): void;
  (e: 'labelMessage', payload: { id: number; labelId: number; on: boolean; current: number[] }): void;
  (e: 'archiveThread'): void;
  (e: 'deleteThread'): void;
  (e: 'moveThread', folder: MailFolderKey): void;
  (e: 'convert', target: 'task' | 'lead' | 'deal' | 'contract' | 'ticket'): void;
  (e: 'openContact', contactId: number): void;
  (e: 'stepCreated'): void;
  (e: 'close'): void;
}>();

const subject = computed<string>(() => props.messages[0]?.subject || t('(без темы)'));
const count = computed<number>(() => props.messages.length);

// Множество id раскрытых писем; по умолчанию раскрыто последнее (главное).
const expandedIds = ref<ReadonlySet<number>>(new Set());

watch(
  () => props.messages,
  (list) => {
    const last = list[list.length - 1];
    expandedIds.value = last ? new Set([last.id]) : new Set();
  },
  { immediate: true },
);

/*
 * Режим «Чат» (GitLab #175): письмо — пузырь с новым текстом, цитаты свёрнуты.
 * «Оригинал» возвращает одно письмо в вид карточки; рассылки и письма с вёрсткой
 * карточкой остаются всегда.
 */
const mode = ref<ThreadMode>(readThreadMode());
const originals = ref<ReadonlySet<number>>(new Set());
function setMode(next: ThreadMode): void {
  mode.value = next;
  originals.value = new Set();
  writeThreadMode(next);
}
function showOriginal(id: number): void {
  originals.value = new Set([...originals.value, id]);
  expandedIds.value = new Set([...expandedIds.value, id]);
}
watch(() => props.messages[0]?.threadId ?? props.messages[0]?.id, () => { originals.value = new Set(); });

// Заметки команды (GitLab #178): клиенту не уходят, видны коллегам с этой веткой.
const threadKey = computed(() => threadKeyOf(props.messages));
const threadNotes = useThreadNotes(threadKey);
const notesAt = computed(() => notesByMessage(props.messages, threadNotes.notes.value));

function isExpanded(id: number): boolean {
  return expandedIds.value.has(id);
}

function toggle(id: number): void {
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedIds.value = next;
}
</script>

<template>
  <section class="flex min-w-0 flex-1 flex-col overflow-hidden rounded-card border border-border bg-card shadow-card">
    <!-- загрузка -->
    <div v-if="loading" class="grid flex-1 place-items-center text-muted-foreground">
      <Loader2 class="size-6 animate-spin" />
    </div>

    <!-- пусто: ничего не выбрано -->
    <div v-else-if="messages.length === 0" class="grid flex-1 place-items-center px-6 py-16 text-center">
      <div class="max-w-sm">
        <GlassIcon name="mail" :size="64" class="mx-auto mb-4" />
        <p class="text-base font-semibold tracking-tight text-foreground">{{ t('Выберите переписку') }}</p>
        <p class="mt-1.5 text-sm leading-relaxed text-muted-foreground"> {{ t('Откройте переписку из списка слева, чтобы прочитать всю ветку и ответить.') }} </p>
      </div>
    </div>

    <!-- ветка -->
    <template v-else>
      <!-- шапка ветки: действия уровня всей ветки -->
      <TooltipProvider :delay-duration="200">
        <header class="border-b border-border p-3">
          <div class="flex items-start gap-2">
            <div class="min-w-0 flex-1">
              <h1 class="text-lg font-semibold leading-snug text-foreground">{{ subject }}</h1>
              <p v-if="count > 1" class="mt-0.5 text-xs text-muted-foreground">{{ count }} {{ pluralLetters(count) }} {{ t('в переписке') }}</p>
            </div>
          </div>

          <div class="mt-2 flex flex-wrap items-center gap-1">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :aria-label="t('В архив')" @click="emit('archiveThread')"><Archive class="size-4" /></Button>
              </TooltipTrigger>
              <TooltipContent>{{ t('В архив') }}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-destructive" :aria-label="folder === 'trash' ? t('Удалить навсегда') : t('В корзину')" @click="emit('deleteThread')"><Trash2 class="size-4" /></Button>
              </TooltipTrigger>
              <TooltipContent>{{ folder === 'trash' ? t('Удалить навсегда') : t('В корзину') }}</TooltipContent>
            </Tooltip>

            <!-- Переместить ▾ (вся ветка) -->
            <MailMoveMenu :current="folder" @move="(f) => emit('moveThread', f)">
              <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :title="t('Переместить переписку')" :aria-label="t('Переместить переписку')"><FolderInput class="size-4" /></Button>
            </MailMoveMenu>

            <span class="flex-1"></span>

            <!-- Вид ветки: письма карточками или чат -->
            <div class="inline-flex rounded-lg border border-border/75 bg-muted/60 p-0.5 text-xs" role="group" :aria-label="t('Вид переписки')">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                :selected="mode === 'cards'"
                :aria-pressed="mode === 'cards'"
                class="h-auto px-2.5 py-1"
                :class="mode === 'cards' ? 'font-medium shadow-xs' : 'font-normal text-muted-foreground hover:text-foreground'"
                data-test="thread-mode-cards"
                @click="setMode('cards')"
              >{{ t('Письма') }}</Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                :selected="mode === 'chat'"
                :aria-pressed="mode === 'chat'"
                class="h-auto px-2.5 py-1"
                :class="mode === 'chat' ? 'font-medium shadow-xs' : 'font-normal text-muted-foreground hover:text-foreground'"
                :title="t('Каждое письмо — сообщение: только новый текст, цитаты и подписи свёрнуты')"
                data-test="thread-mode-chat"
                @click="setMode('chat')"
              >{{ t('Чат') }}</Button>
            </div>

            <!-- Создать запись из письма -->
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button type="button" variant="ghost" size="sm" class="gap-1.5 bg-primary/10 px-2.5 text-text-accent hover:bg-primary/20">
                  <Plus class="size-4" /> {{ t('Создать') }} <ChevronDown class="!size-3.5 opacity-70" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-44">
                <DropdownMenuItem @select="emit('convert', 'task')"><ListTodo class="size-4" /> {{ t('Задача') }}</DropdownMenuItem>
                <DropdownMenuItem @select="emit('convert', 'lead')"><TrendingUp class="size-4" /> {{ t('Лид') }}</DropdownMenuItem>
                <DropdownMenuItem @select="emit('convert', 'deal')"><TrendingUp class="size-4" /> {{ t('Сделка') }}</DropdownMenuItem>
                <DropdownMenuItem @select="emit('convert', 'contract')"><FileText class="size-4" /> {{ t('Договор') }}</DropdownMenuItem>
                <DropdownMenuItem @select="emit('convert', 'ticket')"><LifeBuoy class="size-4" /> {{ t('Обращение') }}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <span class="mx-1 h-5 w-px bg-border"></span>

            <Tooltip>
              <TooltipTrigger as-child>
                <Button type="button" variant="ghost" size="icon-sm" class="text-muted-foreground hover:text-foreground" :aria-label="t('Закрыть')" @click="emit('close')"><CornerUpLeft class="size-4" /></Button>
              </TooltipTrigger>
              <TooltipContent>{{ t('Закрыть') }}</TooltipContent>
            </Tooltip>
          </div>
          <!-- Следующий шаг: задача с исполнителем и сроком и отметка «ждёт» (GitLab #177) -->
          <MailNextStep
            :messages="messages" :own-emails="mail.mailAccounts.value.map((b) => b.email)"
            @open-record="(id) => emit('openContact', id)"
            @created="emit('stepCreated')"
          />
        </header>
      </TooltipProvider>

      <!-- письма ветки -->
      <div class="min-h-0 flex-1 space-y-2 overflow-y-auto bg-muted/20 p-3">
        <!-- Приглашение на встречу: показываем над перепиской, как в Outlook.
             Блок сам решает, есть ли в письме встреча, и прячется, если нет. -->
        <MailMeetingCard v-if="lastMessageId" :message-id="lastMessageId" />
        <MailNoteBubble v-for="n in notesAt.get(0) ?? []" :key="`note-${n.id}`" :note="n" @remove="threadNotes.remove(n.id)" />
        <template v-for="m in messages" :key="m.id">
        <MailChatBubble v-if="isBubble(m, mode, originals)" :message="m" @original="showOriginal(m.id)" />
        <MailMessageCard
          v-else
          :message="m"
          :expanded="isExpanded(m.id)"
          :labels="labels"
          @toggle="toggle(m.id)"
          @reply="emit('replyMessage', m)"
          @reply-all="emit('replyAllMessage', m)"
          @forward="emit('forwardMessage', m)"
          @toggle-star="(p) => emit('toggleStarMessage', p)"
          @toggle-read="(p) => emit('toggleReadMessage', p)"
          @move="(p) => emit('moveMessage', p)"
          @label="(p) => emit('labelMessage', p)"
          @shelve="(p) => mail.shelveSender(p.email, p.category)"
          @label-rule="(p) => mail.labelSender(p.email, p.labelId)"
          @shelve-one="(p) => mail.shelveMessage(p.id, p.category)"
          @open-contact="(id) => emit('openContact', id)"
          @contact-saved="mail.onContactSaved"
        />
        <MailNoteBubble v-for="n in notesAt.get(m.id) ?? []" :key="`note-${n.id}`" :note="n" @remove="threadNotes.remove(n.id)" />
        </template>
      </div>
      <!-- Быстрый ответ — доступен и в режиме «Чат», и в режиме «Письма» -->
      <MailQuickReply
        v-if="folder !== 'trash' && folder !== 'drafts'"
        :messages="messages"
        :accounts="mail.mailAccounts.value.map((b) => ({ id: b.id, email: b.email }))"
        :own-emails="[mailSettings.settings.value.email]"
        :signature="mailSettings.settings.value.signature"
        :undo-seconds="mailSettings.settings.value.undoSendSeconds"
        :hooks="{ refresh: () => mail.watchOutbox(), reopen: (id) => mail.openDraftById(id) }"
        :add-note="threadNotes.add"
        @full="(m) => emit('replyMessage', m)"
      />
    </template>
  </section>
</template>
