<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Вложения багрепорта: что приложено и как приложить ещё.
//
// Один автоснимок экрана редко объясняет проблему целиком: нужен второй экран,
// файл, который не открылся, или запись шагов. Прикладывать можно и при
// отправке, и потом — разбор часто упирается в «пришлите ещё снимок».
//
// Компонент общий: он же в консоли у разбирающего и в «Моих репортах» у того,
// кто репорт отправил.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { api, type BugReportFile } from '../api';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { toast } from '@/components/ui/sonner';
import { Loader2, Paperclip, Plus, Video, X } from '@/components/icons';
// Разбор буфера общий с быстрой карточкой доски: там те же снимки экрана без
// имени. Потолки свои — см. ниже.
import { pickPastedFiles } from '../dev/paste-files';
import { t } from '@/i18n';

const props = defineProps<{ reportId: number }>();

/*
 * Потолки держим в паре с сервером (BUG_FILE_MAX_BYTES и BUG_FILES_PER_REPORT
 * в apps/api/src/bugs/files.ts). Здесь они нужны, чтобы сказать «нет» до
 * загрузки: отправить гигабайт и получить отказ на десятой минуте — худший
 * способ узнать о лимите.
 *
 * Мегабайты в подписях считаем из той же константы: разъехавшийся текст
 * («до 10 МБ» при потолке в 25) хуже отсутствующего — ему верят.
 */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILE_MB = Math.round(MAX_FILE_BYTES / 1024 / 1024);
const MAX_FILES = 10;

const files = ref<BugReportFile[]>([]);
const loading = ref(true);
const uploading = ref(0);
const dragOver = ref(false);
/** Картинки показываем миниатюрой; ссылка требует токена, поэтому грузим сами. */
const previews = ref<Record<number, string>>({});
let alive = true;

async function load(): Promise<void> {
  loading.value = true;
  try {
    const list = await api.bugReportFiles(props.reportId);
    if (!alive) return;
    files.value = list;
    for (const f of files.value) if (f.isImage || f.isVideo) void loadPreview(f);
  } catch (e) {
    if (alive) toast.error(e instanceof Error ? e.message : t('Не удалось загрузить вложения'));
  } finally {
    if (alive) loading.value = false;
  }
}

async function loadPreview(f: BugReportFile): Promise<void> {
  if (previews.value[f.id]) return;
  try {
    const { blob } = await api.internalFileBlob(f.url);
    if (!alive) return;
    previews.value = { ...previews.value, [f.id]: URL.createObjectURL(blob) };
  } catch {
    // Миниатюра — удобство: файл всё равно останется строкой со скрепкой.
  }
}

/** Открыть вложение в отдельной вкладке (картинку) или скачать (файл). */
async function openFile(f: BugReportFile): Promise<void> {
  try {
    const { blob, filename } = await api.internalFileBlob(f.url);
    const url = URL.createObjectURL(blob);
    if (f.isImage || f.isVideo) {
      window.open(url, '_blank', 'noopener');
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || f.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось открыть файл'));
  }
}

async function upload(picked: readonly File[]): Promise<void> {
  const { accepted, tooBig } = pickPastedFiles([...picked], MAX_FILE_BYTES);
  for (const name of tooBig) toast.error(t('«{v0}» больше {v1} МБ — такой файл сервер не примет', { v0: name, v1: MAX_FILE_MB }));
  if (accepted.length === 0) return;

  /*
   * Лишнее отсекаем здесь же и говорим, сколько влезло: молча загрузить часть
   * и оставить человека гадать, что именно не доехало, нельзя.
   */
  const free = Math.max(0, MAX_FILES - files.value.length);
  if (free === 0) {
    toast.error(t('К репорту уже приложено {v0} файлов', { v0: MAX_FILES }), {
      description: t('Уберите лишние или заведите отдельный репорт.'),
    });
    return;
  }
  const batch = accepted.slice(0, free);
  if (batch.length < accepted.length) {
    toast.warning(t('Приложим {v0} из {v1}: больше {v2} файлов репорт не держит', { v0: batch.length, v1: accepted.length, v2: MAX_FILES }));
  }

  uploading.value += batch.length;
  try {
    for (const { file, name } of batch) {
      try {
        const added = await api.uploadBugReportFile(props.reportId, file);
        files.value = [...files.value, added];
        if (added.isImage || added.isVideo) void loadPreview(added);
      } catch (e) {
        toast.error(`«${name}»: ${e instanceof Error ? e.message : t('не приложился')}`);
      }
    }
  } finally {
    uploading.value -= batch.length;
  }
}

/** Убрать вложение: потолок в десять файлов без этого превратился бы в тупик. */
async function remove(file: BugReportFile): Promise<void> {
  if (!(await confirmAction(t('Убрать «{v0}» из репорта?', { v0: file.filename }), {'effect': t('Вложение будет удалено из сообщения об ошибке.'), 'scope': t('Только выбранный файл.'), 'undo': t('Прикрепите файл заново, если у вас осталась копия.')}))) return;
  try {
    await api.deleteBugReportFile(props.reportId, file.id);
    files.value = files.value.filter((f) => f.id !== file.id);
    const { [file.id]: gone, ...rest } = previews.value;
    if (gone) URL.revokeObjectURL(gone);
    previews.value = rest;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось убрать файл'));
  }
}

function onPaste(e: ClipboardEvent): void {
  const picked = [...(e.clipboardData?.files ?? [])];
  if (picked.length === 0) return;
  e.preventDefault();
  void upload(picked);
}

function onDrop(e: DragEvent): void {
  dragOver.value = false;
  const picked = [...(e.dataTransfer?.files ?? [])];
  if (picked.length === 0) return;
  void upload(picked);
}

function pick(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.onchange = () => void upload([...(input.files ?? [])]);
  input.click();
}

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024
    ? t('{v0} МБ', { v0: (bytes / 1024 / 1024).toFixed(1) })
    : t('{v0} КБ', { v0: Math.max(1, Math.round(bytes / 1024)) });
}

onMounted(load);
onBeforeUnmount(() => {
  alive = false;
  for (const url of Object.values(previews.value)) URL.revokeObjectURL(url);
  previews.value = {};
});
</script>

<template>
  <!-- Вставку и перетаскивание ловим на всём блоке: снимок кладут не целясь. -->
  <section
    class="rounded-lg border p-2 transition-colors"
    :class="dragOver ? 'border-primary bg-primary/5' : 'border-border'"
    tabindex="0"
    @paste="onPaste"
    @dragover.prevent="dragOver = true"
    @dragleave="dragOver = false"
    @drop.prevent="onDrop"
  >
    <div class="mb-1.5 flex items-center gap-2">
      <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {{ t('Вложения') }}<template v-if="files.length"> · {{ files.length }} {{ t('из') }} {{ MAX_FILES }}</template>
      </h3>
      <span class="flex-1"></span>
      <Loader2 v-if="uploading > 0" class="size-3.5 animate-spin text-muted-foreground" />
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto gap-1 px-1.5 py-0.5 text-muted-foreground hover:text-foreground disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :disabled="files.length >= MAX_FILES"
        :title="files.length >= MAX_FILES
          ? t('Больше {v0} файлов репорт не держит — уберите лишние', { v0: MAX_FILES })
          : t('До {v0} файлов, каждый не больше {v1} МБ', { v0: MAX_FILES, v1: MAX_FILE_MB })"
        @click="pick"
      >
        <Plus class="size-3.5" /> {{ t('Приложить') }} </Button>
    </div>

    <p v-if="loading" class="py-1 text-xs text-muted-foreground">{{ t('Загрузка…') }}</p>
    <template v-else-if="files.length">
      <ul class="flex flex-wrap gap-1.5">
        <li v-for="f in files" :key="f.id" class="flex items-stretch">
          <ButtonGroup :aria-label="f.filename">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              class="h-auto max-w-56 justify-start gap-1.5 py-0.5 pl-0.5 pr-1.5 text-left font-normal"
              :title="`${f.filename} · ${sizeLabel(f.size)}${f.authorName ? ` · ${f.authorName}` : ''}`"
              @click="openFile(f)"
            >
              <img
                v-if="f.isImage && previews[f.id]"
                :src="previews[f.id]"
                :alt="f.filename"
                class="size-8 rounded object-cover"
              />
              <Video v-else-if="f.isVideo" class="mx-1 size-4 shrink-0 text-primary" />
              <Paperclip v-else class="mx-1 size-3.5 shrink-0 text-muted-foreground" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-xs">{{ f.filename }}</span>
                <span class="block text-xs text-muted-foreground">{{ sizeLabel(f.size) }}</span>
              </span>
            </Button>
            <Button
              type="button"
              variant="destructive-soft"
              size="icon-xs"
              class="h-auto w-6 shrink-0 [&_svg:not(.v5b-glass-icon)]:size-3"
              :aria-label="t('Убрать {v0}', { v0: f.filename })"
              :title="t('Убрать из репорта')"
              @click="remove(f)"
            >
              <X class="size-3" />
            </Button>
          </ButtonGroup>
        </li>
      </ul>
      <div v-if="files.some((f) => f.isVideo && previews[f.id])" class="mt-2 flex flex-col gap-2">
        <div v-for="vf in files.filter((f) => f.isVideo && previews[f.id])" :key="`vid-${vf.id}`" class="overflow-hidden rounded border border-border bg-muted/30 p-1.5">
          <p class="mb-1 truncate text-xs text-muted-foreground">{{ vf.filename }}</p>
          <video :src="previews[vf.id]" controls class="max-h-56 w-full rounded bg-background" />
        </div>
      </div>
    </template>
    <p v-else class="py-1 text-xs text-muted-foreground">
      {{ t('Пусто. Перетащите файл сюда, вставьте снимок из буфера или нажмите «Приложить».') }}
    </p>
    <p class="mt-1 text-xs text-muted-foreground">
      {{ t('До') }} {{ MAX_FILES }} {{ t('файлов, каждый не больше') }} {{ MAX_FILE_MB }} {{ t('МБ.') }}
    </p>
  </section>
</template>
