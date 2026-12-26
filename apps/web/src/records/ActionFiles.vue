<script setup lang="ts">
/**
 * Файлы клиента под сообщением ленты: фото, документы, голосовые из
 * мессенджеров. Скачанный сервером файл открывается по нажатию; ещё не
 * скачанный помечен — сервер докачает его сам; не скачанный после всех
 * попыток так и подписан — «не удалось скачать», без вечной крутилки.
 */
import { computed } from 'vue';
import { Paperclip, Loader2, FileX } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { api } from '../api';
import { actionFiles, type ActionFile } from './action-files';
import { t } from '@/i18n';

const props = defineProps<{ payload: Record<string, unknown> | null }>();
const files = computed(() => actionFiles(props.payload));

function titleOf(file: ActionFile): string {
  if (file.attachmentId != null) return t('Скачать');
  if (file.failed) return t('Платформа не отдала файл — попросите клиента прислать его ещё раз');
  return t('Файл ещё загружается с платформы — он появится сам');
}

async function open(file: ActionFile): Promise<void> {
  if (file.attachmentId == null) return;
  try {
    const url = URL.createObjectURL(await api.downloadAttachment(file.attachmentId));
    const a = document.createElement('a');
    a.href = url;
    a.download = file.label;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось скачать файл'));
  }
}
</script>

<template>
  <div v-if="files.length" class="mt-1.5 flex flex-wrap gap-1.5">
    <Button
      v-for="f in files"
      :key="f.key"
      type="button"
      variant="outline"
      size="xs"
      class="h-auto gap-1 rounded-md px-2 py-0.5 text-xs font-normal shadow-none disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
      :class="f.attachmentId != null ? 'text-primary' : 'cursor-default text-muted-foreground'"
      :disabled="f.attachmentId == null"
      :title="titleOf(f)"
      @click="open(f)"
    >
      <Paperclip v-if="f.attachmentId != null" class="size-3.5" />
      <FileX v-else-if="f.failed" class="size-3.5 text-destructive" />
      <Loader2 v-else class="size-3.5 animate-spin" />
      {{ f.label }}<span v-if="f.failed"> {{ t('— не удалось скачать') }}</span><span v-else-if="f.attachmentId == null"> {{ t('— загружается') }}</span>
    </Button>
  </div>
</template>
