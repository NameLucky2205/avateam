<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Loader2 } from '@/components/icons';
import { api, type OfficePreview, type RecordAttachment } from '../api';
import { previewKind } from './attachment-browser';
import AttachmentImage from './AttachmentImage.vue';
import { t } from '@/i18n';

const props = defineProps<{ attachment: RecordAttachment; recordId?: number; current?: boolean }>();
const emit = defineEmits<{ (e: 'revised'): void; (e: 'commented'): void }>();
const image = ref<Blob | null>(null);
const office = ref<OfficePreview | null>(null);
let controller: AbortController | null = null;
const loading = ref(false);
const error = ref('');
const url = ref('');
const text = ref('');
const kind = computed(() => props.attachment ? previewKind(props.attachment) : null);
const xlsxMaxCols = computed(() => {
  if (office.value?.kind !== 'xlsx') return 0;
  return office.value.rows.reduce((max, row) => Math.max(max, row.cells.length), 0);
});
function paddedCells(cells: readonly string[]): string[] {
  const width = xlsxMaxCols.value;
  if (cells.length >= width) return [...cells];
  return [...cells, ...Array.from({ length: width - cells.length }, () => '')];
}
let generation = 0;
function clear(): void {
  generation++;
  controller?.abort();
  office.value = null;
  image.value = null;
  if (url.value) URL.revokeObjectURL(url.value);
  url.value = '';
  text.value = '';
  loading.value = false;
  error.value = '';
}
watch(() => props.attachment, async (attachment) => {
  clear();
  if (!attachment) return;
  if (!attachment.hasContent) { error.value = t('Содержимое файла не перенесено.'); return; }
  if (!kind.value) { error.value = t('Для этого формата предпросмотр недоступен. Скачайте файл, чтобы открыть его.'); return; }
  const maximum = kind.value === 'text' ? 2 * 1024 * 1024 : 20 * 1024 * 1024;
  if (attachment.size > maximum) { error.value = t('Файл слишком большой для предпросмотра. Скачайте его, чтобы открыть.'); return; }
  const request = generation;
  loading.value = true;
  controller = new AbortController();
  try {
    if (kind.value === 'docx' || kind.value === 'xlsx') {
      const preview = await api.previewOffice(attachment.id, attachment.version ?? 1, controller.signal);
      if (request === generation) office.value = preview;
      return;
    }
    const blob = await api.downloadAttachment(attachment.id, attachment.version, controller.signal);
    if (request !== generation) return;
    if (blob.size > maximum) throw new Error(t('Файл слишком большой для предпросмотра. Скачайте его, чтобы открыть.'));
    if (kind.value === 'text') {
      const content = await blob.text();
      if (request === generation) text.value = content;
    } else {
      if (kind.value === 'pdf') {
        // Chromium блокирует свой PDF-просмотрщик в sandbox. Не передаём ему
        // URL сервера или произвольный MIME, только проверенный PDF в новом Blob.
        const header = await blob.slice(0, 8).text();
        if (request !== generation) return;
        if (!/^%PDF-[12]\.\d$/.test(header)) throw new Error(t('Содержимое файла не соответствует формату PDF.'));
        if (navigator.pdfViewerEnabled === false) throw new Error(t('Браузер не поддерживает просмотр PDF. Скачайте файл, чтобы открыть его.'));
      }
      if (kind.value === 'image') image.value = blob;
      // MIME задаётся по разрешённому формату, а не по недоверенному ответу.
      url.value = URL.createObjectURL(new Blob([blob], { type: kind.value === 'pdf' ? 'application/pdf' : (attachment.mimeType ?? 'application/octet-stream').split(';')[0]!.trim() }));
    }
  } catch (cause) {
    if (request === generation) error.value = cause instanceof Error ? cause.message : t('Не удалось открыть файл');
  } finally { if (request === generation) loading.value = false; }
}, { immediate: true });
onBeforeUnmount(clear);
</script>

<template>
  <div class="min-h-0 min-w-0 flex-1 overflow-auto break-words">
    <div v-if="loading" role="status" class="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" />{{ t('Открываем файл…') }}</div>
    <p v-else-if="error" role="alert" class="py-6 text-sm text-muted-foreground">{{ error }}</p>
    <AttachmentImage v-else-if="kind === 'image' && url && image && recordId"
      :key="`${recordId}:${attachment.id}:${attachment.version}`" :url="url" :blob="image" :attachment="attachment"
      :record-id="recordId" :current="current === true" @revised="emit('revised')" @commented="emit('commented')" />
    <img v-else-if="kind === 'image' && url" :src="url" :alt="attachment.filename" class="mx-auto max-h-[60vh] max-w-full object-contain" />
    <iframe v-else-if="kind === 'pdf' && url" :src="url" :title="attachment.filename" referrerpolicy="no-referrer" class="h-[60vh] w-full rounded border" />
    <pre v-else-if="kind === 'text'" class="whitespace-pre-wrap break-words rounded bg-muted p-4 text-sm">{{ text }}</pre>
    <template v-else-if="office">
      <p class="mb-2 text-xs text-muted-foreground">
        <template v-if="office.kind === 'docx'">{{ t('Только текст, без оформления и изображений.') }}</template>
        <template v-else>{{ t('Первый видимый лист «') }}{{ office.sheet }}{{ t('». Только сохранённые значения, без вычисления формул и форматирования.') }}</template>
        <strong v-if="office.truncated"> {{ t('Показана часть документа. Скачайте файл для полного просмотра.') }}</strong>
      </p>
      <pre v-if="office.kind === 'docx'" class="whitespace-pre-wrap break-words rounded bg-muted p-4 text-sm">{{ office.text || t('Нет текста для просмотра.') }}</pre>
      <p v-else-if="!office.rows.length" class="text-sm text-muted-foreground">{{ t('На листе нет данных.') }}</p>
      <div v-else class="max-h-[55vh] overflow-auto">
        <table class="w-full border-collapse text-sm" :aria-label="office.sheet">
          <tbody>
            <tr v-for="(row, index) in office.rows" :key="index">
              <th scope="row" class="border bg-muted p-1 text-right text-xs">{{ row.number }}</th>
              <td v-for="(cell, column) in paddedCells(row.cells)" :key="column" class="min-w-20 max-w-xs whitespace-pre-wrap border px-2 py-1">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
