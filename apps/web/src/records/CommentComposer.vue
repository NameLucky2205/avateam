<script setup lang="ts">
// Форма комментария. Ввод — редактор с форматированием и упоминаниями
// (RichCommentEditor): «@» — человек, «#» — запись. Прежнее самодельное
// автодополнение по textarea заменено им целиком.
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Sparkles, Send, Lock, X, Reply, Paperclip, Loader2 } from '@/components/icons';
import { api, type RecordAttachment } from '../api';
import type { MentionUser } from './record-detail';
import { browserDraftStore, clearDraft, loadDraft, saveDraft } from './comment-draft';
// Редактор грузится отдельным куском: он тянет за собой ProseMirror и нужен
// только при открытой карточке, а не на каждом экране приложения.
import { ImageMarkupDialog, useImageMarkup } from './use-image-markup';
import { t } from '@/i18n';
const RichCommentEditor = defineAsyncComponent(() => import('./RichCommentEditor.vue'));

const props = defineProps<{
  /** Пользователи для @автодополнения (с login). */
  users: readonly MentionUser[];
  recordId?: number;
  /** На чей комментарий отвечаем (null — обычный комментарий верхнего уровня). */
  replyToAuthor?: string | null;
  /** ИИ-черновик доступен только для верхнего уровня записи. */
  aiBusy?: boolean;
  sending?: boolean;
  /**
   * Ключ черновика (номер записи): набранное сохраняется и возвращается при
   * повторном открытии записи (GitLab #88, comment-draft.ts). Нет ключа —
   * черновик живёт, только пока открыт редактор.
   */
  draftKey?: string | null;
  /** Для обращений (ticket): по умолчанию «Внутренний» и не сбрасывается после отправки. */
  defaultInternal?: boolean;
  /** Встроен внутрь единого переключаемого блока карточки обращения. */
  embedded?: boolean;
}>();

const emit = defineEmits<{
  (e: 'send', payload: { text: string; html: string; isHidden: boolean; attachmentIds: number[] }): void;
  (e: 'ai-draft'): void;
  (e: 'cancel-reply'): void;
}>();

const defaultInternal = computed(() => Boolean(props.defaultInternal));
const internal = ref(defaultInternal.value);
// Тип берём у самого компонента: defineAsyncComponent его скрывает.
type EditorApi = {
  read: () => { html: string; text: string };
  clear: () => void;
  focus: () => void;
  setText: (text: string) => void;
  setHtml: (html: string) => void;
  appendText?: (text: string) => void;
};
const editorRef = ref<EditorApi | null>(null);
const pendingInserts: string[] = [];
// Пустой ли черновик — редактор сообщает через своё состояние; держим копию,
// чтобы кнопка «Отправить» включалась и выключалась без опроса каждого нажатия.
const hasText = ref(false);
const files = ref<RecordAttachment[]>([]);
const uploading = ref(false);
const uploadError = ref('');
const fileInput = ref<HTMLInputElement | null>(null);
const { markup, finishMarkup, prepareFile } = useImageMarkup();
let uploadGeneration = 0;

function discardDraftFiles(targetRecordId = props.recordId): void {
  const orphaned = files.value;
  files.value = [];
  if (!targetRecordId || !orphaned.length) return;
  for (const file of orphaned) {
    void api.deleteRecordAttachment?.(targetRecordId, file.id, file.version ?? 1)?.catch(() => {});
  }
}

async function removeDraftFile(file: RecordAttachment): Promise<void> {
  if (props.sending) return;
  files.value = files.value.filter((item) => item.id !== file.id);
  const recordId = props.recordId;
  if (!recordId) return;
  try {
    await api.deleteRecordAttachment?.(recordId, file.id, file.version ?? 1);
  } catch {
    // Файл уже мог быть удалён на сервере; из черновика он убран.
  }
}

watch(() => props.recordId, (_nextId, prevId) => {
  finishMarkup();
  uploadGeneration += 1;
  pendingInserts.length = 0;
  if (files.value.length && prevId != null) {
    discardDraftFiles(prevId);
  } else {
    files.value = [];
  }
  uploadError.value = '';
  uploading.value = false;
  internal.value = defaultInternal.value;
});
watch(defaultInternal, (val) => {
  internal.value = val;
});

async function uploadFiles(selected: FileList | File[] | null): Promise<void> {
  if (!selected?.length || !props.recordId || uploading.value || props.sending) return;
  const batch = Array.from(selected);
  if (batch.length + files.value.length > 20) {
    uploadError.value = t('К комментарию можно прикрепить до 20 файлов');
    return;
  }
  const recordId = props.recordId;
  const generation = uploadGeneration;
  uploading.value = true;
  uploadError.value = '';
  try {
    for (const picked of batch) {
      const file = await prepareFile(picked);
      if (generation !== uploadGeneration) return;
      if (!file) continue;
      const attached = await api.uploadRecordAttachment(recordId, file, { draft: true });
      if (generation !== uploadGeneration) {
        void api.deleteRecordAttachment?.(recordId, attached.id, attached.version ?? 1)?.catch(() => {});
        return;
      }
      files.value = [...files.value, attached];
    }
  } catch (e) {
    if (generation === uploadGeneration) {
      uploadError.value = e instanceof Error ? e.message : t('Не удалось прикрепить файл. Повторите загрузку');
    }
  } finally {
    if (generation === uploadGeneration) uploading.value = false;
    if (fileInput.value) fileInput.value.value = '';
  }
}

function onPaste(event: ClipboardEvent): void {
  if (!props.recordId || !event.clipboardData?.files.length) return;
  event.preventDefault();
  void uploadFiles(event.clipboardData.files);
}

function onDragover(event: DragEvent): void {
  if (props.recordId && event.dataTransfer?.types.includes('Files')) event.preventDefault();
}

function onDrop(event: DragEvent): void {
  if (!props.recordId || !event.dataTransfer?.files.length) return;
  event.preventDefault();
  void uploadFiles(event.dataTransfer.files);
}

const draftStore = browserDraftStore();

let draftVersion = 0;
function onEditorInput(): void {
  draftVersion++;
  const draft = editorRef.value?.read();
  hasText.value = Boolean(draft?.text);
  if (props.draftKey && draft) saveDraft(draftStore, props.draftKey, draft.html, draft.text);
}

function applyInsertText(editor: EditorApi, trimmed: string): void {
  if (typeof editor.appendText === 'function') {
    editor.appendText(trimmed);
  } else {
    const current = editor.read().text.trim();
    const next = current ? `${current}\n\n${trimmed}` : trimmed;
    editor.setText(next);
  }
  const draft = editor.read();
  hasText.value = Boolean(draft.text);
  if (props.draftKey) saveDraft(draftStore, props.draftKey, draft.html, draft.text);
}

/*
 * Черновик записи — в редактор, когда редактор готов и когда сменилась запись.
 * Текст прежней записи к этому времени уже сохранён под её ключом (на каждом
 * вводе), поэтому замена содержимого его не теряет.
 */
watch([() => props.draftKey, editorRef], ([key, editor], prev) => {
  if (prev && key !== prev[0]) pendingInserts.length = 0;
  if (!editor) return;
  const html = key ? loadDraft(draftStore, key) : null;
  editor.setHtml(html ?? '');
  if (pendingInserts.length) {
    const queued = pendingInserts.splice(0);
    for (const item of queued) applyInsertText(editor, item);
  } else {
    hasText.value = Boolean(editor.read().text);
  }
}, { immediate: true });

function send(): void {
  if (!canSend.value) return;
  const draft = editorRef.value?.read();
  emit('send', {
    text: draft?.text || t('Файлы'), html: draft?.html || '', isHidden: internal.value,
    attachmentIds: files.value.map((file) => file.id),
  });
}

/** Родитель подтверждает сохранение: при ошибке текст и файлы остаются для повтора. */
function sent(): void {
  draftVersion++;
  pendingInserts.length = 0;
  editorRef.value?.clear();
  if (props.draftKey) clearDraft(draftStore, props.draftKey);
  hasText.value = false;
  // Не сбрасываем internal обратно в false после отправки (DANGEROUS_DEFAULT #3):
  // если пользователь явно включил внутренний режим, следующая заметка останется внутренней.
  files.value = [];
  uploadError.value = '';
}

const canSend = computed(() => !props.sending && !uploading.value && (hasText.value || files.value.length > 0));

defineExpose({
  draftVersion: () => draftVersion,
  /** Заполнить черновик извне (ИИ-черновик возвращает текст). */
  setDraft(text: string): void {
    draftVersion++;
    pendingInserts.length = 0;
    editorRef.value?.setText(text);
    hasText.value = Boolean(text.trim());
  },
  /** Вставить фрагмент в черновик (например, статью из Базы знаний), сохраняя форматирование и упоминания (#668). */
  insertText(value: string): void {
    const trimmed = value.trim();
    if (!trimmed) return;
    draftVersion++;
    const editor = editorRef.value;
    if (!editor) {
      pendingInserts.push(trimmed);
      hasText.value = true;
      return;
    }
    applyInsertText(editor, trimmed);
  },
  focus(): void { editorRef.value?.focus(); },
  sent,
  /** Набран ли неотправленный текст или файлы — карточка предупреждает о нём при закрытии. */
  hasDraft(): boolean { return Boolean(editorRef.value?.read().text) || files.value.length > 0; },
  /** Есть ли прикреплённые файлы, которые не переживут закрытие карточки. */
  hasDraftFiles(): boolean { return files.value.length > 0; },
  /** Есть ли набранный текст (сохраняется в localStorage). */
  hasDraftText(): boolean { return Boolean(editorRef.value?.read().text); },
  /** Удалить непривязанные черновые вложения на сервере и очистить список. */
  discardDraftFiles,
});
</script>

<template>
  <div
    class="shrink-0 transition-colors max-md:max-h-[40dvh] max-md:overflow-y-auto"
    :class="[
      embedded ? 'p-3' : 'p-4 max-md:p-3',
      internal
        ? (embedded
          ? 'bg-[var(--tone-warning-bg)] ring-1 ring-inset ring-[var(--tone-warning-border)]'
          : 'border-t-2 border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] ring-1 ring-inset ring-[var(--tone-warning-border)]')
        : (embedded ? 'bg-card' : 'border-t'),
    ]"
    data-comment-composer
    @paste.capture="onPaste"
    @dragover="onDragover"
    @drop="onDrop"
  >
    <ImageMarkupDialog v-if="markup" v-bind="markup" @finish="finishMarkup" />
    <!-- пометка внутреннего режима -->
    <Banner
      v-if="internal"
      tone="warning"
      class="mb-2 items-center px-2.5 py-1 text-xs font-medium"
      data-test="comment-internal-banner"
    >
      <template #icon><Lock class="size-3.5" /></template> {{ t('Только для команды (клиент не увидит)') }} </Banner>
    <!-- индикатор «ответ на …» -->
    <div
      v-if="replyToAuthor"
      class="mb-2 flex items-center justify-between rounded-md bg-muted/60 px-2.5 py-1.5 text-xs"
    >
      <span class="flex items-center gap-1.5 text-muted-foreground">
        <Reply class="size-3.5" /> {{ t('Ответ на') }} <span class="font-medium text-foreground">{{ replyToAuthor }}</span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="size-6 shrink-0 text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :title="t('Отменить ответ')"
        :aria-label="t('Отменить ответ')"
        @click="emit('cancel-reply')"
      ><X class="size-3.5" /></Button>
    </div>

    <RichCommentEditor
      ref="editorRef"
      :users="users"
      @input="onEditorInput"
      @submit="send"
    />

    <div v-if="files.length" class="mt-2 flex flex-wrap gap-1.5" :aria-label="t('Файлы комментария')">
      <span v-for="file in files" :key="file.id" class="inline-flex max-w-full items-center gap-1 rounded-md border py-0.5 pl-2 pr-1 text-xs">
        <Paperclip class="size-3.5 shrink-0" /><span class="truncate">{{ file.filename }}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          :aria-label="t('Убрать {v0} из комментария', { v0: file.filename })"
          :disabled="sending"
          class="size-6 shrink-0 rounded [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="removeDraftFile(file)"
        ><X class="size-3.5" /></Button>
      </span>
    </div>
    <p v-if="uploadError" class="mt-2 text-xs text-destructive" role="alert">{{ uploadError }}</p>

    <div class="mt-2 flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-3 max-md:contents">
        <input ref="fileInput" type="file" multiple class="hidden" :aria-label="t('Прикрепить файлы к комментарию')" @change="uploadFiles(($event.target as HTMLInputElement).files)" />
        <Button v-if="recordId" type="button" variant="outline" size="sm" :disabled="uploading || sending" @click="fileInput?.click()">
          <Loader2 v-if="uploading" class="size-4 animate-spin" /><Paperclip v-else class="size-4" />
          {{ uploading ? t('Загрузка…') : t('Файлы') }}
        </Button>
        <Button
          v-if="!replyToAuthor"
          type="button"
          variant="outline"
          size="sm"
          :disabled="aiBusy"
          @click="emit('ai-draft')"
        >
          <Sparkles class="size-4" /> {{ aiBusy ? t('Генерация…') : t('ИИ-черновик') }}
        </Button>
        <label class="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground select-none">
          <Checkbox :model-value="internal" @update:model-value="internal = $event === true" /> {{ t('Внутренний') }} </label>
      </div>
      <Button
        type="button"
        size="sm"
        :variant="internal ? 'secondary' : 'default'"
        class="ml-auto"
        :class="internal ? 'border border-[var(--tone-warning-border)]' : ''"
        :disabled="!canSend"
        @click="send"
      >
        <Lock v-if="internal" class="size-4" /><Send v-else class="size-4" />
        {{ internal ? t('Сохранить заметку') : t('Отправить') }}
      </Button>
    </div>
  </div>
</template>
