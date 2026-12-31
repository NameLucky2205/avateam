<script setup lang="ts">
import ActionHelp from '@/components/ActionHelp.vue';
import { computed, ref, watch } from 'vue';
import { api, type ImportResult } from '../api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { Upload, FileText, CheckCircle2, AlertCircle, Loader2 } from '@/components/icons';
import { t } from '@/i18n';

// Диалог импорта записей из CSV. Поток: ввод CSV → «Проверить» (dryRun) →
// просмотр сводки/ошибок → «Импортировать» (реальное создание) → обновление списка.
const props = defineProps<{ objectTypeKey: string; typeName?: string }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ (e: 'imported'): void }>();

const csv = ref('');
const busy = ref(false);
const fileError = ref('');
// Сводка последней проверки (dryRun) и результат реального импорта — раздельно,
// чтобы после импорта показать итог, а не предпросмотр.
const preview = ref<ImportResult | null>(null);
const result = ref<ImportResult | null>(null);

const fileInput = ref<HTMLInputElement | null>(null);

const BINARY_FORMAT_MESSAGE = t('Для импорта сохраните Excel как CSV (UTF-8)');

const hasCsv = computed(() => csv.value.trim().length > 0);
// Активная сводка для рендера: приоритет — результат импорта, затем предпросмотр.
const summary = computed<ImportResult | null>(() => result.value ?? preview.value);
const errorRows = computed(() => (summary.value?.results ?? []).filter((r) => !r.ok));
const noValidRows = computed(() => preview.value != null && preview.value.created === 0);
const csvPlaceholder = computed(() => {
  if (props.objectTypeKey === 'task') return t('Название;Исполнители;Срок\nЗадача 1;Иван Петров;30.12.2026 10:00');
  if (props.objectTypeKey === 'meeting') return t('Название;Начало;Срок\nВстреча 1;30.12.2026 10:00;30.12.2026 11:00');
  return t('Название;Статус;…\nЗапись 1;Новая;…');
});

// Сброс состояния при каждом открытии диалога (чистый старт).
watch(open, (isOpen) => {
  if (isOpen) {
    csv.value = '';
    fileError.value = '';
    preview.value = null;
    result.value = null;
    busy.value = false;
  }
});

// При ручном изменении CSV прошлые сводки и ошибки файла уже не релевантны.
// flush: 'sync' — чтобы очистка csv в rejectFile срабатывала ДО установки
// fileError и не затирала сообщение об ошибке на следующем тике (#539).
watch(csv, () => {
  fileError.value = '';
  preview.value = null;
  result.value = null;
}, { flush: 'sync' });

function rejectFile(message: string, toastTitle = t('Неподдерживаемый формат файла')): void {
  csv.value = '';
  preview.value = null;
  result.value = null;
  fileError.value = message;
  toast.error(toastTitle, { description: message });
}

function isBinaryOrExcelBytes(bytes: Uint8Array): boolean {
  // ZIP / XLSX: PK\x03\x04
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return true;
  }
  // Legacy XLS (OLE2): D0 CF 11 E0
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return true;
  }
  // Любой NUL-байт — бинарный файл, не текстовый CSV.
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function hasBinaryText(raw: string): boolean {
  return raw.startsWith('PK\u0003\u0004') || raw.includes('\u0000');
}

async function onPickFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  fileError.value = '';
  try {
    if (/\.(xlsx|xls|xlsm|xlsb|ods|zip)$/i.test(file.name)) {
      rejectFile(BINARY_FORMAT_MESSAGE);
      return;
    }
    const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
    if (isBinaryOrExcelBytes(head)) {
      rejectFile(BINARY_FORMAT_MESSAGE);
      return;
    }
    const text = await file.text();
    if (hasBinaryText(text)) {
      rejectFile(BINARY_FORMAT_MESSAGE);
      return;
    }
    csv.value = text;
  } catch (e) {
    const msg = e instanceof Error && e.message ? e.message : t('Не удалось прочитать файл');
    rejectFile(msg, t('Не удалось прочитать файл'));
  } finally {
    input.value = ''; // позволяем выбрать тот же файл повторно
  }
}

async function check(): Promise<void> {
  if (!hasCsv.value || busy.value || !!fileError.value) return;
  if (hasBinaryText(csv.value)) {
    rejectFile(BINARY_FORMAT_MESSAGE);
    return;
  }
  busy.value = true;
  fileError.value = '';
  result.value = null;
  try {
    preview.value = await api.importRecords(props.objectTypeKey, csv.value, true);
    if (preview.value.created === 0) {
      toast.error(t('Нет корректных строк для импорта'), {
        description: t('Строк: {v0}, ошибок: {v1}', { v0: preview.value.total, v1: preview.value.failed }),
      });
    } else if (preview.value.failed > 0) {
      toast.warning(t('Проверка завершена с ошибками'), {
        description: t('Годных: {v0}, ошибок: {v1}', { v0: preview.value.created, v1: preview.value.failed }),
      });
    } else {
      toast.success(t('Проверка завершена'), {
        description: t('Строк: {v0}, ошибок: 0', { v0: preview.value.total }),
      });
    }
  } catch (e) {
    preview.value = null;
    toast.error(t('Ошибка проверки'), { description: (e as Error).message });
  } finally {
    busy.value = false;
  }
}

async function runImport(): Promise<void> {
  if (!hasCsv.value || busy.value || noValidRows.value || !!fileError.value) return;
  if (hasBinaryText(csv.value)) {
    rejectFile(BINARY_FORMAT_MESSAGE);
    return;
  }
  busy.value = true;
  try {
    const res = await api.importRecords(props.objectTypeKey, csv.value, false);
    result.value = res;
    preview.value = null;
    if (res.created === 0) {
      toast.error(t('Ни одна запись не импортирована'), {
        description: t('Строк: {v0}, ошибок: {v1}', { v0: res.total, v1: res.failed }),
      });
    } else if (res.failed === 0) {
      toast.success(t('Импортировано записей: {v0}', { v0: res.created }));
      emit('imported');
      open.value = false;
    } else {
      toast.warning(t('Импорт завершён с ошибками'), {
        description: t('Создано: {v0}, ошибок: {v1}', { v0: res.created, v1: res.failed }),
      });
      emit('imported'); // часть строк создана — обновляем список
    }
  } catch (e) {
    toast.error(t('Ошибка импорта'), { description: (e as Error).message });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-w-2xl">
      <DialogHeader>
        <DialogTitle>{{ t('Импорт из CSV') }}{{ typeName ? `: ${typeName}` : '' }}</DialogTitle>
        <DialogDescription>
          {{ t('Первая строка — заголовок; колонка «Название» (или') }} <code class="rounded bg-muted px-1">title</code>{{ t(') обязательна; «Статус» и поля типа сопоставляются по названию или ключу. Файл из «Экспорт CSV» подходит как есть.') }}
          <template v-if="props.objectTypeKey === 'task'"> {{ t('Для задач также укажите колонки «Исполнители» и «Срок».') }}</template>
          <template v-else-if="props.objectTypeKey === 'meeting'"> {{ t('Для встреч также укажите колонку «Начало» (при необходимости «Срок»).') }}</template>
        </DialogDescription>
      </DialogHeader>

      <div class="flex flex-col gap-3">
        <ActionHelp
          :effect="t('Проверка покажет ошибки без сохранения. Импорт создаст записи из корректных строк.')"
          :scope="t('Строки загруженного CSV; повторный импорт может создать дубликаты.')"
          :undo="t('Удалите созданные записи. Единой отмены импорта нет.')"
        />
        <Textarea
          v-model="csv"
          rows="8"
          :placeholder="csvPlaceholder"
          class="font-mono text-xs"
        />

        <div class="flex items-center gap-2">
          <input
            ref="fileInput"
            type="file"
            accept=".csv,text/csv"
            class="hidden"
            @change="onPickFile"
          />
          <Button variant="outline" size="sm" :disabled="busy" @click="fileInput?.click()">
            <FileText class="size-4" /> {{ t('Загрузить файл') }} </Button>
          <span class="text-xs text-muted-foreground">{{ t('или вставьте CSV в поле выше') }}</span>
        </div>

        <p v-if="fileError" role="alert" class="rounded-md border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-fg)]" data-test="import-file-error">
          {{ fileError }}
        </p>

        <!-- сводка проверки / результата -->
        <div v-if="summary" class="rounded-lg border bg-muted/30 p-3 text-sm">
          <div class="mb-2 flex flex-wrap items-center gap-2">
            <Badge :variant="result ? 'default' : 'secondary'">
              {{ result ? t('Результат импорта') : t('Предпросмотр') }}
            </Badge>
            <span class="text-muted-foreground">{{ t('Строк:') }} {{ summary.total }}</span>
            <span class="flex items-center gap-1 text-status-success-fg">
              <CheckCircle2 class="size-3.5" /> {{ result ? t('создано') : t('годных') }}: {{ summary.created }}
            </span>
            <span v-if="summary.failed" class="flex items-center gap-1 text-destructive">
              <AlertCircle class="size-3.5" /> {{ t('ошибок:') }} {{ summary.failed }}
            </span>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <Badge v-if="summary.columns.title" variant="outline" class="font-normal">title</Badge>
            <Badge v-if="summary.columns.status" variant="outline" class="font-normal">status</Badge>
            <Badge v-for="f in summary.columns.fields" :key="f" variant="outline" class="font-normal">{{ f }}</Badge>
            <template v-if="summary.columns.ignored.length">
              <span class="ml-1 text-xs text-muted-foreground">{{ t('игнорируются:') }}</span>
              <Badge
                v-for="ig in summary.columns.ignored"
                :key="ig"
                variant="secondary"
                class="font-normal text-muted-foreground line-through"
              >{{ ig }}</Badge>
            </template>
          </div>

          <!-- список ошибок строк -->
          <ul v-if="errorRows.length" class="mt-3 max-h-40 space-y-1 overflow-auto">
            <li
              v-for="er in errorRows"
              :key="er.row"
              class="flex items-start gap-2 rounded border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-1 text-xs"
            >
              <span class="font-medium text-[var(--tone-danger-fg)]">{{ t('Строка') }} {{ er.row }}</span>
              <span class="text-muted-foreground">{{ er.error || t('Ошибка') }}</span>
            </li>
          </ul>
        </div>
      </div>

      <DialogFooter>
        <Button variant="outline" :disabled="busy" @click="open = false">{{ t('Закрыть') }}</Button>
        <Button variant="secondary" :disabled="!hasCsv || busy || !!fileError" @click="check">
          <Loader2 v-if="busy" class="size-4 animate-spin" /> {{ t('Проверить') }} </Button>
        <Button :disabled="!hasCsv || busy || noValidRows || !!fileError" @click="runImport">
          <Loader2 v-if="busy" class="size-4 animate-spin" />
          <Upload v-else class="size-4" /> {{ t('Импортировать') }} </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
