<script setup lang="ts">
/**
 * Ответ клиенту в мессенджер из карточки обращения.
 *
 * Отдельно от комментария и заметно иначе: комментарий видят только
 * сотрудники, а этот текст уходит клиенту от имени бота, через которого он
 * написал. Перепутать их — значит отправить клиенту внутреннюю переписку.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { fillReplyTemplate, type ReplyTemplate } from '@avateam/shared';
import { currentUser } from '../auth';
import { Send } from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { req } from '../http';
import { t as tr } from '@/i18n';

/** compact — в окне «Ответить» из списка обращений (AVA-61486); embedded — внутри вкладок единого композера карточки. */
const props = defineProps<{ recordId: number; channel: string; clientName?: string | null; compact?: boolean; embedded?: boolean; sourceActionId?: number }>();

/*
 * Шаблоны ответов (Настройки → Обращения): одни на всех, грузим при каждом
 * открытии поля.
 *
 * Было (аудит 16.10.2026): шаблоны кэшировались на уровне модуля до
 * перезагрузки страницы — новый шаблон администратора оператор не видел, а
 * ошибка загрузки глушилась пустым списком, и выпадающий список молча пропадал.
 */
const templates = ref<ReplyTemplate[]>([]);
const templatesError = ref<string | null>(null);
async function loadTemplates(): Promise<void> {
  try {
    const loaded = await req<ReplyTemplate[]>('/api/helpdesk/reply-templates');
    templates.value = Array.isArray(loaded) ? loaded : [];
    templatesError.value = null;
  } catch (e) {
    templatesError.value = e instanceof Error ? e.message : tr('Не удалось загрузить шаблоны ответов');
  }
}
onMounted(loadTemplates);
// Карточка переиспользует поле при переходе к другому обращению — это тоже «открытие».
watch(() => props.recordId, loadTemplates);

/** Вставить шаблон: в пустое поле — целиком, к набранному — с новой строки. */
function insertTemplate(id: unknown): void {
  if (typeof id !== 'string' || !id) return;
  const tpl = templates.value.find((t) => t.id === id);
  if (!tpl) return;
  const filled = fillReplyTemplate(tpl.text, {
    clientName: props.clientName ?? null, ticketNumber: props.recordId, operatorName: currentUser.value?.name ?? null,
  });
  text.value = text.value.trim() ? `${text.value.trimEnd()}\n${filled}` : filled;
}
const emit = defineEmits<{ (e: 'sent'): void }>();

const CLIENT_REPLY_DRAFT_PREFIX = 'avateam.client-reply-draft.';
function replyDraftKey(recordId: number): string {
  return `${CLIENT_REPLY_DRAFT_PREFIX}${recordId}`;
}
function loadReplyDraft(recordId: number): string {
  try {
    return localStorage.getItem(replyDraftKey(recordId)) ?? '';
  } catch {
    return '';
  }
}
function saveReplyDraft(recordId: number, value: string): void {
  try {
    if (!value.trim()) localStorage.removeItem(replyDraftKey(recordId));
    else localStorage.setItem(replyDraftKey(recordId), value);
  } catch {
    /* приватный режим */
  }
}

const text = ref(loadReplyDraft(props.recordId));
const draftSourceId = ref(props.sourceActionId);
const changed = computed(() => Boolean(text.value.trim()) && draftSourceId.value !== props.sourceActionId);
let operationId: string | undefined;
let draftVersion = 0;
let sourceVersion = 0;
let hydrating = false;
watch(text, (value, previous) => {
  if (!hydrating) {
    if (!previous.trim()) draftSourceId.value = props.sourceActionId;
    saveReplyDraft(props.recordId, value);
  }
  draftVersion++;
  operationId = undefined;
}, { flush: 'sync' });
function reviewDraft(): void {
  draftSourceId.value = props.sourceActionId;
  operationId = undefined;
  draftVersion++;
}
watch(() => props.recordId, (nextId) => {
  draftVersion++;
  operationId = undefined;
  draftSourceId.value = props.sourceActionId;
  hydrating = true;
  text.value = loadReplyDraft(nextId);
  hydrating = false;
}, { flush: 'sync' });
watch(() => props.sourceActionId, () => {
  // Даже пустой редактор мог ждать черновик ИИ к предыдущему сообщению.
  // Уже набранный текст остаётся связан со старым входящим до явного выбора.
  sourceVersion++;
}, { flush: 'sync' });
const isEmail = computed(() => props.channel === 'E-mail');
const heading = computed(() => (isEmail.value
  ? tr('Ответ клиенту письмом — уйдёт с ящика поддержки, на который он писал')
  : tr('Ответ клиенту в {v0} — уйдёт от имени бота', { v0: props.channel })));
const sending = ref(false);

async function send(): Promise<void> {
  const value = text.value.trim();
  if (!value || sending.value || changed.value) return;
  const version = ++draftVersion;
  const channel = props.channel;
  sending.value = true;
  try {
    if (isEmail.value) operationId ??= crypto.randomUUID();
    await req(`/api/records/${props.recordId}/client-reply`, {
      method: 'POST', body: JSON.stringify({ text: value, operationId, sourceActionId: draftSourceId.value }),
    });
    if (version !== draftVersion) return;
    text.value = '';
    toast.success(channel === 'E-mail' ? tr('Письмо клиенту поставлено в отправку') : tr('Ответ отправлен клиенту в {v0}', { v0: channel }));
    emit('sent');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Ответ не отправлен'));
  } finally {
    sending.value = false;
  }
}

/**
 * Черновик (например, от ИИ) — в это поле, а не в комментарий: из комментария
 * клиент его не получил бы. Отправляет человек, проверив текст.
 */
function setDraft(value: string): void {
  text.value = value;
}
function insertText(value: string): void {
  const trimmed = value.trim();
  if (!trimmed) return;
  text.value = text.value.trim() ? `${text.value.trimEnd()}\n\n${trimmed}` : trimmed;
}
defineExpose({
  setDraft,
  insertText,
  draftVersion: () => draftVersion + sourceVersion,
  hasDraft: () => Boolean(text.value.trim()),
});

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); }
}
</script>

<template>
  <div
    :class="embedded
      ? 'bg-primary/5 p-3'
      : ['rounded-lg border border-primary/40 bg-primary/5 p-3', compact ? '' : 'mx-5 mb-2']"
  >
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <div class="text-xs font-medium text-primary">{{ heading }}</div>
      <Select
        v-if="templates.length"
        model-value=""
        :disabled="sending"
        @update:model-value="insertTemplate"
      >
        <SelectTrigger class="h-7 w-auto min-w-36 text-xs" :aria-label="tr('Вставить шаблон ответа')">
          <SelectValue :placeholder="tr('Шаблон ответа…')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="t in templates" :key="t.id" :value="t.id">{{ t.title }}</SelectItem>
        </SelectContent>
      </Select>
      <Button
        v-else-if="templatesError"
        type="button"
        variant="link"
        size="xs"
        class="h-auto p-0 text-xs font-normal text-destructive underline-offset-2"
        :title="templatesError"
        @click="loadTemplates"
      > {{ tr('Шаблоны не загрузились — повторить') }} </Button>
    </div>
    <Textarea
      v-model="text"
      rows="2"
      :placeholder="tr('Сообщение клиенту в {v0}…', { v0: channel })"
      :aria-label="tr('Ответ клиенту в {v0}', { v0: channel })"
      :disabled="sending"
      @keydown="onKey"
    />
    <Banner v-if="changed && !sending" tone="warning" class="mt-2 py-2 text-xs"> {{ tr('Появилось другое входящее сообщение. Проверьте получателя и текст.') }} <template #actions>
        <Button type="button" variant="link" size="xs" class="h-auto p-0 text-xs font-normal text-current underline" @click="reviewDraft"> {{ tr('Использовать черновик для нового сообщения') }} </Button>
      </template>
    </Banner>
    <div class="mt-2 flex items-center justify-between gap-2">
      <!-- Было «комментарии ниже видят только сотрудники» — неправда: публичный
           комментарий видит и клиент с личным кабинетом. Верно другое — в
           мессенджер комментарий не уходит. -->
      <span class="text-xs text-muted-foreground">{{ compact || embedded ? '' : tr('Комментарии ниже клиенту не уходят. ') }}{{ tr('Ctrl+Enter — отправить клиенту.') }}</span>
      <Button type="button" variant="default" size="sm" :disabled="sending || changed || !text.trim()" @click="send">
        <Send class="size-4" />{{ sending ? tr('Отправляем…') : tr('Отправить клиенту') }}
      </Button>
    </div>
  </div>
</template>
