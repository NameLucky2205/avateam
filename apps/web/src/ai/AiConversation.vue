<script setup lang="ts">
// Разговор с ассистентом: переписка, поле ввода, карточки предложенных действий
// и ссылки на записи. Один и тот же компонент показывают и правая панель
// (AiAskPanel), и раздел «Ассистент» — иначе две переписки разошлись бы в
// поведении на второй неделе.
//
// Ответ — размеченный текст (answer-format.ts), а не строка со звёздочками, и
// каждая упомянутая запись открывается в один клик: работа продолжается в
// карточке, а не в поиске по номеру, переписанному глазами.
import { computed, nextTick, ref, watch } from 'vue';
import DOMPurify from 'dompurify';
import { api, type AiAction, type AiRecordRef } from '../api';
import { HttpError } from '../http';
import {
  appendPending, exchangesFromHistory, failExchange, markActionDone, markActionFailed,
  resolveExchange, type AskExchange,
} from './ai-ask';
import { renderAnswer } from './answer-format';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Loader2, Send, AlertTriangle, Check, Play, ArrowUpRight, BookOpen, ShieldCheck, GlassIcon, type GlassIconName } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  /** Разговор, который продолжаем. null — начнётся новый с первого вопроса. */
  chatId: number | null;
  /** Высота области переписки задаётся снаружи: в панели и в разделе она разная. */
  listClass?: string;
}>();
const emit = defineEmits<{
  (e: 'update:chatId', v: number): void;
  /** Разговор изменился — список слева должен обновиться. */
  (e: 'changed'): void;
  /** Открыть карточку записи, на которую сослался ассистент. */
  (e: 'open-record', id: number): void;
  /** Открыть статью базы знаний, на которую сослался ассистент. */
  (e: 'open-wiki', id: number, space: 'wiki' | 'helpdesk'): void;
}>();

/*
 * Подсказки вместо инструкции. «Что ты умеешь?» — вопрос не от любопытства: без
 * примеров человек не знает, на каком языке с ассистентом разговаривать.
 * Готовая формулировка отвечает точнее любого описания: нажал — увидел, что
 * получится.
 */
const SUGGESTIONS = computed<ReadonlyArray<{ icon: GlassIconName; text: string }>>(() => [
  { icon: 'search', text: t('Найди мои открытые задачи на эту неделю') },
  { icon: 'tasks', text: t('Какие мои задачи просрочены?') },
  { icon: 'folder-kanban', text: t('Покажи активные проекты и доски разработки') },
  { icon: 'edit', text: t('Создай задачу «Созвон с клиентом» на меня со сроком в пятницу') },
  { icon: 'comment', text: t('Подготовь сводку по последним комментариям в моих задачах') },
]);

const history = ref<AskExchange[]>([]);
// Ссылки прошлых ответов нужны и для уточняющего «как открыть эту задачу?».
const knownRecordIds = computed(() => new Set(
  history.value.flatMap((ex) => (ex.references ?? [])
    .filter((r) => !isWikiReference(r))
    .map((r) => r.id)),
));
const draft = ref('');
// Только на время жизни окна. У нового разговора до первого вопроса ещё нет ID.
const drafts = new Map<number, string>();
function rememberDraft(id: number | null | undefined): void {
  if (id != null && draft.value) drafts.set(id, draft.value);
}
const sending = ref(false);
const loadingHistory = ref(false);
const historyError = ref('');
const runningAction = ref<string | null>(null);
let nextId = 1;
let historyRequestSeq = 0;
let sendRequestSeq = 0;
let actionSeq = 0;
let createdChatId: number | null = null;

const PII_CACHE_PREFIX = 'avateam.ai.pii:';
function rememberPiiCount(chatId: number, messageId: number, count: number): void {
  if (count <= 0) return;
  try { sessionStorage.setItem(`${PII_CACHE_PREFIX}${chatId}:${messageId}`, String(Math.trunc(count))); } catch { /* приватный режим */ }
}
function readPiiCount(chatId: number, messageId: number): number | undefined {
  try {
    const raw = sessionStorage.getItem(`${PII_CACHE_PREFIX}${chatId}:${messageId}`);
    const n = raw ? Number(raw) : 0;
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  } catch { return undefined; }
}

const listEl = ref<HTMLElement | null>(null);
const inputEl = ref<{ $el?: unknown } | null>(null);

const AI_ANSWER_TAGS = ['p', 'br', 'h3', 'ul', 'ol', 'li', 'code', 'strong', 'em', 'a'];
const AI_ANSWER_ATTRS = ['href', 'target', 'rel', 'class', 'data-record-id'];

function safeAnswerHtml(text: string): string {
  const rendered = renderAnswer(text, knownRecordIds.value);
  return DOMPurify.sanitize(rendered, {
    ALLOWED_TAGS: AI_ANSWER_TAGS,
    ALLOWED_ATTR: AI_ANSWER_ATTRS,
    ALLOWED_URI_REGEXP: /^(?:https?:|#)/i,
    RETURN_TRUSTED_TYPE: false,
  });
}

function focusInput(): void {
  const root = inputEl.value?.$el;
  if (!(root instanceof HTMLElement)) return;
  const el = root.tagName === 'TEXTAREA' ? root : root.querySelector('textarea');
  if (el instanceof HTMLTextAreaElement) el.focus();
}

function isNotFoundError(err: unknown): boolean {
  if (err instanceof HttpError) return err.status === 404;
  return typeof err === 'object' && err !== null && (err as { status?: unknown }).status === 404;
}

async function scrollToBottom(): Promise<void> {
  await nextTick();
  const el = listEl.value;
  if (el) el.scrollTop = el.scrollHeight;
}

/** Показать переписку выбранного разговора; для нового — чистый лист. */
async function loadHistory(id: number | null): Promise<void> {
  const seq = ++historyRequestSeq;
  sendRequestSeq += 1;
  actionSeq += 1;
  sending.value = false;
  runningAction.value = null;
  historyError.value = '';
  history.value = [];
  if (id == null) {
    nextId = 1;
    loadingHistory.value = false;
    return;
  }
  loadingHistory.value = true;
  try {
    const chat = await api.aiChatHistory(id);
    if (seq !== historyRequestSeq) return;
    const hydrated = chat.messages.map((m) => {
      if (m.role !== 'assistant' || m.id == null) return m;
      if (m.piiRedactedCount != null && m.piiRedactedCount > 0) {
        rememberPiiCount(id, m.id, m.piiRedactedCount);
        return m;
      }
      const cached = readPiiCount(id, m.id);
      return cached !== undefined ? { ...m, piiRedactedCount: cached } : m;
    });
    history.value = exchangesFromHistory(hydrated);
    nextId = history.value.length + 1;
  } catch (e) {
    if (seq !== historyRequestSeq) return;
    if (isNotFoundError(e)) {
      // Разговор удалён (404) — сбрасываем на чистый лист.
      history.value = [];
      historyError.value = '';
    } else {
      historyError.value = e instanceof Error ? e.message : t('Не удалось загрузить разговор');
    }
  } finally {
    if (seq === historyRequestSeq) {
      loadingHistory.value = false;
      await scrollToBottom();
    }
  }
}

/** «Новый разговор» очищает и неотправленный вопрос, и локальную ошибку. */
function reset(): void {
  rememberDraft(props.chatId);
  createdChatId = null;
  historyRequestSeq += 1;
  sendRequestSeq += 1;
  actionSeq += 1;
  history.value = [];
  historyError.value = '';
  draft.value = '';
  nextId = 1;
  loadingHistory.value = false;
  sending.value = false;
  runningAction.value = null;
}

async function ask(prompt = draft.value): Promise<void> {
  const question = prompt.trim();
  if (!question || sending.value || loadingHistory.value || !!historyError.value) return;
  const sendSeq = ++sendRequestSeq;
  const historySeq = historyRequestSeq;
  const chatId = props.chatId;
  const stillCurrent = () => sendSeq === sendRequestSeq
    && historySeq === historyRequestSeq && props.chatId === chatId;
  draft.value = '';
  const id = nextId++;
  history.value = appendPending(history.value, id, question);
  sending.value = true;
  await scrollToBottom();
  try {
    const answer = await api.aiChat(question, chatId ? { chatId } : {});
    if (stillCurrent()) {
      history.value = resolveExchange(
        history.value,
        id,
        answer.text,
        answer.actions,
        answer.references,
        answer.piiRedactedCount,
        answer.messageId,
      );
      if (answer.piiRedactedCount && answer.piiRedactedCount > 0 && answer.messageId != null) {
        rememberPiiCount(answer.chatId, answer.messageId, answer.piiRedactedCount);
      }
      if (chatId !== answer.chatId) {
        createdChatId = answer.chatId;
        emit('update:chatId', answer.chatId);
      }
    }
    emit('changed');
  } catch (e) {
    if (stillCurrent()) {
      history.value = failExchange(history.value, id, e instanceof Error ? e.message : t('Не удалось получить ответ'));
    }
  } finally {
    if (sendSeq === sendRequestSeq) {
      sending.value = false;
      await scrollToBottom();
    }
  }
}


function formatPreview(value: Record<string, unknown> | null | undefined): string {
  if (value == null) return t('ничего');
  const parts = Object.entries(value)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => k + ': ' + (typeof v === 'object' ? JSON.stringify(v) : String(v)));
  return parts.length ? parts.join(', ') : t('ничего');
}


async function rateAnswer(exchange: AskExchange, rating: 'up' | 'down'): Promise<void> {
  if (exchange.messageId == null) return;
  try {
    await api.aiFeedback(exchange.messageId, rating);
  } catch {
    // Оценка необязательна: если сбор трасс выключен, сервер ответит 404.
  }
}

/** Выполнить то, что ассистент предложил, — от имени человека и по его нажатию. */
async function runAction(exchange: AskExchange, action: AiAction, index: number): Promise<void> {
  if (runningAction.value || exchange.doneActions.includes(index)) return;
  const seq = historyRequestSeq;
  const chatId = props.chatId;
  const currentActionSeq = ++actionSeq;
  runningAction.value = `${exchange.id}:${index}`;
  try {
    if (action.proposalId == null) {
      throw new Error(t('Предложение устарело. Повторите запрос ассистенту.'));
    }
    await api.aiAct(action.proposalId, 'confirm');
    if (seq === historyRequestSeq && props.chatId === chatId) {
      history.value = markActionDone(history.value, exchange.id, index);
    }
    emit('changed');
  } catch (e) {
    const message = e instanceof Error ? e.message : t('Не удалось выполнить действие');
    if (seq === historyRequestSeq && props.chatId === chatId) {
      history.value = markActionFailed(history.value, exchange.id, index, message);
    }
  } finally {
    if (currentActionSeq === actionSeq) runningAction.value = null;
  }
}

async function rejectAction(exchange: AskExchange, action: AiAction, index: number): Promise<void> {
  if (runningAction.value || exchange.doneActions.includes(index) || action.proposalId == null) return;
  const seq = historyRequestSeq;
  const chatId = props.chatId;
  runningAction.value = `${exchange.id}:${index}`;
  try {
    await api.aiAct(action.proposalId, 'reject');
    if (seq === historyRequestSeq && props.chatId === chatId) {
      history.value = markActionDone(history.value, exchange.id, index);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : t('Не удалось отклонить действие');
    if (seq === historyRequestSeq && props.chatId === chatId) {
      history.value = markActionFailed(history.value, exchange.id, index, message);
    }
  } finally {
    runningAction.value = null;
  }
}

/**
 * Клик по «#1042» внутри ответа. Ссылки строит renderAnswer, поэтому ловим их
 * одним обработчиком на всю переписку, а не вешаем слушатель на каждую.
 */
function openRecordLinkFromEvent(e: Event): void {
  const link = (e.target as HTMLElement | null)?.closest('.ai-record-link');
  const id = Number(link?.getAttribute('data-record-id'));
  if (!link || !Number.isFinite(id)) return;
  e.preventDefault();
  emit('open-record', id);
}

function onAnswerClick(e: MouseEvent): void {
  openRecordLinkFromEvent(e);
}

function onAnswerKeydown(e: KeyboardEvent): void {
  openRecordLinkFromEvent(e);
}

function isWikiReference(ref: AiRecordRef): boolean {
  return ref.kind === 'wiki' || ref.objectTypeKey === 'wiki';
}

function openReference(ref: AiRecordRef): void {
  if (isWikiReference(ref)) {
    emit('open-wiki', ref.id, ref.space === 'helpdesk' ? 'helpdesk' : 'wiki');
    return;
  }
  emit('open-record', ref.id);
}

/** Enter отправляет, Shift+Enter — перевод строки (обычное поведение чатов). */
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    void ask();
  }
}

watch(() => props.chatId, (id, previous) => {
  // Сервер только что присвоил ID нашей беседе: ответ уже есть на экране.
  // Повторная загрузка истории могла затереть следующий быстрый вопрос.
  if (id !== null && id === createdChatId) { createdChatId = null; return; }
  createdChatId = null;
  if (id != null) rememberDraft(previous);
  draft.value = id != null ? drafts.get(id) ?? '' : '';
  if (id != null) drafts.delete(id);
  void loadHistory(id);
}, { immediate: true });

// sending — панели ✦: пока первый ответ не пришёл, номера разговора ещё нет,
// и «во весь экран» открыло бы пустой лист вместо этого разговора.
defineExpose({ focus: focusInput, reset, sending });
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col">
    <!-- Делегируем клики и Enter/Space по ссылкам .ai-record-link внутри v-html ответов. -->
    <div
      ref="listEl"
      role="log"
      aria-live="polite"
      :aria-label="t('Переписка с ассистентом')"
      :class="['min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto py-2', listClass]"
      @click="onAnswerClick"
      @keydown.enter="onAnswerKeydown"
      @keydown.space="onAnswerKeydown"
    >
      <div v-if="loadingHistory" class="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ t('Открываю разговор…') }} </div>

      <Banner v-else-if="historyError" tone="danger" data-test="ai-history-error">
        {{ historyError }}
        <template #actions>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="h-6 border-current/30 bg-transparent px-2 text-current hover:border-current/50 hover:bg-current/10"
            @click="loadHistory(props.chatId)"
          >{{ t('Повторить') }}</Button>
        </template>
      </Banner>

      <!-- Пустой экран объясняет ассистента примерами, а не списком умений. -->
      <div v-else-if="!history.length" class="min-w-0 space-y-3 py-2">
        <div class="flex items-start gap-3 rounded-xl border border-border bg-muted/30 p-3">
          <GlassIcon name="ai" :size="32" class="shrink-0" />
          <div class="min-w-0 space-y-1">
            <p class="text-sm font-medium">{{ t('Спросите про работу — отвечу по вашим данным') }}</p>
            <p class="text-xs leading-relaxed text-muted-foreground"> {{ t('Ищу задачи, сделки, контакты и доски; открываю карточки; считаю и сравниваю. Создать задачу, написать комментарий или сменить статус могу тоже — но сначала покажу, что собираюсь сделать, и дождусь вашего нажатия.') }} </p>
          </div>
        </div>

        <div class="flex min-w-0 flex-col gap-1.5" data-test="ai-suggestions">
          <Button
            v-for="s in SUGGESTIONS"
            :key="s.text"
            type="button"
            variant="outline"
            size="sm"
            :title="s.text"
            class="flex h-auto w-full min-w-0 max-w-full justify-start gap-2.5 overflow-hidden rounded-card px-3 py-2 text-left text-sm font-normal motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="ask(s.text)"
          >
            <GlassIcon :name="s.icon" :size="18" class="shrink-0" />
            <span class="min-w-0 flex-1 truncate">{{ s.text }}</span>
            <ArrowUpRight class="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        </div>
      </div>

      <div v-for="ex in history" :key="ex.id" class="space-y-2">
        <div
          v-if="ex.prompt"
          class="ml-auto max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm text-primary-foreground shadow-sm"
        >
          {{ ex.prompt }}
        </div>

        <div v-if="ex.loading" class="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 class="size-4 animate-spin" /> {{ t('Думаю…') }} </div>
        <Banner v-else-if="ex.error" tone="danger" class="max-w-[92%]">
          {{ ex.error }}
        </Banner>
        <!-- Разметку строит renderAnswer и дополнительно очищает DOMPurify. -->
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div
          v-else-if="ex.answer"
          class="ai-answer max-w-[92%] rounded-card rounded-bl-sm border border-border bg-card px-3.5 py-2.5 text-sm text-foreground shadow-card"
          v-html="safeAnswerHtml(ex.answer)"
        ></div>
        <div v-if="ex.answer && ex.messageId" class="flex gap-1" data-testid="ai-feedback">
          <Button type="button" size="xs" variant="ghost" @click="rateAnswer(ex, 'up')">👍</Button>
          <Button type="button" size="xs" variant="ghost" @click="rateAnswer(ex, 'down')">👎</Button>
        </div>

        <!-- Индикатор защиты ПДн (152-ФЗ): виден, когда данные маскировались перед вызовом LLM. -->
        <div
          v-if="ex.answer && ex.piiRedactedCount && ex.piiRedactedCount > 0"
          class="flex max-w-[92%] items-center"
        >
          <Badge
            variant="soft-success"
            data-test="ai-pii-badge"
            class="gap-1.5 py-0.5 text-xs font-medium"
            :title="t('Email, телефоны, ИНН, СНИЛС и реквизиты были замаскированы перед отправкой в ИИ-модель и восстановлены локально (152-ФЗ)')"
          >
            <ShieldCheck class="size-3.5 shrink-0" aria-hidden="true" /> {{ t('Защищено ПДн:') }} {{ ex.piiRedactedCount }}
          </Badge>
        </div>

        <!-- Записи и статьи базы знаний, которых ассистент касался: ответ продолжается в карточке или статье. -->
        <div v-if="ex.references?.length" class="flex max-w-[92%] flex-wrap gap-1.5">
          <Button
            v-for="r in ex.references"
            :key="`${isWikiReference(r) ? 'wiki' : 'record'}-${r.id}`"
            type="button"
            variant="secondary"
            size="xs"
            :data-test="isWikiReference(r) ? `ai-wiki-ref-${r.id}` : `ai-record-ref-${r.id}`"
            class="group h-auto min-h-7 max-w-full justify-start gap-1.5 px-2.5 py-1 text-left font-normal [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :title="r.title"
            @click="openReference(r)"
          >
            <BookOpen v-if="isWikiReference(r)" class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span v-else class="font-mono text-xs text-muted-foreground">#{{ r.id }}</span>
            <span class="min-w-0 max-w-[18rem] truncate">{{ r.title }}</span>
            <span v-if="isWikiReference(r)" class="shrink-0 rounded bg-background px-1.5 py-0.5 text-xs text-muted-foreground">
              {{ r.space === 'helpdesk' ? t('Поддержка') : t('Компания') }}
            </span>
            <span v-else-if="r.statusName" class="shrink-0 rounded bg-background px-1.5 py-0.5 text-xs text-muted-foreground">
              {{ r.statusName }}
            </span>
            <ArrowUpRight class="size-3 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden="true" />
          </Button>
        </div>

        <!-- Предложенные действия: пока не нажали — не сделано ничего. -->
        <div v-if="ex.actions?.length" class="max-w-[92%] space-y-1.5">
          <div
            v-for="(action, i) in ex.actions"
            :key="`${ex.id}-${i}`"
            class="flex items-start gap-2 rounded-xl border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm"
          >
            <span class="min-w-0 flex-1">
              {{ action.title }}
              <span v-if="action.details" class="mt-1 block text-xs text-muted-foreground">{{ action.details }}</span>
              <span v-if="action.preview" class="mt-1 block text-xs text-muted-foreground" data-testid="ai-action-preview">
                <span class="block">{{ t('Было') }}: {{ formatPreview(action.preview.before) }}</span>
                <span class="block">{{ t('Станет') }}: {{ formatPreview(action.preview.after) }}</span>
              </span>
            </span>
            <span
              v-if="ex.doneActions.includes(i)"
              class="flex shrink-0 items-center gap-1 text-xs font-medium text-status-success-fg"
            >
              <Check class="size-3.5" /> {{ t('сделано') }} </span>
            <Button
              v-else
              type="button"
              size="xs"
              variant="secondary"
              class="shrink-0 gap-1 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :disabled="runningAction !== null"
              @click="runAction(ex, action, i)"
            >
              <Loader2 v-if="runningAction === `${ex.id}:${i}`" class="size-3.5 animate-spin" />
              <Play v-else class="size-3.5" /> {{ t('Сделать') }} </Button>
            <Button
              v-if="!ex.doneActions.includes(i)"
              type="button"
              size="xs"
              variant="ghost"
              class="shrink-0"
              :disabled="runningAction !== null"
              @click="rejectAction(ex, action, i)"
            >{{ t('Отклонить') }}</Button>
          </div>
          <p v-if="ex.actionError" class="flex items-start gap-1.5 text-xs text-destructive">
            <AlertTriangle class="mt-0.5 size-3.5 shrink-0" /> {{ ex.actionError }}
          </p>
        </div>
      </div>
    </div>

    <form class="flex items-end gap-2 border-t border-border pt-3" @submit.prevent="ask()">
      <Textarea
        ref="inputEl"
        v-model="draft"
        rows="1"
        :placeholder="t('Спросите что-нибудь…')"
        :aria-label="t('Вопрос ассистенту')"
        autocomplete="off"
        spellcheck="false"
        class="max-h-32 min-h-9 flex-1 resize-none"
        :disabled="sending || loadingHistory || !!historyError"
        @keydown="onKeydown"
      />
      <Button type="submit" variant="default" size="icon" :disabled="sending || loadingHistory || !!historyError || !draft.trim()" :aria-label="t('Отправить')">
        <Loader2 v-if="sending" class="size-4 animate-spin" />
        <Send v-else class="size-4" />
      </Button>
    </form>
  </div>
</template>

<style scoped>
/*
 * Оформление размеченного ответа. Стили скоупятся на компонент, а разметка
 * приходит из v-html — поэтому :deep, иначе классы-хеши до неё не доедут.
 */
.ai-answer :deep(p) { margin: 0 0 0.5rem; }
.ai-answer :deep(p:last-child) { margin-bottom: 0; }
.ai-answer :deep(h3) { margin: 0.25rem 0 0.4rem; font-size: 0.875rem; font-weight: 600; }
.ai-answer :deep(ul),
.ai-answer :deep(ol) { margin: 0 0 0.5rem; padding-left: 1.15rem; }
.ai-answer :deep(ul) { list-style: disc; }
.ai-answer :deep(ol) { list-style: decimal; }
.ai-answer :deep(li) { margin: 0.15rem 0; }
.ai-answer :deep(ul:last-child),
.ai-answer :deep(ol:last-child) { margin-bottom: 0; }
.ai-answer :deep(code) {
  padding: 0.05rem 0.3rem;
  border-radius: 0.25rem;
  /* Токены заданы в oklch: обёртка hsl() вокруг var() недействительна, и фон
     кода в ответах пропадал (особенно заметно в тёмной теме). */
  background: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8125rem;
}
.ai-answer :deep(a) { color: var(--primary); text-decoration: underline; text-underline-offset: 2px; }
.ai-answer :deep(a.ai-record-link) { font-weight: 500; text-decoration: none; }
.ai-answer :deep(a.ai-record-link:hover) { text-decoration: underline; }
</style>
