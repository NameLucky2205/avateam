<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { api, type ImageComments, type RecordAttachment } from '../api';
import { Button } from '@/components/ui/button';
import { clamp, normalizedPoint, type Point } from './image-markup';
import { ImageMarkupDialog, useImageMarkup } from './use-image-markup';
import { t } from '@/i18n';

const props = defineProps<{ recordId: number; attachment: RecordAttachment; url: string; blob: Blob; current: boolean }>();
const emit = defineEmits<{ (e: 'revised'): void; (e: 'commented'): void }>();
const { markup, finishMarkup, prepareFile } = useImageMarkup();
const data = ref<ImageComments | null>(null);
const selection = ref<Point | null>(null);
const message = ref('');
const selectedId = ref<number | null>(null);
const error = ref('');
const busy = ref(false);
const controller = new AbortController();
const version = props.attachment.version ?? 1;

async function load(): Promise<void> {
  try {
    data.value = await api.imageComments(props.recordId, props.attachment.id, version, controller.signal);
  } catch {
    error.value = t('Не удалось загрузить комментарии к изображению.');
  }
}
onMounted(load);
onBeforeUnmount(() => controller.abort());

function style(point: Point) {
  return { left: point.x * 100 + '%', top: point.y * 100 + '%' };
}
function place(event: MouseEvent): void {
  if (busy.value || !event.detail) return;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  selection.value = normalizedPoint(event.clientX, event.clientY, rect);
}
function move(event: KeyboardEvent): void {
  if (!selection.value || busy.value || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const step = event.shiftKey ? 0.1 : 0.01;
  selection.value = {
    x: clamp(selection.value.x + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0)),
    y: clamp(selection.value.y + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0)),
  };
}

async function submit(): Promise<void> {
  const text = message.value.trim();
  if (!text || !selection.value || busy.value || !data.value?.canComment) return;
  busy.value = true;
  error.value = '';
  try {
    await api.addComment(props.recordId, text, {
      isHidden: data.value.internal,
      imagePoint: { attachmentId: props.attachment.id, version, ...selection.value },
    });
    if (controller.signal.aborted) return;
    selection.value = null;
    message.value = '';
    emit('commented');
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось добавить комментарий');
  } finally { busy.value = false; }
}

async function edit(): Promise<void> {
  if (busy.value || !props.current || !props.attachment.canRevise) return;
  busy.value = true;
  error.value = '';
  try {
    const file = new File([props.blob], props.attachment.filename, { type: props.attachment.mimeType ?? '' });
    const output = await prepareFile(file, 'stored');
    if (!output || controller.signal.aborted) return;
    await api.uploadAttachmentVersion(props.recordId, props.attachment.id, version, output, controller.signal);
    if (!controller.signal.aborted) emit('revised');
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось обновить снимок');
  } finally { busy.value = false; }
}
</script>

<template>
  <div class="space-y-2">
    <ImageMarkupDialog v-if="markup" v-bind="markup" @finish="finishMarkup" />
    <div class="flex flex-wrap gap-2">
      <Button v-if="current && attachment.canRevise" type="button" size="sm" variant="outline" :disabled="busy || !!selection" @click="edit"> {{ t('Пометки и скрытие данных') }} </Button>
      <Button v-if="data?.canComment && !selection" type="button" size="sm" variant="outline" :disabled="busy"
        @click="selection = { x: 0.5, y: 0.5 }">{{ t('Комментарий в точке') }}</Button>
    </div>
    <p v-if="current && attachment.canRevise" class="text-xs text-muted-foreground"> {{ t('Пометки сохраняются новой версией. Оригинал останется в истории.') }} </p>
    <p v-if="selection" class="text-sm">{{ t('Укажите точку на снимке мышью или стрелками клавиатуры.') }}</p>
    <div class="relative mx-auto w-fit max-w-full">
      <img :src="url" :alt="attachment.filename" class="block max-h-[50dvh] max-w-full" />
      <Button
        v-if="selection"
        type="button"
        variant="ghost"
        size="default"
        class="absolute inset-0 h-auto w-auto cursor-crosshair rounded-none border-0 p-0 hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
        :aria-label="t('Точка X {v0}%, Y {v1}%', { v0: Math.round(selection.x * 100), v1: Math.round(selection.y * 100) })"
        @click="place"
        @keydown="move"
      >
        <span class="absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-destructive ring-1 ring-black"
          :style="style(selection)"></span>
      </Button>
      <template v-else>
        <Button
          v-for="(comment, index) in data?.comments"
          :key="comment.id"
          type="button"
          :variant="selectedId === comment.id ? 'destructive' : 'default'"
          size="icon-xs"
          class="absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white text-xs text-white shadow motion-safe:active:-translate-y-1/2"
          :class="selectedId === comment.id ? 'bg-destructive hover:bg-destructive' : 'bg-primary hover:bg-primary/90'"
          :style="style(comment.point)"
          :aria-label="t('Комментарий {v0} — {v1}', { v0: index + 1, v1: comment.text })"
          :title="comment.text"
          @click="selectedId = comment.id"
        >{{ index + 1 }}</Button>
      </template>
    </div>
    <form v-if="selection" class="space-y-2" @submit.prevent="submit">
      <textarea v-model="message" rows="2" maxlength="20000" :aria-label="t('Комментарий к точке')" :placeholder="t('Комментарий к точке')"
        class="w-full rounded border bg-background p-2 text-sm" :disabled="busy"></textarea>
      <p class="text-xs text-muted-foreground">{{ data?.internal ? t('Внутренний комментарий в ленте задачи.') : t('Комментарий появится в ленте задачи.') }}</p>
      <div class="flex flex-wrap gap-2">
        <Button type="submit" variant="default" size="sm" :disabled="busy || !message.trim()">{{ t('Отправить') }}</Button>
        <Button type="button" variant="outline" size="sm" :disabled="busy" @click="selection = null; message = ''">{{ t('Отмена') }}</Button>
      </div>
    </form>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <Button
      v-for="(comment, index) in data?.comments"
      :key="comment.id"
      type="button"
      variant="outline"
      size="default"
      :selected="selectedId === comment.id"
      class="block h-auto w-full justify-start whitespace-pre-wrap rounded p-2 text-left text-sm font-normal shadow-none"
      :class="{ 'border-primary': selectedId === comment.id }"
      @click="selectedId = comment.id"
    >
      <strong>{{ index + 1 }} · {{ comment.author || t('Автор') }}{{ comment.isHidden ? t(' · Внутренний') : '' }}</strong>
      {{ comment.text }}
    </Button>
  </div>
</template>
