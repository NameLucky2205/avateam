<script setup lang="ts">
/**
 * Быстрый ответ внизу переписки (GitLab #178): поле как в мессенджере.
 *
 * Ctrl/Cmd+Enter отправляет. Адресаты, тема и цепочка берутся из ветки. Письмо
 * ложится в «Исходящие» и ждёт задержку отправки — её можно остановить из тоста,
 * как у обычного письма. «/» в начале поля вызывает шаблоны ответов.
 */
import { computed, ref, watch } from 'vue';
import type { MailMessageDetail } from '../api';
import { req } from '../http';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { Lock, Send } from '@/components/icons';
import { addrLabel } from './mail-types';
import { sanitizeHtml } from './rich-text';
import { sendWithHold, type QueuedSendHooks } from './undo-send';
import {
  matchTemplates, quickReplyBase, quickReplyBody, quickReplyError, quickReplyRecipients, type QuickTemplate,
} from './quick-reply';
import { t } from '@/i18n';

const props = defineProps<{
  messages: MailMessageDetail[];
  accounts: Array<{ id: number; email: string }>;
  ownEmails: string[];
  signature: string;
  undoSeconds: number;
  hooks: QueuedSendHooks;
  /** Записать заметку команды; false — не записалась (причина уже показана). */
  addNote: (body: string) => Promise<boolean>;
}>();
const emit = defineEmits<{ sent: []; full: [base: MailMessageDetail] }>();

const QUICK_REPLY_DRAFT_PREFIX = 'avateam.mail.quick-reply.';
interface QuickReplyDraft { reply?: string; note?: string }

function draftKeyOf(messages: MailMessageDetail[]): string | null {
  const id = messages[0]?.threadId ?? messages[0]?.id;
  return id != null ? `${QUICK_REPLY_DRAFT_PREFIX}${id}` : null;
}

function loadQuickDraft(key: string | null): QuickReplyDraft {
  if (!key) return {};
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as QuickReplyDraft;
    return {
      reply: typeof parsed.reply === 'string' ? parsed.reply : '',
      note: typeof parsed.note === 'string' ? parsed.note : '',
    };
  } catch { return {}; }
}

function saveQuickDraft(key: string | null, replyText: string, noteText: string): void {
  if (!key) return;
  try {
    if (!replyText.trim() && !noteText.trim()) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ reply: replyText, note: noteText } satisfies QuickReplyDraft));
  } catch { /* приватный режим */ }
}

// Заметка не должна становиться письмом даже при переключении режима во время запроса.
const reply = ref('');
const note = ref('');
let threadGeneration = 0;
let replyRevision = 0;
let noteRevision = 0;
let hydratingDraft = false;
watch(reply, () => {
  replyRevision++;
  if (!hydratingDraft) saveQuickDraft(draftKeyOf(props.messages), reply.value, note.value);
}, { flush: 'sync' });
watch(note, () => {
  noteRevision++;
  if (!hydratingDraft) saveQuickDraft(draftKeyOf(props.messages), reply.value, note.value);
}, { flush: 'sync' });
/*
 * «Заметка для команды»: текст клиенту не уходит и письмом не становится. Режим
 * сбрасывается после каждой заметки — следующий текст по умолчанию снова ответ
 * клиенту, но и случайно отправить заметку письмом нельзя: кнопка называет действие.
 */
const noteMode = ref(false);
const text = computed({
  get: () => noteMode.value ? note.value : reply.value,
  set(value: string) { if (noteMode.value) note.value = value; else reply.value = value; },
});
const busy = ref(false);
const templates = ref<QuickTemplate[]>([]);
let templatesLoaded = false;

const base = computed(() => quickReplyBase(props.messages));
const own = computed(() => [...props.ownEmails, ...props.accounts.map((a) => a.email)]);
const recipients = computed(() => (base.value ? quickReplyRecipients(base.value, own.value) : []));
const error = computed(() => quickReplyError(text.value, base.value, own.value));
const suggestions = computed(() => matchTemplates(text.value, templates.value));

// Подпись из настроек: HTML очищаем, простой текст экранируем — как в полном ответе.
const signatureHtml = computed(() => {
  const raw = props.signature.trim();
  if (!raw) return '';
  if (/<[a-z][\s\S]*>/i.test(raw)) return `<div class="mail-signature">${sanitizeHtml(raw)}</div>`;
  return `<div class="mail-signature">${raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')}</div>`;
});

// Черновик хранится по переписке в localStorage и восстанавливается при возврате.
watch(() => draftKeyOf(props.messages), (key) => {
  threadGeneration++;
  hydratingDraft = true;
  const saved = loadQuickDraft(key);
  reply.value = saved.reply ?? '';
  note.value = saved.note ?? '';
  hydratingDraft = false;
  noteMode.value = false;
  busy.value = false;
}, { immediate: true });

// Шаблоны нужны, только когда человек набрал «/» — грузим один раз.
watch(() => text.value.startsWith('/'), async (slash) => {
  if (!slash || templatesLoaded) return;
  templatesLoaded = true;
  try {
    templates.value = await req<QuickTemplate[]>('/api/mail/reply-templates');
  } catch {
    templatesLoaded = false;
    toast.error(t('Не удалось загрузить шаблоны ответов'));
  }
});

function useTemplate(template: QuickTemplate): void {
  text.value = template.body;
}

async function saveNote(): Promise<void> {
  const body = note.value.trim();
  const generation = threadGeneration;
  const revision = noteRevision;
  if (!body) { toast.error(t('Напишите заметку')); return; }
  busy.value = true;
  try {
    if (await props.addNote(body) && generation === threadGeneration && revision === noteRevision) {
      note.value = '';
      noteMode.value = false;
    }
  } finally {
    if (generation === threadGeneration) busy.value = false;
  }
}

async function send(): Promise<void> {
  const message = base.value;
  if (!message || busy.value) return;
  if (noteMode.value) { await saveNote(); return; }
  if (error.value) { toast.error(error.value); return; }
  const generation = threadGeneration;
  const revision = replyRevision;
  busy.value = true;
  try {
    const queued = await sendWithHold(
      quickReplyBody(message, text.value, { own: own.value, accounts: props.accounts, signatureHtml: signatureHtml.value }),
      props.undoSeconds, props.hooks,
    );
    // Не ушло — текст остаётся в поле: sendWithHold уже сказал, что случилось.
    if (queued && generation === threadGeneration) {
      if (revision === replyRevision) reply.value = '';
      emit('sent');
    }
  } finally {
    if (generation === threadGeneration) busy.value = false;
  }
}
</script>

<template>
  <form
    v-if="base"
    class="p-2.5 transition-colors"
    :class="noteMode
      ? 'border-t-2 border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] ring-1 ring-inset ring-[var(--tone-warning-border)]'
      : 'border-t border-border bg-card'"
    data-test="quick-reply"
    @submit.prevent="send"
  >
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <div class="inline-flex rounded-md border border-border/80 bg-muted/60 p-0.5 text-xs" role="group" :aria-label="t('Режим быстрого ввода')">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          :selected="!noteMode"
          :aria-pressed="!noteMode"
          class="gap-1 px-2 [&_svg:not(.v5b-glass-icon)]:size-3"
          :class="!noteMode ? 'font-medium shadow-xs' : 'font-normal text-muted-foreground hover:text-foreground'"
          @click="noteMode = false"
        >
          <Send class="size-3" /> {{ t('Ответить клиенту') }} </Button>
        <label
          class="inline-flex min-h-7 items-center gap-1 rounded px-2 py-1 transition-colors cursor-pointer select-none"
          :class="noteMode ? 'bg-[var(--tone-warning-bg)] font-medium text-[var(--tone-warning-fg)] shadow-sm ring-1 ring-[var(--tone-warning-border)]' : 'text-muted-foreground hover:text-foreground'"
        >
          <input v-model="noteMode" type="checkbox" class="sr-only" data-test="quick-reply-note" />
          <Lock class="size-3" /> {{ t('Внутренняя заметка') }} </label>
      </div>
      <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        <span v-if="noteMode" class="font-medium text-[var(--tone-warning-fg)]" data-test="quick-reply-note-hint">{{ t('Заметка для команды — клиенту не уйдёт') }}</span>
        <span v-else-if="recipients.length" data-test="quick-reply-to">{{ t('Кому:') }} {{ recipients.map(addrLabel).join(', ') }}</span>
        <span v-else class="text-status-warning-fg">{{ t('В переписке нет внешнего адресата') }}</span>
      </span>
      <Button type="button" variant="link" size="xs" class="h-auto min-h-6 shrink-0 px-0 py-0 font-normal" data-test="quick-reply-full" @click="emit('full', base)">{{ t('полный ответ') }}</Button>
    </div>
    <ul v-if="suggestions && !noteMode" class="mb-1 max-h-40 overflow-y-auto rounded-md border border-border bg-background text-xs" :aria-label="t('Шаблоны ответов')" data-test="quick-reply-templates">
      <li v-if="!suggestions.length" class="px-2 py-1.5 text-muted-foreground">{{ t('Шаблонов с таким названием нет') }}</li>
      <li v-for="t in suggestions" :key="t.id">
        <Button type="button" variant="ghost" size="xs" class="block h-auto w-full min-w-0 truncate rounded-none border-0 px-2 py-1.5 text-left font-normal focus-visible:focus-ring-inset" :data-test="`quick-reply-template-${t.id}`" @click="useTemplate(t)">
          <span class="font-medium text-foreground">{{ t.name }}</span> <span class="text-muted-foreground">— {{ t.body }}</span>
        </Button>
      </li>
    </ul>
    <div class="flex items-end gap-2">
      <textarea
        v-model="text" rows="2" maxlength="20000"
        class="min-h-[2.5rem] flex-1 resize-y rounded-md border bg-background px-2 py-1.5 text-sm"
        :class="noteMode ? 'border-[var(--tone-warning-border)] focus:border-[var(--tone-warning-fg)] focus:outline-none focus:ring-1 focus:ring-[var(--tone-warning-border)]' : 'border-input'"
        :placeholder="noteMode ? t('Внутренняя заметка коллегам… Ctrl+Enter — сохранить') : t('Напишите ответ клиенту… Ctrl+Enter — отправить, «/» — шаблоны')"
        :aria-label="noteMode ? t('Внутренняя заметка') : t('Быстрый ответ клиенту')"
        data-test="quick-reply-text" @keydown.ctrl.enter.prevent="send" @keydown.meta.enter.prevent="send"
      ></textarea>
      <Button
        type="submit"
        :variant="noteMode ? 'secondary' : 'default'"
        class="shrink-0"
        :class="noteMode ? 'border-[var(--tone-warning-border)]' : ''"
        :disabled="busy || (noteMode ? !text.trim() : error != null)"
        :title="noteMode ? t('Сохранить заметку. Клиенту она не отправляется') : (error ?? (undoSeconds > 0 ? t('Отправить. Письмо {v0} сек. ждёт в «Исходящих» — его можно остановить', { v0: undoSeconds }) : t('Отправить. Письмо уйдёт сразу')))"
        data-test="quick-reply-send"
      >{{ busy ? t('Сохраняем…') : noteMode ? t('Сохранить заметку') : t('Ответить') }}</Button>
    </div>
  </form>
</template>
