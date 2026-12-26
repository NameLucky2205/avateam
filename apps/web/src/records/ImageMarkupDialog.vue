<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { clamp, exportImage, normalizedPoint, renderMarks, type Mark, type MarkTool, type Point } from './image-markup';
import type { MarkupMode } from './use-image-markup';
import { t } from '@/i18n';

const props = defineProps<{ file: File; mode: MarkupMode }>();
const emit = defineEmits<{ (e: 'finish', value: File | null): void }>();
const tools: { tool: MarkTool; name: string }[] = [
  { tool: 'cover', name: t('Скрыть данные') }, { tool: 'arrow', name: t('Стрелка') },
  { tool: 'box', name: t('Рамка') }, { tool: 'text', name: t('Текст') },
];
const tool = ref<MarkTool>('cover');
const marks = ref<Mark[]>([]);
const draft = ref<Mark | null>(null);
const label = ref('');
const canvas = ref<HTMLCanvasElement | null>(null);
const cursor = ref<Point>({ x: 0.5, y: 0.5 });
const keyboard = ref(false);
const ready = ref(false);
const error = ref('');
const saving = ref(false);
const image = new Image();
let url = '';
let disposed = false;

function draw(): void {
  const ctx = canvas.value?.getContext('2d');
  if (!ctx || !ready.value) return;
  renderMarks(ctx, image, draft.value ? [...marks.value, draft.value] : marks.value);
}

onMounted(() => {
  image.onload = () => {
    const target = canvas.value;
    if (disposed || !target) return;
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 24_000_000
      || Math.max(image.naturalWidth, image.naturalHeight) > 8192) {
      error.value = t('Слишком большой снимок. Уменьшите его перед добавлением.');
      return;
    }
    target.width = image.naturalWidth;
    target.height = image.naturalHeight;
    if (!target.getContext('2d')) { error.value = t('Редактор недоступен. Снимок не отправлен.'); return; }
    ready.value = true;
    draw();
  };
  image.onerror = () => { error.value = t('Не удалось прочитать изображение. Снимок не отправлен.'); };
  url = URL.createObjectURL(props.file);
  image.src = url;
});

onBeforeUnmount(() => {
  disposed = true;
  image.onload = image.onerror = null;
  if (url) URL.revokeObjectURL(url);
});

function start(point: Point): void {
  if (!ready.value || saving.value || draft.value) return;
  error.value = '';
  if (tool.value === 'text' && !label.value.trim()) { error.value = t('Введите подпись.'); return; }
  draft.value = { tool: tool.value, start: point, end: point, text: label.value.trim() };
  draw();
}
function end(point: Point): void {
  const current = draft.value;
  if (!current) return;
  draft.value = null;
  const dx = Math.abs(point.x - current.start.x);
  const dy = Math.abs(point.y - current.start.y);
  if (current.tool === 'text' || (current.tool === 'arrow' ? dx + dy > 0 : dx > 0 && dy > 0)) {
    marks.value.push({ ...current, end: point });
  } else error.value = t('Выделите область движением указателя.');
  draw();
}
function undo(): void {
  if (!draft.value) marks.value.pop();
  draft.value = null;
  error.value = '';
  draw();
}
function position(e: PointerEvent): Point {
  return normalizedPoint(e.clientX, e.clientY, canvas.value!.getBoundingClientRect());
}
function pointerStart(e: PointerEvent): void {
  if (!e.isPrimary || e.button !== 0 || !ready.value || saving.value) return;
  keyboard.value = false;
  canvas.value?.setPointerCapture(e.pointerId);
  start(position(e));
}
function pointerMove(e: PointerEvent): void {
  if (!draft.value || !e.isPrimary || keyboard.value) return;
  draft.value.end = position(e);
  draw();
}
function keyMark(e: KeyboardEvent): void {
  if (!ready.value || saving.value) return;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' '].includes(e.key)) return;
  e.preventDefault();
  keyboard.value = true;
  if (e.key === 'Enter' || e.key === ' ') {
    if (!draft.value) start(cursor.value);
    else end(cursor.value);
    return;
  }
  const step = e.shiftKey ? 0.05 : 0.005;
  cursor.value = {
    x: clamp(cursor.value.x + (e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0)),
    y: clamp(cursor.value.y + (e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0)),
  };
  if (draft.value) { draft.value.end = cursor.value; draw(); }
}
async function apply(): Promise<void> {
  if (!canvas.value || !ready.value || saving.value || draft.value || error.value) return;
  if (!marks.value.length) {
    if (props.mode !== 'stored') emit('finish', props.file);
    return;
  }
  saving.value = true;
  try {
    draw();
    const file = await exportImage(canvas.value, props.file, props.mode === 'report');
    if (!disposed) emit('finish', file);
  } catch {
    error.value = t('Не удалось сохранить пометки. Снимок не отправлен.');
  } finally { saving.value = false; }
}
</script>

<template>
  <Dialog :open="true" @update:open="(open) => { if (!open) emit('finish', null) }">
    <DialogContent class="flex max-h-[95dvh] w-[96vw] max-w-6xl flex-col gap-3 overflow-auto" data-bug-ignore>
      <DialogHeader>
        <DialogTitle>{{ t('Пометки на снимке') }}</DialogTitle>
        <DialogDescription>
          <template v-if="mode === 'stored'">{{ t('Правки сохранятся новой версией. Оригинал останется доступен в истории.') }}</template>
          <template v-else>{{ t('Правки выполняются на устройстве. После применения уйдёт только обработанный снимок.') }}</template> {{ t('Выделите личные данные для непрозрачной заливки.') }} </DialogDescription>
      </DialogHeader>
      <div class="flex flex-wrap gap-2">
        <Button v-for="item in tools" :key="item.tool" size="sm" :variant="tool === item.tool ? 'default' : 'outline'"
          :aria-pressed="tool === item.tool" :disabled="saving || !!draft" @click="tool = item.tool; error = ready ? '' : error">{{ item.name }}</Button>
        <Button size="sm" variant="outline" :disabled="saving || (!marks.length && !draft)" @click="undo">{{ t('Отменить пометку') }}</Button>
        <input v-if="tool === 'text'" v-model="label" :aria-label="t('Подпись')" :placeholder="t('Текст подписи')" maxlength="120"
          class="min-w-0 flex-1 rounded border bg-background px-2 text-sm" @input="error = ready ? '' : error" />
      </div>
      <p class="text-xs text-muted-foreground">{{ t('Проведите по снимку или выберите начало и конец стрелками клавиатуры и клавишей Enter.') }}</p>
      <div class="min-h-0 overflow-auto rounded border bg-muted p-1">
        <div class="relative mx-auto w-fit max-w-full">
          <canvas ref="canvas" class="block max-h-[58dvh] max-w-full touch-none cursor-crosshair focus-visible:outline"
            role="button" tabindex="0" :aria-label="t('Разметка снимка')" @keydown="keyMark"
            @pointerdown="pointerStart" @pointermove="pointerMove" @pointerup="(e) => { if (e.isPrimary) end(position(e)) }"
            @pointercancel="() => { if (draft) undo() }"></canvas>
          <span v-if="keyboard" class="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary ring-1 ring-black"
            :style="{ left: cursor.x * 100 + '%', top: cursor.y * 100 + '%' }"></span>
        </div>
      </div>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button variant="outline" @click="emit('finish', null)">{{ t('Отмена') }}</Button>
        <Button :disabled="!ready || !!draft || !!error || saving || (mode === 'stored' && !marks.length)" @click="apply">
          {{ mode === 'stored' ? t('Сохранить новой версией') : marks.length ? t('Применить пометки') : t('Приложить без правок') }}
        </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
