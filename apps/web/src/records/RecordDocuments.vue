<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Вкладка «Документы» карточки записи: список сгенерированных версий + генерация по шаблону.
// Бэкенд: api.recordDocuments / generateDocument / deleteDocument; шаблоны —
// api.documentTemplates(objectTypeKey) (применимые к типу записи).
// Просмотр html-документа БЕЗОПАСЕН: content показывается как экранированный текст
// в <pre> (без v-html), markdown/text — также как текст.
import { computed, ref, watch } from 'vue';
import { PRINT_FORMS_SETTINGS } from '@avateam/shared';
import { api, type GeneratedDocument, type DocumentTemplate } from '../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { FileText, Plus, Eye, Download, Trash2 } from '@/components/icons';
import { FORMAT_LABELS, formatDateTime, downloadDocument } from './document-utils';
import { downloadAttachment } from '../documents/api';
import { t as tr } from '@/i18n';

const props = defineProps<{
  recordId: number;
  objectTypeKey: string;
  /** Карточка: без активных печатных шаблонов и без документов блок не показывается (жучок №161). */
  hideWhenUnused?: boolean;
}>();
const emit = defineEmits<{ availability: [available: boolean] }>();

const documents = ref<GeneratedDocument[]>([]);
const templates = ref<DocumentTemplate[]>([]);
const loading = ref(false);
const error = ref('');

// выбранный шаблон для генерации (id как строка — value Select)
const selectedTemplateId = ref<string>('');
const generating = ref(false);

// активные шаблоны, применимые к типу записи (бэк уже фильтрует по type).
// Шаблоны Word здесь не формируются — у них своя панель «Договоры по шаблонам»;
// сервер их уже не отдаёт, фильтр — на случай старого ответа.
const activeTemplates = computed(() => templates.value.filter((t) => t.isActive && t.format !== 'docx'));
const available = computed(() => !props.hideWhenUnused || loading.value || Boolean(error.value)
  || activeTemplates.value.length > 0 || documents.value.length > 0);

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

function canPreview(doc: GeneratedDocument): boolean {
  return doc.format !== 'docx' && (doc.attachmentId == null || Boolean(doc.content));
}

let loadSeq = 0;

async function load(recordId: number, typeKey: string): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = '';
  selectedTemplateId.value = '';
  try {
    const [docs, tpls] = await Promise.all([
      api.recordDocuments(recordId),
      api.documentTemplates(typeKey),
    ]);
    if (seq !== loadSeq || recordId !== props.recordId || typeKey !== props.objectTypeKey) return;
    documents.value = docs;
    templates.value = tpls;
  } catch (e) {
    if (seq !== loadSeq || recordId !== props.recordId || typeKey !== props.objectTypeKey) return;
    error.value = message(e);
    documents.value = [];
    templates.value = [];
  } finally {
    if (seq === loadSeq && recordId === props.recordId && typeKey === props.objectTypeKey) {
      loading.value = false;
      emit('availability', available.value);
    }
  }
}

// --- просмотр документа в модалке ---
const viewing = ref<GeneratedDocument | null>(null);
const showView = computed({
  get: () => viewing.value != null,
  set: (open: boolean) => { if (!open) viewing.value = null; },
});

function openView(doc: GeneratedDocument): void {
  viewing.value = doc;
}

watch(
  () => [props.recordId, props.objectTypeKey] as const,
  ([id, key]) => {
    viewing.value = null;
    void load(id, key);
  },
  { immediate: true },
);

async function generate(): Promise<void> {
  const templateId = Number(selectedTemplateId.value);
  if (!Number.isInteger(templateId) || templateId <= 0) {
    toast.error(tr('Выберите шаблон'));
    return;
  }
  if (!activeTemplates.value.some((tpl) => tpl.id === templateId)) {
    selectedTemplateId.value = '';
    toast.error(tr('Шаблон недоступен для генерации'));
    return;
  }
  const targetId = props.recordId;
  const targetTypeKey = props.objectTypeKey;
  generating.value = true;
  try {
    const doc = await api.generateDocument(targetId, templateId);
    if (targetId !== props.recordId) return;
    documents.value = [doc, ...documents.value];
    selectedTemplateId.value = '';
    toast.success(tr('Документ сгенерирован'));
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(message(e));
      const status = typeof e === 'object' && e !== null && 'status' in e ? (e as { status?: unknown }).status : undefined;
      if (status === 400 || status === 404 || status === 409) {
        selectedTemplateId.value = '';
        void api.documentTemplates(targetTypeKey).then((tpls) => {
          if (targetId === props.recordId && targetTypeKey === props.objectTypeKey) {
            templates.value = tpls;
            emit('availability', available.value);
          }
        }).catch(() => { /* ignore refresh failure */ });
      }
    }
  } finally {
    if (targetId === props.recordId) generating.value = false;
  }
}

async function remove(doc: GeneratedDocument): Promise<void> {
  const targetId = props.recordId;
  if (!(await confirmAction(
    tr('Удалить документ «{v0}»?', { v0: doc.name }),
    {
      effect: tr('Документ будет удалён из карточки.'),
      scope: tr('Выбранный документ; запись останется.'),
      undo: tr('Восстановления нет. Сохраните нужную копию перед удалением.'),
    },
    { destructive: true, confirmLabel: tr('Удалить') },
  )) || targetId !== props.recordId) return;
  try {
    await api.deleteDocument(doc.id);
    if (targetId !== props.recordId) return;
    documents.value = documents.value.filter((d) => d.id !== doc.id);
    toast.success(tr('Документ удалён'));
  } catch (e) {
    if (targetId === props.recordId) toast.error(message(e));
  }
}

async function download(doc: GeneratedDocument): Promise<void> {
  // Word-документ — файл во вложении: качаем его, а не текст под видом .docx.
  if (doc.attachmentId) {
    try {
      await downloadAttachment(doc.attachmentId, /\.docx$/i.test(doc.name) ? doc.name : `${doc.name}.docx`);
    } catch (e) {
      toast.error(message(e));
    }
    return;
  }
  downloadDocument(doc.name, doc.content, doc.format);
}
</script>

<template>
  <div v-if="available" class="flex min-h-0 flex-1 flex-col gap-4">
    <!-- генерация по шаблону -->
    <div class="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-3">
      <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Сгенерировать') }}</span>
      <div class="min-w-0 flex-1">
        <Select
          :model-value="selectedTemplateId"
          @update:model-value="selectedTemplateId = ($event as string) ?? ''"
        >
          <SelectTrigger class="h-9 text-sm">
            <SelectValue :placeholder="tr('Выберите шаблон…')" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="t in activeTemplates" :key="t.id" :value="String(t.id)">{{ t.name }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Button
        type="button"
        variant="default"
        size="sm"
        class="h-9 shrink-0"
        :disabled="generating || !selectedTemplateId"
        @click="generate"
      >
        <Plus class="size-4" /> {{ tr('Сгенерировать') }} </Button>
    </div>

    <p v-if="!loading && !activeTemplates.length" class="text-xs text-muted-foreground"> {{ tr('Нет активных печатных форм для этого типа. Их заводит администратор: «') }}{{ PRINT_FORMS_SETTINGS }}».
    </p>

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
    </Banner>

    <!-- пусто -->
    <div v-else-if="!documents.length" class="grid place-items-center px-6 py-14 text-center">
      <div class="max-w-xs">
        <span class="mx-auto mb-3 grid size-14 place-items-center rounded-2xl bg-muted text-muted-foreground">
          <FileText class="size-7" />
        </span>
        <p class="text-sm font-medium text-foreground">{{ tr('Документов нет') }}</p>
        <p class="mt-1 text-xs text-muted-foreground"> {{ tr('Выберите шаблон выше и нажмите «Сгенерировать», чтобы создать версию документа.') }} </p>
      </div>
    </div>

    <!-- список документов -->
    <ul v-else class="flex flex-col gap-2">
      <li
        v-for="doc in documents"
        :key="doc.id"
        class="flex items-center gap-3 rounded-card border border-border bg-card px-3 py-2.5 transition-colors hover:bg-row-hover"
      >
        <span class="grid size-9 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          <FileText class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium text-foreground" :title="doc.name">{{ doc.name }}</p>
          <p class="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Badge variant="outline" class="px-1.5 py-0 font-normal">{{ tr(FORMAT_LABELS[doc.format]) }}</Badge>
            <span>{{ formatDateTime(doc.createdAt) }}</span>
          </p>
        </div>
        <ButtonGroup :attached="false" :aria-label="tr('Действия с документом')" class="shrink-0 gap-1">
          <Button
            v-if="canPreview(doc)"
            type="button"
            variant="ghost"
            size="icon-sm"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            :aria-label="tr('Просмотр')"
            @click="openView(doc)"
          >
            <Eye class="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            :aria-label="tr('Скачать')"
            @click="download(doc)"
          >
            <Download class="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="shrink-0 text-muted-foreground opacity-60 hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] hover:opacity-100"
            :aria-label="tr('Удалить')"
            @click="remove(doc)"
          >
            <Trash2 class="size-4" />
          </Button>
        </ButtonGroup>
      </li>
    </ul>

    <!-- модалка просмотра: html/markdown/text показываем как экранированный текст (без XSS) -->
    <Dialog v-model:open="showView">
      <DialogContent class="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle class="flex items-center gap-2">
            <span class="truncate">{{ viewing?.name }}</span>
            <Badge v-if="viewing" variant="outline" class="shrink-0 font-normal">
              {{ tr(FORMAT_LABELS[viewing.format]) }}
            </Badge>
          </DialogTitle>
        </DialogHeader>
        <div class="max-h-[60vh] overflow-auto rounded-md border bg-muted/30 p-3">
          <pre
            class="whitespace-pre-wrap break-words font-mono text-sm leading-relaxed text-foreground"
            v-text="viewing?.content ?? ''"
          ></pre>
        </div>
        <div class="flex justify-end">
          <Button v-if="viewing" type="button" size="sm" variant="outline" @click="download(viewing)">
            <Download class="size-4" /> {{ tr('Скачать') }} </Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
