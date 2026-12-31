<script setup lang="ts">
// Вкладка «Файлы» карточки записи: вложения, перенесённые из писем.
// Загрузка по recordId с обработкой состояний loading / error / empty.
// Скачивание идёт через API с проверкой прав на саму запись. У документов,
// перенесённых из Planfix, показываем распознанное: тип, срок, предмет.
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue';
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { TEMPLATES_SETTINGS } from '@avateam/shared';
import { api, type RecordAttachment } from '../api';
import { templatesApi, type Comparison } from '@/documents/templates/templates-api';
import { toast } from '@/components/ui/sonner';
import {
  Tooltip, TooltipTrigger, TooltipContent, TooltipProvider,
} from '@/components/ui/tooltip';
import {
  Paperclip, Download, FolderOpen, FileSearch, FilePlus2, Pencil, Trash2, Eye,
} from '@/components/icons';
import { formatBytes } from '../mail/mail-types';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { currentUser } from '../auth';
import { attachmentOrigin, canManageAttachment, findSameName } from './attachment-rules';
import { browseAttachments, previewKind, type AttachmentGrouping } from './attachment-browser';
import AttachmentThumbnail from './AttachmentThumbnail.vue';
import { ImageMarkupDialog, useImageMarkup } from './use-image-markup';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  recordId: number;
  /** Тип записи: шаблон, сделанный из файла, будет предлагаться этому типу. */
  objectTypeKey?: string;
  /**
   * Сверять файл с договором/шаблоном — верхняя граница от родителя; решает
   * сервер (право правки записи и не наблюдатель), кнопка — только если
   * согласны оба.
   */
  canCompare?: boolean;
  /** Делать из файла шаблон договора — администратору. */
  canMakeTemplate?: boolean;
}>();
const emit = defineEmits<{
  /** Файл приложили, переименовали или удалили — лента и «История» записи изменились. */
  (e: 'changed'): void;
}>();
const DiffDialog = defineAsyncComponent(() => import('@/documents/templates/DiffDialog.vue'));
const AttachmentPreviewDialog = defineAsyncComponent(() => import('./AttachmentPreviewDialog.vue'));

const attachments = ref<RecordAttachment[]>([]);
const loading = ref(false);
const error = ref('');
const fileQuery = ref('');
const grouping = ref<AttachmentGrouping>('none');
const previewAttachment = ref<RecordAttachment | null>(null);
const comparingVersions = ref(false);
function preview(file: RecordAttachment, compare = false): void {
  comparingVersions.value = compare;
  previewAttachment.value = file;
}
const attachmentGroups = computed(() => browseAttachments(attachments.value, fileQuery.value, grouping.value));
let loadGeneration = 0;

async function load(recordId: number): Promise<void> {
  const request = ++loadGeneration;
  previewAttachment.value = null;
  attachments.value = [];
  loading.value = true;
  error.value = '';
  try {
    const loaded = await api.recordAttachments(recordId, true);
    if (request === loadGeneration) attachments.value = loaded;
  } catch (e) {
    if (request !== loadGeneration) return;
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить файлы');
    attachments.value = [];
  } finally {
    if (request === loadGeneration) loading.value = false;
  }
}

watch(() => props.recordId, (id) => {
  fileQuery.value = '';
  void load(id);
}, { immediate: true });

const serverCanCompare = ref(false);
const compareAllowed = computed(() => !!props.canCompare && serverCanCompare.value);
let compareAccessSeq = 0;
watch(() => [props.recordId, props.canCompare] as const, async ([id, wanted]) => {
  const seq = ++compareAccessSeq;
  serverCanCompare.value = false;
  if (!wanted) return;
  try {
    const res = await templatesApi.access(id);
    if (seq === compareAccessSeq && id === props.recordId) serverCanCompare.value = res.canEdit;
  } catch {
    if (seq === compareAccessSeq && id === props.recordId) serverCanCompare.value = false;
  }
}, { immediate: true });

/*
 * Договор, приложенный к записи, — сверить с шаблоном и нашими редакциями или
 * сделать из него шаблон. Сервер это умел, а кнопок у самого файла не было:
 * сверка шла только через «Загрузить экземпляр клиента» (повторная загрузка).
 */
const isDocx = (att: RecordAttachment): boolean => /\.docx$/i.test(att.filename);
const isContractFile = (att: RecordAttachment): boolean => att.hasContent && /\.(docx|pdf)$/i.test(att.filename);
const busyId = ref<number | null>(null);
const comparison = ref<Comparison | null>(null);
const diffOpen = ref(false);

async function compare(att: RecordAttachment): Promise<void> {
  const targetId = props.recordId;
  busyId.value = att.id;
  try {
    const next = await templatesApi.compare(targetId, att.id);
    if (targetId !== props.recordId) return;
    comparison.value = next;
    diffOpen.value = true;
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(e instanceof Error ? e.message : t('Не удалось сверить файл'));
    }
  } finally {
    if (targetId === props.recordId) busyId.value = null;
  }
}

/*
 * Было (аудит 16.10.2026): шаблон из вложения молча становился виден всем
 * сотрудникам, хотя само вложение видели лишь те, кому видна запись; тост
 * обещал «поля отметьте в настройках», а отмечать там нечего — шаблон без
 * {{…}} даёт копию файла. Стало: предупреждение до создания и честный тост.
 */
async function makeTemplate(att: RecordAttachment): Promise<void> {
  const targetId = props.recordId;
  const name = await openPromptDialog({
    title: t('Новый шаблон договора'),
    message: t('Название шаблона договора:'),
    defaultValue: att.filename.replace(/\.docx$/i, ''),
    required: true,
    confirmLabel: t('Продолжить'),
  });
  if (name == null || !name.trim() || targetId !== props.recordId) return;
  if (!(await confirmAction(t('Сделать шаблоном «{v0}»?', { v0: name.trim() }), {
    effect: t('Текст файла станет виден всем сотрудникам: по шаблону сможет формировать договоры любой, кто правит записи этого типа.'),
    scope: t('Копия файла в шаблонах договоров. Вложение и запись не меняются; исходный файл шаблона скачивает только администратор.'),
    undo: t('Выключите шаблон в «{v0}».', { v0: TEMPLATES_SETTINGS }),
  })) || targetId !== props.recordId) return;
  busyId.value = att.id;
  try {
    const template = await templatesApi.fromAttachment(att.id, name.trim(), props.objectTypeKey ?? null);
    if (targetId !== props.recordId) return;
    const fieldCount = template.current?.fields.length ?? 0;
    toast.success(fieldCount
      ? t('Шаблон «{v0}» создан, полей для подстановки: {v1}', { v0: template.name, v1: fieldCount })
      : t('Шаблон «{v0}» создан, но полей в нём нет — договор по нему будет копией файла. ', { v0: template.name })
        + t('Вставьте поля {{…}} в файл и загрузите новую версию в настройках шаблонов.'));
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(e instanceof Error ? e.message : t('Не удалось сделать шаблон'));
    }
  } finally {
    if (targetId === props.recordId) busyId.value = null;
  }
}

/*
 * Файл кладут в запись прямо отсюда.
 *
 * Вложения приезжали только из писем: приложить договор к записи было нечем —
 * ни кнопки, ни перетаскивания, хотя маршрут загрузки на сервере есть.
 */
const uploading = ref(false);
const dragOver = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const versionInput = ref<HTMLInputElement | null>(null);
const versionTarget = ref<RecordAttachment | null>(null);
let controller: AbortController | null = null;

function chooseVersion(att: RecordAttachment): void {
  versionTarget.value = att;
  versionInput.value?.click();
}

function versionChosen(event: Event): void {
  const input = event.target as HTMLInputElement;
  const target = versionTarget.value;
  versionTarget.value = null;
  if (target && input.files?.length) void uploadFiles(input.files, target);
  input.value = '';
}

/*
 * Повтор: файл с тем же именем уже есть (жучок №177).
 *
 * Повторная загрузка молча давала второй неотличимый элемент списка. Теперь
 * спрашиваем, добавить ли версию, оставить оба или не загружать.
 */
type DuplicateChoice = 'replace' | 'keep' | 'skip';
const duplicate = ref<{ name: string; canReplace: boolean } | null>(null);
let resolveDuplicate: ((choice: DuplicateChoice) => void) | null = null;

function askDuplicate(name: string, canReplace: boolean): Promise<DuplicateChoice> {
  duplicate.value = { name, canReplace };
  return new Promise((resolve) => { resolveDuplicate = resolve; });
}

function answerDuplicate(choice: DuplicateChoice): void {
  duplicate.value = null;
  resolveDuplicate?.(choice);
  resolveDuplicate = null;
}

const viewer = computed(() => (currentUser.value ? { id: currentUser.value.id, role: currentUser.value.role } : null));

const { markup, finishMarkup, prepareFile } = useImageMarkup();
function cancelUpload(): void {
  finishMarkup();
  controller?.abort();
  versionTarget.value = null;
  answerDuplicate('skip');
}
watch(() => props.recordId, cancelUpload);
onBeforeUnmount(cancelUpload);

async function uploadFiles(files: FileList | File[] | null, revision?: RecordAttachment): Promise<void> {
  const list = [...(files ?? [])];
  if (!list.length || uploading.value) return;
  const recordId = props.recordId;
  const request = new AbortController();
  controller = request;
  uploading.value = true;
  error.value = '';
  let changed = false;
  try {
    for (const picked of list) {
      if (request.signal.aborted) break;
      const file = await prepareFile(picked);
      if (request.signal.aborted || recordId !== props.recordId) break;
      if (!file) continue;
      const same = revision ?? findSameName(attachments.value, picked.name) ?? findSameName(attachments.value, file.name);
      const choice = revision ? 'replace' : same ? await askDuplicate(file.name, same.canRevise === true) : 'keep';
      if (request.signal.aborted) break;
      if (choice === 'skip') continue;
      if (choice === 'replace' && same) {
        await api.uploadAttachmentVersion(recordId, same.id, same.version ?? 1, file, request.signal);
      } else {
        await api.uploadRecordAttachment(recordId, file, { signal: request.signal });
      }
      changed = true;
      if (request.signal.aborted || recordId !== props.recordId) break;
      await load(recordId);
    }
  } catch (e) {
    if (!request.signal.aborted && recordId === props.recordId) {
      error.value = e instanceof Error ? e.message : t('Не удалось загрузить файл');
    }
  } finally {
    controller = null;
    uploading.value = false;
    if (fileInput.value) fileInput.value.value = '';
    if (changed && recordId === props.recordId && !request.signal.aborted) emit('changed');
  }
}

/*
 * Своё вложение: переименовать и удалить (жучок №175). Ошибочно приложенный
 * файл раньше оставался в записи навсегда — у файла была только «Скачать».
 */
const renamingId = ref<number | null>(null);
const renameDraft = ref('');

watch(() => props.recordId, () => {
  diffOpen.value = false;
  comparison.value = null;
  busyId.value = null;
  renamingId.value = null;
  renameDraft.value = '';
});

function startRename(att: RecordAttachment): void {
  renamingId.value = att.id;
  renameDraft.value = att.filename;
}

function cancelRename(): void {
  renamingId.value = null;
  renameDraft.value = '';
}

async function saveRename(att: RecordAttachment): Promise<void> {
  const targetId = props.recordId;
  const name = renameDraft.value.trim();
  if (renamingId.value !== att.id) return;
  cancelRename();
  if (!name || name === att.filename) return;
  try {
    const res = await api.renameRecordAttachment(targetId, att.id, name, att.version);
    if (targetId !== props.recordId) return;
    attachments.value = attachments.value.map((a) => (a.id === att.id ? { ...a, filename: res.filename } : a));
    toast.success(t('Файл переименован'));
    emit('changed');
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(e instanceof Error ? e.message : t('Не удалось переименовать файл'));
    }
  }
}

async function removeFile(att: RecordAttachment): Promise<void> {
  const targetId = props.recordId;
  const all = (att.version ?? 1) > 1 ? t(' и все его версии') : '';
  if (!(await confirmAction(t('Удалить файл «{v0}»{v1}?', { v0: att.filename, v1: all }), {
    effect: t('Файл исчезнет из записи, в ленте останется отметка, кто и когда его удалил.'),
    scope: t('Только этот файл этой записи. Такой же файл в других записях и письмах не затрагивается.'),
    undo: t('Восстановить нельзя — приложите файл заново.'),
  }, { destructive: true, confirmLabel: t('Удалить') })) || targetId !== props.recordId) return;
  busyId.value = att.id;
  try {
    await api.deleteRecordAttachment(targetId, att.id, att.version);
    if (targetId !== props.recordId) return;
    attachments.value = attachments.value.filter((a) => a.id !== att.id);
    toast.success(t('Файл удалён'));
    emit('changed');
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(e instanceof Error ? e.message : t('Не удалось удалить файл'));
    }
  } finally {
    if (targetId === props.recordId) busyId.value = null;
  }
}

function onDrop(ev: DragEvent): void {
  dragOver.value = false;
  void uploadFiles(ev.dataTransfer?.files ?? null);
}

/** Скачивание: токен нужен в заголовке, поэтому качаем через fetch, а не ссылкой. */
async function download(att: RecordAttachment): Promise<void> {
  if (!att.hasContent) return;
  const targetId = props.recordId;
  try {
    const blob = await api.downloadAttachment(att.id, att.version);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = att.filename;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    if (targetId === props.recordId) {
      error.value = e instanceof Error ? e.message : t('Не удалось скачать файл');
    }
  }
}

/** Короткая строка распознанного: тип · номер · срок действия. */
function factsLine(att: RecordAttachment): string {
  const f = att.extracted;
  if (!f) return '';
  const parts: string[] = [];
  if (f.kind) parts.push(f.kind);
  if (f.number) parts.push(`№ ${f.number}`);
  if (f.startAt || f.endAt) {
    parts.push(`${f.startAt ? ru(f.startAt) : '…'} — ${f.endAt ? ru(f.endAt) : '…'}`);
  }
  return parts.join(' · ');
}

function ru(isoDate: string): string {
  const d = new Date(isoDate);
  return Number.isNaN(d.getTime()) ? isoDate : d.toLocaleDateString(intlLocale());
}

/** Дата загрузки файла («ДД.ММ.ГГГГ, ЧЧ:ММ»). */
function formatCreatedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(intlLocale(), {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <ImageMarkupDialog v-if="markup" v-bind="markup" @finish="finishMarkup" />
    <!-- приложить файл: кнопка и зона перетаскивания -->
    <div
      class="mb-3 flex items-center gap-2 rounded-lg border border-dashed px-3 py-2.5 transition-colors"
      :class="dragOver ? 'border-primary bg-primary/5' : 'border-border'"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="onDrop"
    >
      <Paperclip class="size-4 shrink-0 text-muted-foreground" />
      <span class="min-w-0 flex-1 text-xs text-muted-foreground"> {{ t('Перетащите файл сюда или выберите на диске — он останется в записи.') }} </span>
      <input
        ref="fileInput"
        type="file"
        multiple
        class="hidden"
        @change="uploadFiles(($event.target as HTMLInputElement).files)"
      />
      <input ref="versionInput" type="file" class="hidden" @change="versionChosen" @cancel="versionTarget = null" />
      <Button v-if="uploading" type="button" size="sm" variant="outline" @click="cancelUpload">{{ t('Отмена') }}</Button>
      <Button type="button" size="sm" variant="outline" :disabled="uploading" @click="fileInput?.click()">
        {{ uploading ? t('Загружаем…') : t('Приложить файл') }}
      </Button>
    </div>

    <div v-if="attachments.length" class="mb-3 flex flex-wrap items-center gap-2">
      <input v-model="fileQuery" type="search" :aria-label="t('Поиск файлов записи')" :placeholder="t('Найти файл')"
        class="h-9 min-w-40 flex-1 rounded-md border border-control bg-background px-3 text-sm" />
      <Select :model-value="grouping" @update:model-value="grouping = $event as AttachmentGrouping">
        <SelectTrigger class="h-9 w-auto min-w-44 text-sm" :aria-label="t('Группировать файлы')">
          <SelectValue :placeholder="t('Без группировки')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{{ t('Без группировки') }}</SelectItem>
          <SelectItem value="type">{{ t('По виду файла') }}</SelectItem>
          <SelectItem value="source">{{ t('По источнику') }}</SelectItem>
          <SelectItem value="date">{{ t('По дате загрузки') }}</SelectItem>
        </SelectContent>
      </Select>
    </div>

    <!-- загрузка -->
    <div v-if="loading" class="flex flex-col gap-2">
      <div
        v-for="n in 3" :key="n"
        class="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5"
      >
        <div class="size-9 shrink-0 animate-pulse rounded-md bg-skeleton"></div>
        <div class="min-w-0 flex-1 space-y-1.5">
          <div class="h-3.5 w-1/2 animate-pulse rounded bg-skeleton"></div>
          <div class="h-3 w-1/4 animate-pulse rounded bg-skeleton"></div>
        </div>
      </div>
    </div>

    <!-- ошибка -->
    <Banner v-else-if="error" tone="danger">
      {{ error }}
      <template #actions>
        <Button type="button" variant="link" size="xs" class="h-auto p-0 text-current underline" @click="load(recordId)"> {{ t('Обновить список') }} </Button>
      </template>
    </Banner>

    <!-- пусто -->
    <div v-else-if="!attachments.length" class="grid place-items-center px-6 py-14 text-center">
      <div class="max-w-xs">
        <span class="mx-auto mb-3 grid size-14 place-items-center rounded-2xl bg-muted text-muted-foreground">
          <FolderOpen class="size-7" />
        </span>
        <p class="text-sm font-medium text-foreground">{{ t('Файлов нет') }}</p>
        <p class="mt-1 text-xs text-muted-foreground"> {{ t('Приложите файл кнопкой выше или перетащите его сюда. Вложения писем тоже попадают в этот список.') }} </p>
      </div>
    </div>

    <!-- список вложений -->
    <TooltipProvider v-else :delay-duration="200">
      <p v-if="!attachmentGroups.length" role="status" class="py-8 text-center text-sm text-muted-foreground">{{ t('По этому запросу файлов нет.') }}</p>
      <div v-for="group in attachmentGroups" :key="group.key" class="mb-3">
      <h3 v-if="group.label" class="mb-2 text-xs font-semibold text-muted-foreground">{{ group.label }} · {{ group.items.length }}</h3>
      <ul class="flex flex-col gap-2">
        <li
          v-for="att in group.items"
          :key="att.id"
          class="flex flex-wrap items-center gap-2 rounded-card border border-border bg-card px-3 py-2.5 transition-colors hover:bg-row-hover"
        >
          <AttachmentThumbnail :key="recordId + ':' + att.id" :attachment="att" />
          <div class="min-w-0 flex-1 basis-44">
            <input
              v-if="renamingId === att.id"
              v-model="renameDraft"
              class="h-7 w-full rounded-md border border-input bg-background px-2 text-sm"
              :aria-label="t('Новое имя файла')"
              maxlength="200"
              @keydown.enter.prevent="saveRename(att)"
              @keydown.esc.prevent="cancelRename"
              @blur="saveRename(att)"
            />
            <p v-else class="truncate text-sm font-medium text-foreground" :title="att.filename">
              {{ att.filename }}
            </p>
            <span v-if="'isHidden' in att && att.isHidden" class="inline-flex rounded bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">{{ t('Внутренний файл') }}</span>
            <p class="text-xs text-muted-foreground">
              {{ formatBytes(att.size) }} · {{ formatCreatedAt(att.createdAt) }}<template v-if="attachmentOrigin(att)"> · {{ attachmentOrigin(att) }}</template>
            </p>
            <div v-if="att.canRevise || (att.version ?? 1) > 1" class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <Button
                v-if="(att.version ?? 1) > 1"
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 px-0 py-0 text-xs font-normal"
                @click="preview(att, true)"
              > {{ t('Версия') }} {{ att.version }} {{ t('· История и сравнение') }} </Button>
              <Button
                v-if="att.canRevise"
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 px-0 py-0 text-xs font-normal disabled:opacity-50"
                :disabled="uploading || busyId === att.id"
                @click="chooseVersion(att)"
              >{{ t('Новая версия') }}</Button>
            </div>
            <!-- Что распозналось в документе. Показываем только найденное:
                 пустые поля означают, что формулировки в тексте нет. -->
            <p v-if="factsLine(att)" class="mt-1 text-xs text-muted-foreground/80">
              {{ factsLine(att) }}
            </p>
            <p v-if="att.extracted?.subject" class="mt-0.5 line-clamp-2 text-xs text-foreground/80">
              {{ att.extracted.subject }}
            </p>
          </div>
          <ButtonGroup :attached="false" :aria-label="t('Действия с файлом')" class="shrink-0 gap-1">
            <Tooltip v-if="att.hasContent && previewKind(att)">
              <TooltipTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  class="shrink-0 text-muted-foreground hover:text-foreground"
                  :aria-label="t('Предпросмотр файла')"
                  @click="preview(att)"
                >
                  <Eye class="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ t('Предпросмотр') }}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger as-child>
                <span :class="['inline-flex', !att.hasContent ? 'cursor-not-allowed' : '']">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="shrink-0 text-muted-foreground hover:text-foreground"
                    :class="!att.hasContent ? 'opacity-50' : ''"
                    :disabled="!att.hasContent"
                    :aria-label="t('Скачать файл')"
                    @click="download(att)"
                  >
                    <Download class="size-4" />
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {{ att.hasContent ? t('Скачать') : t('Содержимое файла не перенесено') }}
              </TooltipContent>
            </Tooltip>
            <Tooltip v-if="compareAllowed && (att.version ?? 1) === 1 && isContractFile(att)">
              <TooltipTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  class="shrink-0 text-muted-foreground hover:text-foreground"
                  :disabled="busyId === att.id"
                  :aria-label="t('Сверить с шаблоном')"
                  @click="compare(att)"
                >
                  <FileSearch class="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ t('Сверить с шаблоном и нашими редакциями') }}</TooltipContent>
            </Tooltip>
            <Tooltip v-if="canMakeTemplate && (att.version ?? 1) === 1 && att.hasContent && isDocx(att)">
              <TooltipTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  class="shrink-0 text-muted-foreground hover:text-foreground"
                  :disabled="busyId === att.id"
                  :aria-label="t('Сделать шаблоном')"
                  @click="makeTemplate(att)"
                >
                  <FilePlus2 class="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ t('Сделать шаблоном договора') }}</TooltipContent>
            </Tooltip>
            <template v-if="canManageAttachment(att, viewer)">
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="shrink-0 text-muted-foreground hover:text-foreground"
                    :disabled="busyId === att.id"
                    :aria-label="t('Переименовать файл')"
                    @click="startRename(att)"
                  >
                    <Pencil class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Переименовать') }}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="shrink-0 text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
                    :disabled="busyId === att.id"
                    :aria-label="t('Удалить файл')"
                    @click="removeFile(att)"
                  >
                    <Trash2 class="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{{ t('Удалить') }}</TooltipContent>
              </Tooltip>
            </template>
          </ButtonGroup>
        </li>
      </ul>
      </div>
    </TooltipProvider>
    <AttachmentPreviewDialog v-if="previewAttachment" :attachment="previewAttachment" :record-id="recordId"
      :compare="comparingVersions" @download="download" @close="previewAttachment = null"
      @commented="emit('changed')" @revised="load(recordId); emit('changed')" />
    <DiffDialog v-if="comparison" v-model:open="diffOpen" :comparison="comparison" />

    <!-- Тот же файл ещё раз: спрашиваем, а не плодим неотличимые копии (№177). -->
    <Dialog :open="duplicate != null" @update:open="(v: boolean) => { if (!v) answerDuplicate('skip') }">
      <DialogContent class="max-w-md">
        <DialogHeader><DialogTitle>{{ t('Файл уже есть') }}</DialogTitle></DialogHeader>
        <p class="text-sm text-muted-foreground"> {{ t('В записи уже лежит «') }}{{ duplicate?.name }}{{ t('». Что сделать с новым?') }} </p>
        <p v-if="duplicate && !duplicate.canReplace" class="text-xs text-muted-foreground"> {{ t('Добавить новую версию этого файла нельзя. Вы можете загрузить отдельный файл.') }} </p>
        <div class="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="outline" size="default" @click="answerDuplicate('skip')">{{ t('Не загружать') }}</Button>
          <Button type="button" variant="outline" size="default" @click="answerDuplicate('keep')">{{ t('Оставить оба') }}</Button>
          <Button v-if="duplicate?.canReplace" type="button" variant="default" size="default" @click="answerDuplicate('replace')">{{ t('Добавить версию') }}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
