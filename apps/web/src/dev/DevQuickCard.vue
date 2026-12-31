<script setup lang="ts">
// Быстрое создание задачи в колонке — цепочка Weeek «название → исполнитель →
// срок», свёрнутая в маленькую форму внизу колонки.
//
// Исполнитель и срок здесь не для галочки: у задачи в этой системе они
// обязательны, и форма честно спрашивает их сразу, а не отдаёт ошибку сервера
// после набранного названия.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../api';
import { currentUser } from '../auth';
import { ImageMarkupDialog, useImageMarkup } from '../records/use-image-markup';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { confirmAction } from '@/lib/action-help';
import { consentHelp, moveWithReopenConsent } from './closed-placement';
import { Loader2, Paperclip, Plus, X } from '@/components/icons';
import { type Person } from '../lib/people';
import AssigneePicker from './AssigneePicker.vue';
import { isImage, pickPastedFiles, remainingAfterUpload } from './paste-files';
import { quickCardDueHint } from './quick-card-hints';
import { beginQuickCardSubmission, quickCardDraftKey, quickCardSubmission, readQuickCardDraft, writeQuickCardDraft } from './quick-card-draft';
import { t } from '@/i18n';

const props = defineProps<{
  projectId: number | null;
  boardId: number;
  columnId: number;
  users: Person[];
  /** Последний день спринта доски (YYYY-MM-DD); null — у доски нет даты окончания. */
  sprintEndsOn?: string | null;
  /** Форма сразу раскрыта — в окне «Новая задача» на «Моей работе» (GitLab #388). */
  startOpen?: boolean;
}>();

/** id — задача, которую завели здесь; нет — отправка закончилась в уже закрытой форме. */
const emit = defineEmits<{ (e: 'created', recordId?: number): void; (e: 'closed'): void }>();

const open = ref(props.startOpen);
watch(open, (now) => { if (!now) emit('closed'); });
const draftKey = computed(() => quickCardDraftKey(currentUser.value?.id, props));
const draftText = ref(readQuickCardDraft(draftKey.value));
const submission = computed(() => quickCardSubmission(draftKey.value));
const stored = ref(true);
let editVersion = 0;
let scopeVersion = 0;
const title = computed({
  get: () => draftText.value,
  set: (text: string) => {
    editVersion++;
    if (submission.value) submission.value.edited = true;
    draftText.value = text;
    stored.value = writeQuickCardDraft(draftKey.value, text);
  },
});
/** Исполнители задачи: список, а не один человек (жучок №59). */
const assigneeIds = ref<number[]>([]);

function toggleAssignee(id: number): void {
  assigneeIds.value = assigneeIds.value.includes(id)
    ? assigneeIds.value.filter((x) => x !== id)
    : [...assigneeIds.value, id];
}
const dueAt = ref('');
const localSaving = ref(false);
const saving = computed(() => localSaving.value || !!submission.value);

// Когда запрос завершился в уже закрытой форме, обновляем её новый экземпляр.
// Сохранение в исходной форме завершается ниже, после загрузки вложений.
watch(submission, (pending, finished) => {
  if (pending || localSaving.value || !finished?.created || finished.key !== draftKey.value) return;
  if (!finished.edited && draftText.value === finished.sent) draftText.value = '';
  emit('created');
}, { flush: 'sync' });

// Для задачи «Разработки» достаточно названия: исполнителя и срок назначают
// на планировании, а не в момент записи мысли. В остальных разделах правило
// прежнее — оно проверяется на сервере.
const ready = computed<boolean>(() => title.value.trim().length > 0);

/*
 * Что будет с исполнителем и сроком, если поля не трогать (жучок №218).
 *
 * Пустое «— исполнитель —» читалось как «задача будет ничья», а пустой срок —
 * как «срок обязателен, но не спросили». На деле исполнителем станет автор
 * (сервер, records.ts: withDefaultDevAssignee), а срок задаче «Разработки»
 * даёт спринт: на доске с датой окончания — её конец, на доске без неё — никакой.
 */
const dueHint = computed<string>(() => quickCardDueHint(props.sprintEndsOn ?? null, dueAt.value));

function start(): void {
  open.value = true;
  // Ничего не подставляем: подставленный исполнитель — это назначение
  // человека, который об этом не просил, а срок «через неделю» — выдуманный
  // дедлайн, по которому потом считают просрочку.
}

function close(): void {
  draftGeneration++;
  finishMarkup();
  open.value = false;
  assigneeIds.value = [];
  dueAt.value = '';
  clearPending();
}

/*
 * Файлы из буфера: снимок экрана прикладывают к задаче в тот же момент, когда
 * её записывают, — иначе приходится создать задачу, найти её на доске, открыть
 * и только там приложить картинку.
 *
 * Записи ещё нет, цеплять не к чему, поэтому файл держим рядом с формой и
 * отправляем сразу после создания задачи. Превью — objectURL, его положено
 * отзывать: иначе вкладка удерживает картинки до перезагрузки.
 */
interface Pending {
  key: number;
  file: File;
  name: string;
  /** Миниатюра для картинок; у прочих файлов — null, показываем скрепку. */
  preview: string | null;
}

const pending = ref<Pending[]>([]);
const preparingFiles = ref(0);
/** Ключи вложений, ожидающих отправки в текущем сохранении; удаление снимает их с очереди (#744). */
const pendingUploadKeys = new Set<number>();
const uploadingKey = ref<number | null>(null);
let draftGeneration = 0;
let nextKey = 0;

function onPaste(e: ClipboardEvent): void {
  const files = [...(e.clipboardData?.files ?? [])];
  // Обычный текст пусть вставляется как вставлялся.
  if (files.length === 0) return;
  e.preventDefault();
  take(files);
}

/*
 * Файл можно и перетащить: снимок из «Просмотра» или документ из папки в буфер
 * не кладут — их тянут мышью. Подсветка нужна, чтобы было видно, куда бросать.
 */
const dragOver = ref(false);

function onDrop(e: DragEvent): void {
  dragOver.value = false;
  const files = [...(e.dataTransfer?.files ?? [])];
  if (files.length === 0) return;
  e.preventDefault();
  take(files);
}

/** Принять файлы: отсеять негодные и положить плашками под полем ввода. */
const { markup, finishMarkup, prepareFile } = useImageMarkup();
async function take(files: readonly File[]): Promise<void> {
  if (markup.value) return;
  const { accepted, tooBig } = pickPastedFiles([...files]);
  for (const name of tooBig) toast.error(t('«{v0}» больше 50 МБ — такой файл сервер не примет', { v0: name }));
  if (accepted.length === 0) return;

  const generation = draftGeneration;
  preparingFiles.value++;
  try {
    for (const item of accepted) {
      const file = await prepareFile(item.file);
      if (!open.value || generation !== draftGeneration) return;
      if (!file) continue;
      pending.value = [...pending.value, { key: nextKey++, file, name: file.name, preview: isImage(file) ? URL.createObjectURL(file) : null }];
    }
  } finally {
    preparingFiles.value--;
  }
}

function dropPending(key: number): void {
  if (uploadingKey.value === key) return;
  pendingUploadKeys.delete(key);
  const gone = pending.value.find((p) => p.key === key);
  if (gone?.preview) URL.revokeObjectURL(gone.preview);
  pending.value = pending.value.filter((p) => p.key !== key);
}

function clearPending(): void {
  for (const p of pending.value) if (p.preview) URL.revokeObjectURL(p.preview);
  pending.value = [];
}

// Vue может переиспользовать компонент при смене доски или пользователя.
// Восстановление обходит setter — старый текст никогда не пишется под новым ключом.
watch(draftKey, key => {
  scopeVersion++;
  localSaving.value = false;
  close();
  draftText.value = readQuickCardDraft(key);
  stored.value = true;
}, { flush: 'sync' });

onBeforeUnmount(() => { scopeVersion++; draftGeneration++; clearPending(); });

/**
 * Создать задачу.
 *
 * `keepOpen` — серия: Enter оставляет форму открытой, чтобы записать подряд
 * несколько мыслей, как в Weeek. Кнопка «Создать» форму закрывает: она
 * оставалась висеть над колонкой, и было непонятно, создалась задача или нет
 * (жучок №64).
 */
async function save({ keepOpen = false }: { keepOpen?: boolean } = {}): Promise<void> {
  if (!ready.value || saving.value || preparingFiles.value || markup.value) return;
  localSaving.value = true;
  const files = [...pending.value];
  for (const p of files) pendingUploadKeys.add(p.key);
  const scope = scopeVersion;
  const author = currentUser.value?.id;
  const version = editVersion;
  const sent = title.value;
  const finishSubmission = beginQuickCardSubmission(draftKey.value, sent);
  const task = {
    columnId: props.columnId, title: sent.trim(), assigneeIds: [...assigneeIds.value],
    // 23:59 выбранного дня в поясе организации поставит сервер.
    dueAt: dueAt.value || null,
  };
  try {
    // В полную по WIP-лимиту колонку — с согласием; сервер проверяет до
    // создания задачи, так что отказ ничего не создаёт (GitLab #107).
    let recordId = 0;
    const created = await moveWithReopenConsent(async (opts) => {
      if (scope !== scopeVersion) throw new Error(t('Форма задачи закрыта'));
      ({ recordId } = await api.boards.quickCard({
        ...task,
        ...(opts?.overWip ? { overWip: true } : {}),
      }));
    }, (message, kind) => scope === scopeVersion && confirmAction(message, consentHelp(kind)));
    if (!created) return;

    // Саму задачу уже создали. Сбой вложений или перезагрузка во время их
    // отправки не должны вернуть отправленный текст и породить дубль.
    finishSubmission(true);
    if (scope === scopeVersion) {
      if (version === editVersion) draftText.value = '';
      if (assigneeIds.value.length === task.assigneeIds.length
        && assigneeIds.value.every((id, index) => id === task.assigneeIds[index])) assigneeIds.value = [];
      if ((dueAt.value || null) === task.dueAt) dueAt.value = '';
    }

    /*
     * Задача уже создана, поэтому упавшую загрузку не выдаём за отмену: говорим,
     * что именно не доехало, и оставляем такой файл в форме — его можно
     * приложить повторно, не набирая задачу заново.
     */
    const failed: Pending[] = [];
    for (const p of files) {
      // Убранный пользователем во время сохранения или WIP-подтверждения файл не отправляем (#744).
      if (!pendingUploadKeys.delete(p.key)) continue;
      // Переключение доски не отменяет отправку файлов уже созданной задачи.
      // При выходе из аккаунта или смене пользователя отправку прекращаем.
      if (author == null || currentUser.value?.id !== author) return;
      uploadingKey.value = p.key;
      try {
        await api.uploadRecordAttachment(recordId, p.file);
        if (p.preview) URL.revokeObjectURL(p.preview);
      } catch {
        failed.push(p);
      } finally {
        if (uploadingKey.value === p.key) uploadingKey.value = null;
      }
    }
    // Даже если пользователь успел переключить доску, сообщаем о недоехавших вложениях (#745).
    if (failed.length > 0 && author != null && currentUser.value?.id === author) {
      toast.error(t('Задача создана, но не приложилось: {v0}', { v0: failed.map((p) => p.name).join(', ') }));
    }
    // Файл, вставленный, пока задача сохранялась, в отправку не попал — он
    // остаётся в форме, а не пропадает вместе с заменой списка (аудит QA, L7).
    if (scope !== scopeVersion) return;
    pending.value = remainingAfterUpload(pending.value, files, failed);

    emit('created', recordId);
    // Форму держим открытой на серии и пока в ней остались файлы — недоехавшие
    // или вставленные во время сохранения: закрытие спрятало бы их с формой.
    if (!keepOpen && !title.value && !preparingFiles.value && !markup.value && pending.value.length === 0) open.value = false;
  } catch (e) {
    if (scope === scopeVersion) toast.error(e instanceof Error ? e.message : t('Не удалось создать задачу'));
  } finally {
    for (const p of files) pendingUploadKeys.delete(p.key);
    finishSubmission(false);
    if (scope === scopeVersion) localSaving.value = false;
  }
}

/** «Новая задача» в шапке экрана «Спринт» раскрывает эту же форму. */
defineExpose({ openForm: start });
</script>

<template>
  <div>
    <ImageMarkupDialog v-if="markup" v-bind="markup" @finish="finishMarkup" />
    <Button
      v-if="!open"
      type="button"
      variant="ghost"
      size="xs"
      class="h-auto w-full justify-start gap-1.5 rounded-md px-2 py-1.5 font-normal text-muted-foreground hover:bg-background hover:text-foreground motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
      @click="start"
    >
      <Plus class="size-3.5" /> {{ title.trim() ? t('Задача · Черновик') : t('Задача') }}
    </Button>

    <!-- Вставку и перетаскивание ловим на всей форме: файл кладут, не целясь
         в поле ввода. -->
    <div
      v-else
      class="space-y-1.5 rounded-md border bg-background p-2 transition-colors"
      :class="dragOver ? 'border-primary bg-primary/5' : 'border-border'"
      @paste="onPaste"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="onDrop"
    >
      <textarea
        v-model="title"
        rows="2"
        class="w-full resize-none rounded border-0 bg-transparent p-0 text-sm outline-none placeholder:text-muted-foreground"
        :placeholder="t('Что сделать? Снимок можно вставить или перетащить сюда')"
        autofocus
        @keydown.enter.exact.prevent="save({ keepOpen: true })"
        @keydown.esc.prevent="close"
      ></textarea>
      <div v-if="title.trim()" class="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
        <span>{{ stored ? t('Текст сохранён в этом браузере') : t('Текст сохранится только до ухода с доски') }}</span>
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto p-0 text-xs font-normal text-muted-foreground underline hover:text-foreground"
          @click="title = ''"
        >{{ t('Сбросить черновик') }}</Button>
      </div>

      <!-- Что приложится к задаче. Пока её нет, файлы ждут здесь. -->
      <ul v-if="pending.length" class="flex flex-wrap gap-1">
        <li
          v-for="p in pending"
          :key="p.key"
          class="flex max-w-full items-center gap-1 rounded border border-border bg-muted/40 py-0.5 pl-0.5 pr-1"
        >
          <img v-if="p.preview" :src="p.preview" :alt="p.name" class="size-6 rounded object-cover" />
          <Paperclip v-else class="mx-1 size-3.5 shrink-0 text-muted-foreground" />
          <span class="min-w-0 truncate text-xs" :title="p.name">{{ p.name }}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 rounded text-muted-foreground hover:bg-background hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :disabled="uploadingKey === p.key"
            :aria-label="t('Убрать {v0}', { v0: p.name })"
            @click="dropPending(p.key)"
          >
            <X class="size-3.5" />
          </Button>
        </li>
      </ul>
      <div class="grid min-w-0 grid-cols-1 gap-1.5">
        <!-- Исполнителей сразу несколько и с аватарками: в выпадающем списке
             однофамильцы различались только строкой имени (жучки №51, №59). -->
        <AssigneePicker
          class="min-w-0 w-full"
          :people="users"
          :selected="assigneeIds"
          :placeholder="t('Исполнитель: вы')"
          @toggle="toggleAssignee"
        />
        <input
          v-model="dueAt"
          type="date"
          class="h-7 min-w-0 w-full rounded border border-control bg-background px-1 text-xs"
          :aria-label="t('Срок задачи')"
          :aria-describedby="`quick-card-due-hint-${columnId}`"
        />
        <p :id="`quick-card-due-hint-${columnId}`" class="text-xs leading-snug text-muted-foreground">{{ dueHint }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          variant="default"
          size="xs"
          class="gap-1 rounded-md disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3"
          :disabled="!ready || saving || preparingFiles > 0"
          :title="t('Создать и закрыть форму')"
          @click="save()"
        >
          <Loader2 v-if="saving" class="size-3 animate-spin" /> {{ t('Создать') }} </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="rounded-md text-muted-foreground hover:bg-muted [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :aria-label="t('Закрыть форму')"
          @click="close"
        >
          <X class="size-3.5" />
        </Button>
        <!-- Серия задач подряд никуда не делась — она на Enter. -->
        <span class="text-xs text-muted-foreground">{{ t('Enter — создать и ввести ещё') }}</span>
      </div>
    </div>
  </div>
</template>
